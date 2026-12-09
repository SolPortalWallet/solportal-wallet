// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { isAllowedOrigin, paramProblem } from "@/lib/rpc-proxy.server";

/**
 * Devnet JSON-RPC proxy for the web app's devnet features. Forwards only to the public
 * devnet RPC, never with the Helius key, so abuse here can't spend the mainnet plan.
 * Same-origin only, rate limited on its own budget, small batches. Devnet SOL has no value.
 */
const ALLOWED = new Set([
  "getBalance",
  "getLatestBlockhash",
  "sendTransaction",
  "simulateTransaction",
  "getSignatureStatuses",
  "requestAirdrop",
  "getMinimumBalanceForRentExemption",
  "getAccountInfo",
  // Connection.getMultipleAccountsInfo: claim links read the one-time account and its USDC account
  // in one call (status rows, the claim page and Take back). Capped at 100 keys by paramProblem.
  "getMultipleAccounts",
  "getParsedTokenAccountsByOwner",
  "getTokenAccountsByOwner",
  "getSignaturesForAddress",
  "getFeeForMessage",
  "getVersion",
  "getSlot",
]);

const PUBLIC_DEVNET = "https://api.devnet.solana.com";

export const DEVNET_MAX_BATCH = 5;
export const DEVNET_MAX_BODY_BYTES = 16 * 1024;
export const DEVNET_RATE_LIMIT = 60;
export const DEVNET_GLOBAL_LIMIT = 600;
const WINDOW_MS = 60_000;

function clientIp(request: Request): string {
  return rateLimitIp(
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown",
  );
}

async function forward(url: string, body: string, doFetch: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    return await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleDevnetProxy(request: Request, deps: { fetch?: typeof fetch; now?: () => number } = {}): Promise<Response> {
  const origin = request.headers.get("origin") ?? "";
  if (!isAllowedOrigin(origin, request.url)) return Response.json({ error: "origin not allowed" }, { status: 403 });
  const body = await request.text();
  if (body.length > DEVNET_MAX_BODY_BYTES) return Response.json({ error: "too large" }, { status: 413 });
  let calls: Array<{ method?: unknown; params?: unknown }>;
  try {
    const parsed = JSON.parse(body) as unknown;
    calls = (Array.isArray(parsed) ? parsed : [parsed]) as Array<{ method?: unknown; params?: unknown }>;
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  if (calls.length === 0 || calls.length > DEVNET_MAX_BATCH || calls.some((call) => typeof call.method !== "string" || !ALLOWED.has(call.method))) {
    return Response.json({ error: "method not allowed" }, { status: 403 });
  }
  for (const call of calls) {
    const problem = paramProblem(call.method as string, call.params);
    if (problem) return Response.json({ error: problem }, { status: 400 });
  }
  const verdict = await getRateStore().consume((deps.now ?? Date.now)(), [
    { key: "devnet:global", limit: DEVNET_GLOBAL_LIMIT, windowMs: WINDOW_MS, n: calls.length },
    { key: `devnet:${clientIp(request)}`, limit: DEVNET_RATE_LIMIT, windowMs: WINDOW_MS, n: calls.length },
  ]);
  if (!verdict.ok) return Response.json({ error: "Too many requests, slow down" }, { status: 429 });
  try {
    const res = await forward(PUBLIC_DEVNET, body, deps.fetch ?? fetch);
    return new Response(await res.text(), {
      status: res.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Devnet RPC unreachable" } }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/devnet")({
  server: {
    handlers: {
      POST: async ({ request }) => handleDevnetProxy(request),
    },
  },
});
