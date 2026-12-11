// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { loadTonSparklinesDetailed, TON_SPARK_BATCH_SIZE, validTonPools } from "@/lib/telegram/ton-sparklines.server";

/**
 * GET /api/telegram-ton-sparklines?pools=a (the client asks per pool; up to 12 accepted).
 * Public pool candles only; nothing about the user is read or sent upstream.
 * Only a complete answer is CDN-cached (60m + stale-while-revalidate; 15m candles, so a graph can be up to an hour old), so a
 * per-pool graph is shared/instant on repeat, while a partial or transient
 * miss is no-store and carries retryMs — never a cached blank.
 */
export async function handleTelegramTonSparklines(request: Request, now = Date.now()): Promise<Response> {
  const ip = rateLimitIp(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown");
  const rate = await getRateStore().consume(now, [{ key: `tgtonsparks:${ip}`, limit: 180, windowMs: 60_000 }]);
  if (!rate.ok) return Response.json({ sparks: {}, retryMs: 15_000 }, { status: 429, headers: { "cache-control": "no-store" } });
  const pools = validTonPools((new URL(request.url).searchParams.get("pools") ?? "").split(","));
  if (!pools.length) return Response.json({ error: "no valid pools" }, { status: 400 });
  if (pools.length > TON_SPARK_BATCH_SIZE) return Response.json({ error: `at most ${TON_SPARK_BATCH_SIZE} pools` }, { status: 400 });
  const { sparks, retryMs } = await loadTonSparklinesDetailed(pools).catch(() => ({ sparks: {}, retryMs: 5_000 }));
  const complete = retryMs === 0 && Object.keys(sparks).length === pools.length;
  return Response.json(
    { sparks, retryMs },
    { headers: { "cache-control": complete ? "public, max-age=300, s-maxage=3600, stale-while-revalidate=3600" : "no-store" } },
  );
}

export const Route = createFileRoute("/api/telegram-ton-sparklines")({
  server: { handlers: { GET: async ({ request }) => handleTelegramTonSparklines(request) } },
});
