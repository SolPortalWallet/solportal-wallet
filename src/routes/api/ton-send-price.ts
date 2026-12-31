// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { tradableJetton } from "@/lib/vela/mainnet-core";
import { loadTonSendPrices } from "@/lib/vela/ton-send-price.server";
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";

/** GET /api/ton-send-price?id=<pinned jetton id> → two-source GRAM quotes. Registry ids only. */
export const Route = createFileRoute("/api/ton-send-price")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!isFirstPartyBrowserRequest(request)) return Response.json({ quotes: [] }, { status: 403 });
        const id = new URL(request.url).searchParams.get("id") ?? "";
        if (!tradableJetton(id)) return Response.json({ quotes: [] }, { status: 400 });
        const limited = await limitPerIp(request, "ton-send-price", 30, 300, Date.now());
        if (limited) return limited;
        const quotes = await loadTonSendPrices(id).catch(() => []);
        return Response.json({ quotes }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
