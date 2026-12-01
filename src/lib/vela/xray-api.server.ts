/**
 * GET /api/xray?address=<base58 wallet>: public, read-only Wallet X-ray endpoint.
 *
 * Intentionally public: any site may call it (CORS `*`, GET/OPTIONS only, no credentials, no cookies).
 * Responses never carry secrets; the Helius key stays server-side.
 *
 * 200 (Cache-Control: public, s-maxage=300, stale-while-revalidate=600; 60s for partial results)
 *   {
 *     address, generatedAt,
 *     kind: "wallet" | "inactive" | "incomplete",   // inactive = never-used address, shown as "No activity"
 *     score: { score, grade, title, deductions } | null,   // null unless kind === "wallet"
 *     partial: boolean, notes: string[],             // partial = a time budget or cap cut the scan short
 *     tokenAccounts, delegates[], spam[], empty[], emptyRentSol,
 *     stats: { scannedTxs, feeTxs, paidTxs, feesSol, oldestTxAt, oldestIsFirst, busiestDay, mostTraded },
 *     disclaimer,
 *     share: { address, g, sc, d, s, e, r, sig } | null   // signed share-link params; null without a grade
 *   }
 * CORS (audit M2): `*` with no credentials, GET only; preflights asking for any other method get 405.
 * Retry-After is exposed to browser callers. Deterministic 400s (bad or repeated `address`) are
 * CDN-cacheable so junk retries don't reach the function.
 * Errors are always JSON `{ error: string, code: string }`:
 *   400 invalid_address · 422 not_a_wallet (+ accountType) · 429 rate_limited | busy (+ Retry-After header,
 *   retryAfter seconds) · 502 scan_failed · 503 unavailable.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { XrayNotWalletError, isXrayWarm, loadXray, type XrayDeps } from "@/lib/vela/xray.server";
import { summaryFromReport } from "@/lib/vela/xray-share";
import { signedShareParams } from "@/lib/vela/xray-share.server";

export const XRAY_RATE_LIMIT = 12;
export const XRAY_RATE_WINDOW_MS = 60_000;
/** Most cold scans one serverless instance runs at once; more get a 429 "busy". Cache hits don't count. */
export const XRAY_MAX_CONCURRENT = 6;
export const XRAY_BUSY_RETRY_AFTER_S = 3;
/** Cold (uncached) scans one instance starts per window, all callers together (audit M2: caps Helius spend). */
export const XRAY_GLOBAL_COLD_LIMIT = 120;

export const XRAY_CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=600";
export const XRAY_PARTIAL_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=60";
/** Bad input never becomes valid: let the CDN answer repeats (audit M2). */
export const XRAY_BAD_INPUT_CACHE_CONTROL = "public, max-age=300, s-maxage=3600";
/** Longest `address` value looked at; base58 Solana addresses are 32–44 characters. */
export const XRAY_MAX_ADDRESS_PARAM = 64;

export const XRAY_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Content-Type",
  "access-control-max-age": "86400",
  "access-control-expose-headers": "Retry-After",
};

// Fixed-window per-IP limiter, like /api/rpc and /api/client-error. Per serverless instance, best effort.
const hits = new Map<string, { n: number; t: number }>();
let active = 0;
let cold = { n: 0, t: 0 };

/** Takes one cold-scan slot from the per-instance global budget; false when it's spent for this window. */
export function takeColdScan(now: number): boolean {
  if (now - cold.t >= XRAY_RATE_WINDOW_MS) cold = { n: 0, t: now };
  if (cold.n >= XRAY_GLOBAL_COLD_LIMIT) return false;
  cold.n += 1;
  return true;
}

function overLimit(ip: string, now: number): number | null {
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (now - v.t >= XRAY_RATE_WINDOW_MS) hits.delete(k);
  }
  const hit = hits.get(ip);
  if (hit && now - hit.t < XRAY_RATE_WINDOW_MS) {
    hit.n += 1;
    return hit.n > XRAY_RATE_LIMIT ? Math.max(1, Math.ceil((hit.t + XRAY_RATE_WINDOW_MS - now) / 1000)) : null;
  }
  hits.set(ip, { n: 1, t: now });
  return null;
}

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...XRAY_CORS_HEADERS, "cache-control": "no-store", ...extra } });
}

