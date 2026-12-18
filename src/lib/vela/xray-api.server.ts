// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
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
 *     safetyUnchecked: { spam, issuerControl },      // unfinished grade-relevant checks; either blocks A+
 *     tokenAccounts, delegates[], spam[], empty[], emptyRentSol,
 *     stakeAccounts[] { address, state, lamports, voter?, epochReadyAt?, lockup, withdrawable, ... }, withdrawableStakeSol,
 *     unstakeTickets[] { address, protocol, lamports, createdEpoch, readyEpoch, claimable }, claimableTicketSol,
 *     permanentDelegates[] { account, mint, symbol, delegate },   // issuer powers; any one caps the grade below A+
 *     stats: { scannedTxs, feeTxs, paidTxs, feesSol, oldestTxAt, oldestIsFirst, busiestDay, mostTraded,
 *              busiestDayTxs[], paidTxList[], mostTradedTxs[], earliestTx },
 *       // the *Txs / *List arrays and earliestTx are { signature, blockTime, feeLamports? } (blockTime in Unix
 *       // seconds; feeLamports on paidTxList only), each capped at 25 rows (XRAY_STAT_LIST_CAP). Additive; older
 *       // cached reports may omit them.
 *     disclaimer,
 *     share: { address, g, sc, d, s, e, r, pd, pt, ts, sig } | null   // signed share-link params; null without a grade
 *   }
 * CORS (audit M2): `*` with no credentials, GET only; preflights asking for any other method get 405.
 * Retry-After is exposed to browser callers. Deterministic 400s (bad or repeated `address`) are
 * CDN-cacheable so junk retries don't reach the function.
 * Errors are always JSON `{ error: string, code: string }`:
 *   400 invalid_address · 422 not_a_wallet (+ accountType) · 429 rate_limited | busy (+ Retry-After header,
 *   retryAfter seconds) · 502 scan_failed · 503 unavailable.
 */
import { clientIp, getRateStore } from "@/lib/rate-store";
import { APP_ORIGINS } from "@/lib/rpc-proxy.server";
import { isSolanaAddress } from "@/lib/vela/address";
import { XrayNotWalletError, isXrayWarm, loadXray, type XrayDeps } from "@/lib/vela/xray.server";
import { summaryFromReport } from "@/lib/vela/xray-share";
import { signedShareParams } from "@/lib/vela/xray-share.server";

export const XRAY_RATE_LIMIT = 12;
export const XRAY_RATE_WINDOW_MS = 60_000;
/** Most cold scans one serverless instance runs at once; more get a 429 "busy". Cache hits don't count. */
export const XRAY_MAX_CONCURRENT = 6;
export const XRAY_BUSY_RETRY_AFTER_S = 3;
/** Total cold scans per minute across instances (public + first-party reserved). */
export const XRAY_GLOBAL_COLD_LIMIT = 120;
/** Public (anonymous / third-party) cold scans per minute; third parties cannot use the reserve. */
export const XRAY_PUBLIC_COLD_LIMIT = 100;
/** Reserved cold scans per minute for first-party pages (Origin or Referer). Soft/spoofable; small on purpose. */
export const XRAY_FIRST_PARTY_COLD_LIMIT = 20;
/** Cold (uncached) scans one IP may start per minute. Sits under the 12/min all-scan cap. */
export const XRAY_IP_COLD_LIMIT = 6;
/** All scans (including cache hits) one IP may make per hour. 12/min × 5 min fills it. */
export const XRAY_IP_HOURLY_LIMIT = 60;
export const XRAY_HOURLY_WINDOW_MS = 60 * 60_000;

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

// First-hit fixed-window per-IP limiter and a shared cold-scan budget (audit L1, M2 extras).
// Concurrent in-flight scans stay per instance: that is local capacity, not a counter to share.
let active = 0;

