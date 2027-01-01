// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { loadEthSendPrices } from "@/lib/vela/eth-send-price.server";
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";

/** GET /api/eth-send-price?asset=eth.link → two-source SOL-per-ETH + SOL-per-coin quotes for the Ethereum send caps. Asset-scoped so one send never prices every pinned ERC-20. */
export const Route = createFileRoute("/api/eth-send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isFirstPartyBrowserRequest(request)) return Response.json({ quotes: [], stableQuotes: [] }, { status: 403 });
        const limited = await limitPerIp(request, "eth-send-price", 30, 300, Date.now());
        if (limited) return limited;
        const asset = new URL(request.url).searchParams.get("asset") ?? undefined;
        const prices = await loadEthSendPrices(Date.now(), asset && /^eth\.[a-z]+$/.test(asset) ? asset : undefined)
          .catch(() => ({ quotes: [], stableQuotes: [] }));
        return Response.json(prices, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
