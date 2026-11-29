import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { parseSwapBuildBody } from "@/lib/vela/mainnet-swap";
import { buildMainnetSwap, SwapBuildError } from "@/lib/vela/swap-build.server";

const NO_STORE = { "cache-control": "no-store" };
const WINDOW_MS = 60_000;
const LIMIT = 20;
const hits = new Map<string, number[]>();

function limited(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 2_000) hits.delete(hits.keys().next().value!);
  return list.length > LIMIT;
}

/**
 * POST /api/swap-build { inputMint, outputMint, amount (raw), slippageBps, userPublicKey }
 * -> an UNSIGNED mainnet v0 swap transaction with SolPortal's platform fee, for the Mainnet
 * Wallet (beta) to simulate, show and sign on the device. This route never signs or sends.
 */
export const Route = createFileRoute("/api/swap-build")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
        if (limited(ip)) return Response.json({ error: "Too many swap builds. Wait a minute." }, { status: 429, headers: NO_STORE });
        const body = await request.json().catch(() => null);
        const parsed = parseSwapBuildBody(body, isSolanaAddress);
        if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
        try {
          return Response.json(await buildMainnetSwap(parsed.value), { headers: NO_STORE });
        } catch (error) {
          const status = error instanceof SwapBuildError ? error.status : 502;
          const message = error instanceof SwapBuildError ? error.message : "Couldn't build the swap right now.";
          return Response.json({ error: message }, { status, headers: NO_STORE });
        }
      },
    },
  },
});
