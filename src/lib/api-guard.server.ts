// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Guard for the public read routes that spend the paid Helius / Jupiter keys
 * (/api/wallet, /api/stake-wallet, /api/incinerator, /api/token). Audit 2026-12-03, finding H1.
 *
 * 1. Browser-only: the app calls these with same-origin fetch, so the browser sends
 *    `Sec-Fetch-Site: same-origin` (or, on older browsers, an app Origin/Referer).
 *    Cross-site pages and bare scripts with none of those headers are refused. This is a
 *    speed bump, not authentication: a script can fake headers, which is what step 2 is for.
 * 2. Rate limits, shared across instances when Upstash is configured: a per-IP minute and
 *    hour budget across all four routes, plus one global minute budget that caps total
 *    upstream spend. Each route has a cost that roughly matches its upstream calls.
 */
import { APP_ORIGINS, isAllowedOrigin } from "@/lib/rpc-proxy.server";
import { clientIp, getRateStore, MemoryRateStore } from "@/lib/rate-store";

export type GuardedRoute = "wallet" | "stake-wallet" | "incinerator" | "token";

/** Cost in budget units per request, about one unit per upstream Helius/Jupiter round trip group. */
export const ROUTE_COST: Record<GuardedRoute, number> = {
  wallet: 1,
  token: 1,
  incinerator: 2,
  // two getProgramAccounts on the Stake program plus a wallet load
  "stake-wallet": 3,
};

export const API_GUARD_WINDOW_MS = 60_000;
export const API_GUARD_HOUR_MS = 60 * 60_000;
/** Per IP: plenty for a person switching wallets and tabs, far too little for a credit-burning loop. */
export const API_GUARD_IP_PER_MIN = 40;
export const API_GUARD_IP_PER_HOUR = 400;
/** All callers together. Tune to the Helius plan; this is the ceiling on what an attacker can spend. */
export const API_GUARD_GLOBAL_PER_MIN = 900;

const SAME_SITE_FETCH = new Set(["same-origin", "none"]);

/** True when the request looks like the app's own page calling it. */
export function isFirstPartyBrowserRequest(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (site) return SAME_SITE_FETCH.has(site) || isAppOrigin(request.headers.get("origin"), request.url);
  // Older browsers without Fetch Metadata: fall back to Origin, then Referer.
  const origin = request.headers.get("origin");
  if (origin) return isAppOrigin(origin, request.url);
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return isAppOrigin(new URL(referer).origin, request.url);
    } catch {
      return false;
    }
  }
  return false;
}

function isAppOrigin(origin: string | null, requestUrl: string): boolean {
  if (!origin) return false;
  return (APP_ORIGINS as readonly string[]).includes(origin) || isAllowedOrigin(origin, requestUrl);
}

function refuse(status: number, error: string, retryAfter?: number): Response {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (retryAfter !== undefined) headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfter)));
  return Response.json({ error }, { status, headers });
}

/** Returns a refusal Response, or null when the request may go ahead. */
export async function guardPaidRoute(request: Request, route: GuardedRoute, now = Date.now()): Promise<Response | null> {
  if (!isFirstPartyBrowserRequest(request)) {
    return refuse(403, "This endpoint is only for the SolPortal app.");
  }
  const ip = clientIp(request);
  const n = ROUTE_COST[route];
  const result = await getRateStore().consume(now, [
    { key: "paid:global", limit: API_GUARD_GLOBAL_PER_MIN, windowMs: API_GUARD_WINDOW_MS, n },
    { key: `paid:${ip}`, limit: API_GUARD_IP_PER_MIN, windowMs: API_GUARD_WINDOW_MS, n },
    { key: `paid:hour:${ip}`, limit: API_GUARD_IP_PER_HOUR, windowMs: API_GUARD_HOUR_MS, n },
  ]);
  if (result.ok) return null;
  if (result.failedKey === "paid:global") {
    return refuse(429, "Live data is busy right now. Try again in a minute.", result.retryAfterSec);
  }
  return refuse(429, "Too many requests. Slow down and try again shortly.", result.retryAfterSec);
}

/** Limits for POST /api/incinerator holdings (audit M3): body size, token count and field shape. */
export const INCINERATOR_MAX_BODY_BYTES = 64 * 1024;
export const INCINERATOR_MAX_TOKENS = 200;

/**
 * Per-instance counter for public-read per-IP limits (Redis burn fix
 * 2026-12-31). Every limitPerIp call used to be a Redis Lua eval doing a
 * GET+SET per op, so 30s price/market polling from every open tab burned
 * the free Upstash command budget (~174k commands in one day) that money
 * paths need. Public reads now count in memory with the SAME limits and
 * windows; the residual is per-instance multiplication, bounded by the
 * shared upstream budgets (upstream-budget.server.ts) and guardPaidRoute,
 * which stay on Redis fail-closed. Send-adjacent callers pass
 * `{ shared: true }` and keep the Redis counter.
 */
const publicReadStore = new MemoryRateStore();

/** Test hook: clear the per-instance public-read counters. */
export function resetPublicReadLimit(): void {
  publicReadStore.reset();
}

/**
 * Per-IP ceiling for public read routes that spend a shared upstream but are
 * not first-party gated (audit 2026-12-11 C-M2: token-search had no limit at
 * all; quote/prices/history siblings had no per-IP limit, so one IP could
 * exhaust the whole app's upstream minute). Call on a cache miss where the
 * route has a cache, so cached answers stay free. The key is bucket + IP
 * only: no address, mint, query or user data is recorded.
 */
export async function limitPerIp(
  request: Request,
  bucket: string,
  perMin: number,
  perHour?: number,
  now = Date.now(),
  opts?: { shared?: boolean },
): Promise<Response | null> {
  const ip = clientIp(request);
  const ops = [{ key: `ip:${bucket}:${ip}`, limit: perMin, windowMs: API_GUARD_WINDOW_MS }];
  if (perHour) ops.push({ key: `ip:hour:${bucket}:${ip}`, limit: perHour, windowMs: API_GUARD_HOUR_MS });
  const result = await (opts?.shared ? getRateStore() : publicReadStore).consume(now, ops);
  return result.ok ? null : refuse(429, "Too many requests. Slow down and try again shortly.", result.retryAfterSec);
}
