// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { loadTelegramTonMarket } from "@/lib/telegram/ton-market.server";
import { telegramTonMarketCacheControl } from "@/lib/telegram/ton-market";
import { cachedTonSparklines } from "@/lib/telegram/ton-sparklines.server";

/**
 * GET /api/telegram-ton-market?tab=trending|top|surge
 * The Telegram Mini App's expanded TON Market list only. The web/dApp Market
 * keeps /api/market-coins and its Instaswap-swappable filter, unchanged.
 * Public prices, nothing about the user is read or sent upstream. 60/min per IP;
 * the feed itself is server-cached, so this only stops hammering.
 */
export async function handleTelegramTonMarket(request: Request, now = Date.now()): Promise<Response> {
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [{ key: `tgtonmarket:${ip}`, limit: 60, windowMs: 60_000 }]);
  if (!rate.ok) {
    return Response.json(
      { network: "ton", tab: "trending", coins: [], networks: [], updatedAt: now, stale: false, unavailable: true, sources: [] },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }
  const url = new URL(request.url);
  try {
    const feed = await loadTelegramTonMarket(url.searchParams.get("tab") ?? "trending");
    // Warm graphs ride along cache-only (no upstream call, list never waits on charts).
    const sparks = await cachedTonSparklines(feed.coins.map((c) => c.poolAddress ?? "")).catch(() => ({}));
    // Degraded (unavailable, stale or thin partial) is no-store: a CDN
    // copy of a blank Market outlived the transient failure that made
    // it; the origin cooldown bounds upstream calls instead.
    return Response.json({ ...feed, sparks }, {
      headers: { "cache-control": telegramTonMarketCacheControl(feed) },
    });
  } catch {
    return Response.json(
      { network: "ton", tab: "trending", coins: [], networks: [], updatedAt: Date.now(), stale: false, unavailable: true, sources: [] },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }
}

export const Route = createFileRoute("/api/telegram-ton-market")({
  server: {
    handlers: {
      GET: async ({ request }) => handleTelegramTonMarket(request),
    },
  },
});
