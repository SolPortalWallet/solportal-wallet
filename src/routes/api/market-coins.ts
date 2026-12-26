// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { loadMarketCoins } from "@/lib/vela/market-feed.server";

/** GET /api/market-coins?network=all|eth|sol|...&tab=trending|top|surge[&board=top30]
 * board=top30 is the web ECOSYSTEM board's opt-in: Solana rows become the
 * Jupiter-verified top 30 by market cap. Without it (Telegram) unchanged. */
export const Route = createFileRoute("/api/market-coins")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        try {
          const feed = await loadMarketCoins(url.searchParams.get("network") ?? "all", url.searchParams.get("tab") ?? "trending", url.searchParams.get("board"));
          return Response.json(feed, {
            headers: { "cache-control": "public, max-age=30, s-maxage=45, stale-while-revalidate=60" },
          });
        } catch {
          return Response.json(
            { network: "all", tab: "trending", coins: [], networks: [], updatedAt: Date.now(), stale: false, unavailable: true, sources: [] },
            { status: 200, headers: { "cache-control": "no-store" } },
          );
        }
      },
    },
  },
});
