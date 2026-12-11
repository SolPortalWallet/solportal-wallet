// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { loadLivePrice } from "@/lib/vela/helius.server";
import { limitPerIp } from "@/lib/api-guard.server";

const SOL_MINT = "So11111111111111111111111111111111111111112";

export const Route = createFileRoute("/api/price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        // No mint means SOL, so a bare /api/price answers with the SOL price instead of an error.
        const mint = new URL(request.url).searchParams.get("mint")?.trim() || SOL_MINT;
        if (!isSolanaAddress(mint)) return Response.json({ error: "invalid mint" }, { status: 400 });
        const limited = await limitPerIp(request, "price", 120, 1_800);
        if (limited) return limited;
        try {
          const price = await loadLivePrice(mint);
          return Response.json(price, { headers: { "cache-control": "no-store" } });
        } catch {
          return Response.json({ error: "price unavailable" }, { status: 502 });
        }
      },
    },
  },
});
