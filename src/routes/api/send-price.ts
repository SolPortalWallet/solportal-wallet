// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { splSendAsset } from "@/lib/vela/spl-send";
import { loadSendPrices } from "@/lib/vela/send-price.server";
import { limitPerIp } from "@/lib/api-guard.server";

/** GET /api/send-price?mint=<pinned mint> → two-source quotes for SPL send cap. Registry mints only. */
export const Route = createFileRoute("/api/send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const mint = new URL(request.url).searchParams.get("mint") ?? "";
        if (!isSolanaAddress(mint) || !splSendAsset(mint)) return Response.json({ quotes: [] }, { status: 400 });
        const limited = await limitPerIp(request, "send-price", 30, 300, Date.now());
        if (limited) return limited;
        const quotes = await loadSendPrices(mint).catch(() => []);
        return Response.json({ quotes }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