function tooMany(error: string, code: "rate_limited" | "busy", retryAfter: number): Response {
  return json({ error, code, retryAfter }, 429, { "retry-after": String(retryAfter) });
}

/** Anything but GET/OPTIONS: 405 with an Allow header (the endpoint is read-only). */
export function handleXrayMethodNotAllowed(): Response {
  return json({ error: "Method not allowed. Use GET /api/xray?address=<wallet>.", code: "method_not_allowed" }, 405, { allow: "GET, OPTIONS" });
}

/** CORS preflight. Only GET is offered; a preflight for another method gets 405 (audit M2). */
export function handleXrayPreflight(request?: Request): Response {
  const method = request?.headers.get("access-control-request-method")?.trim().toUpperCase();
  if (method && method !== "GET") {
    return new Response(null, { status: 405, headers: { ...XRAY_CORS_HEADERS, allow: "GET, OPTIONS", "cache-control": "no-store" } });
  }
  return new Response(null, { status: 204, headers: XRAY_CORS_HEADERS });
}

function badInput(error: string): Response {
  return json({ error, code: "invalid_address" }, 400, { "cache-control": XRAY_BAD_INPUT_CACHE_CONTROL });
}

export async function handleXrayRequest(request: Request, deps?: XrayDeps): Promise<Response> {
  const params = new URL(request.url).searchParams.getAll("address");
  if (params.length > 1) return badInput("Send one address per request.");
  const rawAddress = params[0] ?? "";
  if (rawAddress.length > XRAY_MAX_ADDRESS_PARAM) {
    return badInput("That isn't a valid Solana address. Paste a public wallet address (32–44 characters).");
  }
  const address = rawAddress.trim();
  if (!address) return badInput("Paste a wallet address to scan.");
  if (!isSolanaAddress(address)) {
    return badInput("That isn't a valid Solana address. Paste a public wallet address (32–44 characters).");
  }
  const retryAfter = overLimit(clientIp(request), Date.now());
  if (retryAfter !== null) return tooMany("Too many scans. Wait a minute and try again.", "rate_limited", retryAfter);

  const warm = isXrayWarm(address);
  if (!warm && active >= XRAY_MAX_CONCURRENT) {
    return tooMany("Busy, try again in a few seconds.", "busy", XRAY_BUSY_RETRY_AFTER_S);
  }
  if (!warm && !takeColdScan(Date.now())) {
    return tooMany("X-ray is busy right now. Try again in a minute.", "busy", 30);
  }
  if (!warm) active += 1;
  try {
    const report = await loadXray(address, deps);
    // Signed summary for the share link's preview card. Null with no grade, or when no signing key is configured.
    const summary = summaryFromReport(report);
    const share = summary ? signedShareParams(summary) : null;
    return json({ ...report, share }, 200, { "cache-control": report.partial ? XRAY_PARTIAL_CACHE_CONTROL : XRAY_CACHE_CONTROL });
  } catch (error) {
    if (error instanceof XrayNotWalletError) {
      return json({ error: error.message, code: "not_a_wallet", accountType: error.type }, 422, { "cache-control": XRAY_CACHE_CONTROL });
    }
    const message = error instanceof Error ? error.message : "";
    if (message === "HELIUS_UNAVAILABLE") return json({ error: "Live wallet data is unavailable right now.", code: "unavailable" }, 503);
    return json({ error: "Couldn't scan that wallet. Try again in a moment.", code: "scan_failed" }, 502);
  } finally {
    if (!warm) active -= 1;
  }
}

/** Test hook: reset the per-instance limiter and concurrency counter. */
export function resetXrayLimits(): void {
  hits.clear();
  active = 0;
  cold = { n: 0, t: 0 };
}