function ipColdOps(ip: string | undefined) {
  if (!ip) return [];
  return [{ key: `xray:coldip:${ip}`, limit: XRAY_IP_COLD_LIMIT, windowMs: XRAY_RATE_WINDOW_MS, n: 1 }];
}

/**
 * Takes one cold-scan slot. Without opts, only the public 100/min pool is used.
 * With `ip`, the per-IP cold cap (6/min) is applied too. First-party callers may
 * use the reserved 20/min after the public pool is exhausted; a failed consume
 * does not increment. The reserve never raises the per-IP caps.
 */
export async function takeColdScan(now: number, opts?: { ip?: string; firstParty?: boolean }): Promise<boolean> {
  const store = getRateStore();
  const ipOps = ipColdOps(opts?.ip);
  const publicResult = await store.consume(now, [
    ...ipOps,
    { key: "xray:cold", limit: XRAY_PUBLIC_COLD_LIMIT, windowMs: XRAY_RATE_WINDOW_MS, n: 1 },
  ]);
  if (publicResult.ok) return true;
  if (!opts?.firstParty) return false;
  const reserved = await store.consume(now, [
    ...ipOps,
    { key: "xray:cold:first-party", limit: XRAY_FIRST_PARTY_COLD_LIMIT, windowMs: XRAY_RATE_WINDOW_MS, n: 1 },
  ]);
  return reserved.ok;
}

/** All-or-nothing 12/min + 60/hour per-IP caps (every scan, including cache hits). */
export async function takeXrayIpScan(ip: string, now: number): Promise<{ ok: boolean; retryAfterSec: number }> {
  const result = await getRateStore().consume(now, [
    { key: `xray:${ip}`, limit: XRAY_RATE_LIMIT, windowMs: XRAY_RATE_WINDOW_MS, n: 1 },
    { key: `xray:hour:${ip}`, limit: XRAY_IP_HOURLY_LIMIT, windowMs: XRAY_HOURLY_WINDOW_MS, n: 1 },
  ]);
  return { ok: result.ok, retryAfterSec: result.retryAfterSec };
}

/** Soft first-party signal: Origin or Referer origin is a known app origin or this request's host. Spoofable. */
export function isXrayFirstParty(request: Request): boolean {
  const allowed = new Set<string>(APP_ORIGINS);
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    /* ignore invalid request URLs */
  }
  const origin = request.headers.get("origin")?.trim();
  if (origin && allowed.has(origin)) return true;
  const referer = request.headers.get("referer")?.trim();
  if (referer) {
    try {
      if (allowed.has(new URL(referer).origin)) return true;
    } catch {
      /* ignore invalid Referer */
    }
  }
  return false;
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
  const ip = clientIp(request);
  const ipScan = await takeXrayIpScan(ip, Date.now());
  if (!ipScan.ok) return tooMany("Too many scans. Wait a minute and try again.", "rate_limited", ipScan.retryAfterSec);

  const warm = isXrayWarm(address);
  // Reserve the instance slot synchronously, before any await: checking the cap and only
  // incrementing after the cold-budget consume let a concurrent burst all pass the cap.
  // The finally below owns the slot, so every refusal or throw releases it exactly once.
  if (!warm) {
    if (active >= XRAY_MAX_CONCURRENT) {
      return tooMany("Busy, try again in a few seconds.", "busy", XRAY_BUSY_RETRY_AFTER_S);
    }
    active += 1;
  }
  try {
    if (!warm && !(await takeColdScan(Date.now(), { ip, firstParty: isXrayFirstParty(request) }))) {
      const ipCold = await getRateStore().peek(Date.now(), ipColdOps(ip));
      if (!ipCold.ok) return tooMany("Too many scans. Wait a minute and try again.", "rate_limited", ipCold.retryAfterSec);
      return tooMany("X-ray is busy right now. Try again in a minute.", "busy", 30);
    }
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
  getRateStore().reset("xray:");
  active = 0;
}
