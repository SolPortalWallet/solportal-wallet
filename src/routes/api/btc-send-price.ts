// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { loadBtcSendPrices } from "@/lib/vela/eth-send-price.server";
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";

/** GET /api/btc-send-price → two-source SOL-per-BTC quotes for the BTC send cap. */
export const Route = createFileRoute("/api/btc-send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isFirstPartyBrowserRequest(request)) return Response.json({ quotes: [] }, { status: 403 });
        const limited = await limitPerIp(request, "btc-send-price", 30, 300, Date.now());
        if (limited) return limited;
        const prices = await loadBtcSendPrices().catch(() => ({ quotes: [] }));
        return Response.json(prices, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
