// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/survival-radar: Solana Survival Radar (Long Tail Analytics, built Dec 11 2026).
 *
 * One cached market-wide report from CoinGecko's on-chain Megafilter (see
 * survival-radar.server.ts). No parameters, no wallet data, no tracking.
 *
 * 200 (Cache-Control: public, s-maxage=1800, stale-while-revalidate=3600)
 *   { network, generatedAt, cohorts, insight, coverage, notes, methodology, attribution, disclaimer }
 * Errors are JSON `{ error, code }`: 405 method_not_allowed · 429 rate_limited | busy · 503 unavailable | plan
 *
 * CORS matches /api/token-check. Limits protect the CoinGecko quota: one cold report costs at
 * most 36 Megafilter calls, so cold builds are budgeted globally and cached answers are free.
 */
import { isAllowedOrigin } from "@/lib/rpc-proxy.server";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { SurvivalUnavailableError, isSurvivalWarm, loadSurvivalRadar, type SurvivalDeps } from "@/lib/vela/survival-radar.server";
import { coingeckoConfig } from "@/lib/vela/token-check.server";
import { coingeckoBudgetOps, noteBudgetDenial } from "@/lib/upstream-budget.server";

export const SURVIVAL_IP_PER_MIN = 30;
export const SURVIVAL_COLD_PER_10_MIN = 4;
export const SURVIVAL_CACHE_CONTROL = "public, s-maxage=1800, stale-while-revalidate=3600";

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

export function handleSurvivalPreflight(request: Request): Response {
  const method = request.headers.get("access-control-request-method")?.trim().toUpperCase();
  const status = method && method !== "GET" ? 405 : 204;
  return new Response(null, { status, headers: { ...corsHeaders(request), allow: "GET, OPTIONS" } });
}

export function handleSurvivalMethodNotAllowed(request: Request): Response {
  return json(request, { error: "Use GET /api/survival-radar.", code: "method_not_allowed" }, 405, { allow: "GET, OPTIONS" });
}

export async function handleSurvivalRequest(request: Request, deps?: SurvivalDeps): Promise<Response> {
  const store = getRateStore();
  const ip = clientIp(request);
  const now = Date.now();
  const perIp = await store.consume(now, [{ key: `sr:${ip}`, limit: SURVIVAL_IP_PER_MIN, windowMs: 60_000 }]);
  if (!perIp.ok) {
    return json(request, { error: "Too many requests. Wait a minute and try again.", code: "rate_limited", retryAfter: perIp.retryAfterSec }, 429, {
      "retry-after": String(perIp.retryAfterSec),
    });
  }
  if (!isSurvivalWarm(now)) {
    const plan = (deps?.config ?? coingeckoConfig()).plan;
    const cold = await store.consume(now, [{ key: "sr:cold", limit: SURVIVAL_COLD_PER_10_MIN, windowMs: 10 * 60_000 }, ...(plan === "pro" ? coingeckoBudgetOps(36, plan) : [])]);
    if (!cold.ok) {
      noteBudgetDenial("coingecko", now);
      return json(request, { error: "Survival Radar is rebuilding right now. Try again in a few minutes.", code: "busy", retryAfter: cold.retryAfterSec }, 429, {
        "retry-after": String(cold.retryAfterSec),
      });
    }
  }
  try {
    const result = await loadSurvivalRadar(deps);
    return json(request, result, 200, { "cache-control": SURVIVAL_CACHE_CONTROL });
  } catch (error) {
    if (error instanceof SurvivalUnavailableError) {
      if (error.reason === "plan") {
        return json(
          request,
          { error: "Survival Radar needs CoinGecko's Megafilter, which is on Analyst API plans and above. This deployment's plan cannot read it yet.", code: "plan" },
          503,
        );
      }
      const message = error.reason === "rate_limited" ? "CoinGecko is rate-limiting us right now. Try again in a minute." : "Couldn't reach CoinGecko's market data right now. Try again in a moment.";
      return json(request, { error: message, code: "unavailable" }, 503, error.reason === "rate_limited" ? { "retry-after": "30" } : {});
    }
    return json(request, { error: "Couldn't build the radar right now. Try again in a moment.", code: "unavailable" }, 503);
  }
}

/** Test hook. */
export function resetSurvivalLimits(): void {
  getRateStore().reset("sr:");
}
