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
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { isSolanaAddress } from "@/lib/vela/address";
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

function clientIp(request: Request): string {
  return rateLimitIp(
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown",
  );
}

export function handleTokenCheckPreflight(request: Request): Response {
  const method = request.headers.get("access-control-request-method")?.trim().toUpperCase();
  const status = method && method !== "GET" ? 405 : 204;
  return new Response(null, { status, headers: { ...corsHeaders(request), allow: "GET, OPTIONS" } });
}

export function handleTokenCheckMethodNotAllowed(request: Request): Response {
  return json(request, { error: "Use GET /api/token-check?address=<mint>.", code: "method_not_allowed" }, 405, { allow: "GET, OPTIONS" });
}

export async function handleTokenCheckRequest(request: Request, deps?: TokenCheckDeps): Promise<Response> {
  const params = new URL(request.url).searchParams.getAll("address");
  const bad = (error: string) => json(request, { error, code: "invalid_address" }, 400, { "cache-control": TOKEN_CHECK_BAD_INPUT_CACHE_CONTROL });
  if (params.length !== 1) return bad("Send one token address (mint) per request.");
  const mint = params[0].trim();
  if (mint.length > 64 || !isSolanaAddress(mint)) return bad("That isn't a valid Solana token address. Paste the token's mint address (32–44 characters).");

  const store = getRateStore();
  const ip = clientIp(request);
  const now = Date.now();
  const perIp = await store.consume(now, [
    { key: `tc:${ip}`, limit: TOKEN_CHECK_IP_PER_MIN, windowMs: TOKEN_CHECK_WINDOW_MS },
    { key: `tc:hour:${ip}`, limit: TOKEN_CHECK_IP_PER_HOUR, windowMs: TOKEN_CHECK_HOUR_MS },
  ]);
  if (!perIp.ok) {
    return json(request, { error: "Too many checks. Wait a minute and try again.", code: "rate_limited", retryAfter: perIp.retryAfterSec }, 429, {
      "retry-after": String(perIp.retryAfterSec),
    });
  }
  if (!isTokenCheckWarm(mint, now)) {
    const plan = (deps?.config ?? coingeckoConfig()).plan;
    const limit = plan === "pro" ? TOKEN_CHECK_COLD_PER_MIN_PRO : TOKEN_CHECK_COLD_PER_MIN_DEMO;
    const cold = await store.consume(now, [{ key: "tc:cold", limit, windowMs: TOKEN_CHECK_WINDOW_MS }]);
    if (!cold.ok) {
      return json(request, { error: "Token Check is busy right now. Try again in a minute.", code: "busy", retryAfter: cold.retryAfterSec }, 429, {
        "retry-after": String(cold.retryAfterSec),
      });
    }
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
