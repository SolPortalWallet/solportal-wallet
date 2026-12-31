// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { loadBnbSendPrices } from "@/lib/vela/eth-send-price.server";
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";

/** GET /api/bnb-send-price → two-source SOL-per-BNB + SOL-per-stable quotes for the BNB Chain send caps. */
export const Route = createFileRoute("/api/bnb-send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isFirstPartyBrowserRequest(request)) return Response.json({ quotes: [], stableQuotes: [] }, { status: 403 });
        const limited = await limitPerIp(request, "bnb-send-price", 30, 300, Date.now());
        if (limited) return limited;
        const prices = await loadBnbSendPrices().catch(() => ({ quotes: [], stableQuotes: [] }));
        return Response.json(prices, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
