// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/token-check?address=<Solana mint>: "Check before you swap" (Long Tail hackathon, built from Dec 1 2026).
 *
 * Reads CoinGecko's on-chain API (network `solana`) server-side, so the COINGECKO_API_KEY never reaches a
 * browser, and returns the normalised data plus a plain-English verdict (see token-check.ts).
 *
 * 200 (Cache-Control: public, s-maxage=120, stale-while-revalidate=300)
 *   { address, network, generatedAt, plan, data, verdict, sources, notes, attribution, disclaimer }
 * Errors are JSON `{ error, code }`:
 *   400 invalid_address · 405 method_not_allowed · 429 rate_limited | busy (+ Retry-After) · 503 unavailable
 *
 * CORS: same model as /api/rpc. The app's own origins, the request's own origin and RPC_ALLOWED_ORIGINS
 * (extension ids) get `Access-Control-Allow-Origin`; other sites get no CORS header, so browsers elsewhere
 * can't read it. Server-side callers (curl) work, inside the per-IP and global limits below.
 *
 * Limits protect the CoinGecko quota: one cold check costs 3 calls on Demo (info, pools, pool trades) and
 * 4 on Pro (info, pools, top holders, token trades). Cached answers don't count toward the upstream budget.
 */
import { isAllowedOrigin } from "@/lib/rpc-proxy.server";
import { clientIp, getRateStore, type RateStore } from "@/lib/rate-store";
import { isSolanaAddress } from "@/lib/vela/address";
import { coingeckoBudgetOps, noteBudgetDenial } from "@/lib/upstream-budget.server";
import { TokenCheckUnavailableError, coingeckoConfig, isTokenCheckWarm, loadTokenCheck, type TokenCheckDeps } from "@/lib/vela/token-check.server";

export const TOKEN_CHECK_IP_PER_MIN = 20;
export const TOKEN_CHECK_IP_PER_HOUR = 200;
/** Cold (uncached) checks per minute across instances. Demo keys allow ~30 calls/min, so 8 × 3 calls leaves headroom. */
export const TOKEN_CHECK_COLD_PER_MIN_DEMO = 8;
export const TOKEN_CHECK_COLD_PER_MIN_PRO = 100;
export const TOKEN_CHECK_WINDOW_MS = 60_000;
export const TOKEN_CHECK_HOUR_MS = 60 * 60_000;

export const TOKEN_CHECK_CACHE_CONTROL = "public, s-maxage=120, stale-while-revalidate=300";
export const TOKEN_CHECK_BAD_INPUT_CACHE_CONTROL = "public, max-age=300, s-maxage=3600";

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin, request.url)) return { vary: "Origin" };
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "Content-Type",
    "access-control-max-age": "86400",
    "access-control-expose-headers": "Retry-After",
    vary: "Origin",
  };
}

function json(request: Request, body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...corsHeaders(request), "cache-control": "no-store", ...extra } });
}

export function handleTokenCheckPreflight(request: Request): Response {
  const method = request.headers.get("access-control-request-method")?.trim().toUpperCase();
  const status = method && method !== "GET" ? 405 : 204;
  return new Response(null, { status, headers: { ...corsHeaders(request), allow: "GET, OPTIONS" } });
}

export function handleTokenCheckMethodNotAllowed(request: Request): Response {
  return json(request, { error: "Use GET /api/token-check?address=<mint>.", code: "method_not_allowed" }, 405, { allow: "GET, OPTIONS" });
}

export type TokenCheckGuardResult = { ok: true; cold: boolean } | { ok: false; kind: "rate_limited" | "busy"; retryAfterSec: number };

/**
 * The one Token Check budget guard, shared by this route and the Solana
 * coin chart (2026-12-16) so the chart can never become a second,
 * unbudgeted door to a cold CoinGecko check. A cold check consumes the
 * per-IP minute/hour limits, then `tc:cold` + the CoinGecko ops in one
 * consume, exactly once each; warm or in-flight is free of the cold
 * budget. This route still charges its per-IP limits on every request
 * (`ipLimits: "always"`, its behaviour before the extraction); the chart
 * charges them only when it actually triggers a cold check, on top of
 * its own route limit.
 */
