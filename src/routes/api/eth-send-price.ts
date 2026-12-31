// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { loadEthSendPrices } from "@/lib/vela/eth-send-price.server";
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";

/** GET /api/eth-send-price → two-source SOL-per-ETH quotes for the native ETH send cap. */
export const Route = createFileRoute("/api/eth-send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isFirstPartyBrowserRequest(request)) return Response.json({ quotes: [] }, { status: 403 });
        const limited = await limitPerIp(request, "eth-send-price", 30, 300, Date.now());
        if (limited) return limited;
        const quotes = await loadEthSendPrices().catch(() => []);
        return Response.json({ quotes }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
