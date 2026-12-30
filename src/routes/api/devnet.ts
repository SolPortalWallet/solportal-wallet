// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { isAllowedOrigin, paramProblem } from "@/lib/rpc-proxy.server";
import { readBoundedBody, readBoundedResponseText } from "@/lib/vela/bounded-body.server";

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

export const DEVNET_MAX_UPSTREAM_BYTES = 4 * 1024 * 1024;
async function forward(url: string, body: string, doFetch: typeof fetch): Promise<{ status: number; text: string }> {
  // L20: deadline + byte bound cover the body read, not just headers.
  const res = await doFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const text = await readBoundedResponseText(res, DEVNET_MAX_UPSTREAM_BYTES);
  if (text === null) throw new Error("devnet upstream too large");
  return { status: res.status, text };
}

export async function handleDevnetProxy(request: Request, deps: { fetch?: typeof fetch; now?: () => number } = {}): Promise<Response> {
  const origin = request.headers.get("origin") ?? "";
  if (!isAllowedOrigin(origin, request.url)) return Response.json({ error: "origin not allowed" }, { status: 403 });
  const read = await readBoundedBody(request, DEVNET_MAX_BODY_BYTES);
  if (!read.ok) return Response.json({ error: read.reason === "too-large" ? "too large" : "bad json" }, { status: read.reason === "too-large" ? 413 : 400 });
  const body = read.text;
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
    return new Response(res.text, {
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