export async function guardTokenCheckBudget(args: {
  ip: string;
  mint: string;
  /** A clock, not a frozen time: warmth is re-read after the per-IP await. */
  now: () => number;
  /** Read only on a finally-cold check, as before the extraction. */
  plan: string | (() => string);
  ipLimits: "always" | "cold-only";
  store?: RateStore;
  /** Injectable warm/in-flight answer for tests; omitted = the real loader cache. */
  warm?: (mint: string, now: number) => boolean;
}): Promise<TokenCheckGuardResult> {
  const store = args.store ?? getRateStore();
  const warm = args.warm ?? isTokenCheckWarm;
  // Cold-only and warm at entry spends nothing. Otherwise the per-IP limits
  // are consumed first and warmth is re-evaluated afterwards with a fresh
  // clock (#326 review): an in-flight check that failed, or a cache entry
  // that expired, during that Redis round trip must not let the real cold
  // check that follows skip `tc:cold` and the CoinGecko ops. An in-flight
  // that merely started during the consume is joined free of the cold
  // budget (the per-IP spend is bounded and named). Guard-then-load is
  // still not atomic across instances; the await window is what closes.
  if (args.ipLimits === "cold-only" && warm(args.mint, args.now())) return { ok: true, cold: false };
  const perIp = await store.consume(args.now(), [
    { key: `tc:${args.ip}`, limit: TOKEN_CHECK_IP_PER_MIN, windowMs: TOKEN_CHECK_WINDOW_MS },
    { key: `tc:hour:${args.ip}`, limit: TOKEN_CHECK_IP_PER_HOUR, windowMs: TOKEN_CHECK_HOUR_MS },
  ]);
  if (!perIp.ok) return { ok: false, kind: "rate_limited", retryAfterSec: perIp.retryAfterSec };
  const fresh = args.now();
  if (warm(args.mint, fresh)) return { ok: true, cold: false };
  const plan = typeof args.plan === "function" ? args.plan() : args.plan;
  const pro = plan === "pro";
  const limit = pro ? TOKEN_CHECK_COLD_PER_MIN_PRO : TOKEN_CHECK_COLD_PER_MIN_DEMO;
  const spent = await store.consume(fresh, [{ key: "tc:cold", limit, windowMs: TOKEN_CHECK_WINDOW_MS }, ...coingeckoBudgetOps(pro ? 4 : 3, plan)]);
  if (!spent.ok) {
    noteBudgetDenial("coingecko", fresh);
    return { ok: false, kind: "busy", retryAfterSec: spent.retryAfterSec };
  }
  return { ok: true, cold: true };
}

export async function handleTokenCheckRequest(request: Request, deps?: TokenCheckDeps): Promise<Response> {
  const params = new URL(request.url).searchParams.getAll("address");
  const bad = (error: string) => json(request, { error, code: "invalid_address" }, 400, { "cache-control": TOKEN_CHECK_BAD_INPUT_CACHE_CONTROL });
  if (params.length !== 1) return bad("Send one token address (mint) per request.");
  const mint = params[0].trim();
  if (mint.length > 64 || !isSolanaAddress(mint)) return bad("That isn't a valid Solana token address. Paste the token's mint address (32–44 characters).");

  const guard = await guardTokenCheckBudget({
    ip: clientIp(request),
    mint,
    now: Date.now,
    plan: () => (deps?.config ?? coingeckoConfig()).plan,
    ipLimits: "always",
  });
  if (!guard.ok) {
    const error = guard.kind === "rate_limited" ? "Too many checks. Wait a minute and try again." : "Token Check is busy right now. Try again in a minute.";
    return json(request, { error, code: guard.kind, retryAfter: guard.retryAfterSec }, 429, { "retry-after": String(guard.retryAfterSec) });
  }

  try {
    const result = await loadTokenCheck(mint, deps);
    return json(request, result, 200, { "cache-control": TOKEN_CHECK_CACHE_CONTROL });
  } catch (error) {
    if (error instanceof TokenCheckUnavailableError) {
      const message = error.rateLimited
        ? "CoinGecko is rate-limiting us right now. Try again in a minute."
        : "Couldn't reach CoinGecko's market data right now. Try again in a moment.";
      return json(request, { error: message, code: "unavailable" }, 503, error.rateLimited ? { "retry-after": "30" } : {});
    }
    return json(request, { error: "Couldn't check that token. Try again in a moment.", code: "unavailable" }, 503);
  }
}

/** Test hook. */
export function resetTokenCheckLimits(): void {
  getRateStore().reset("tc:");
}
