// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { isSolanaAddress } from "@/lib/vela/address";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { parseSwapBuildBody } from "@/lib/vela/mainnet-swap";
import { buildMainnetSwap, SwapBuildError } from "@/lib/vela/swap-build.server";

const NO_STORE = { "cache-control": "no-store" };
export const SWAP_BUILD_WINDOW_MS = 60_000;
export const SWAP_BUILD_LIMIT = 20;
/**
 * The request carries no transaction: the client sends only flow, three
 * addresses (44 characters at most), an amount of at most 20 digits and a
 * slippage of 1-1000, which is 249 bytes of JSON at the largest valid
 * values. 2 KiB keeps over 8x headroom, so no legitimate build can hit it.
 */
export const SWAP_BUILD_MAX_BODY_BYTES = 2 * 1024;

/**
 * POST /api/swap-build { inputMint, outputMint, amount (raw), slippageBps, userPublicKey }
 * -> an UNSIGNED mainnet v0 swap transaction with SolPortal's platform fee, for the Mainnet
 * Wallet (beta) to simulate, show and sign on the device. This route never signs or sends.
 */
export async function handleSwapBuild(request: Request): Promise<Response> {
  const ip = clientIp(request);
  const limited = await getRateStore().consume(Date.now(), [
    { key: `swap:${ip}`, limit: SWAP_BUILD_LIMIT, windowMs: SWAP_BUILD_WINDOW_MS, n: 1, algorithm: "sliding" },
  ]);
  if (!limited.ok) return Response.json({ error: "Too many swap builds. Wait a minute." }, { status: 429, headers: NO_STORE });
  const read = await readBoundedBody(request, SWAP_BUILD_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") return Response.json({ error: "Request too large." }, { status: 413, headers: NO_STORE });
  let body: unknown = null;
  try {
    body = JSON.parse(read.ok ? read.text : "") as unknown;
  } catch {
    body = null;
  }
  const parsed = parseSwapBuildBody(body, isSolanaAddress);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  try {
    return Response.json(await buildMainnetSwap(parsed.value), { headers: NO_STORE });
  } catch (error) {
    const status = error instanceof SwapBuildError ? error.status : 502;
    const message = error instanceof SwapBuildError ? error.message : "Couldn't build the swap right now.";
    return Response.json({ error: message }, { status, headers: NO_STORE });
  }
}

export const Route = createFileRoute("/api/swap-build")({
  server: {
    handlers: {
      POST: async ({ request }) => handleSwapBuild(request),
    },
  },
});
