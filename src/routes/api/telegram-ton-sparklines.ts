// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { loadTonSparklines, TON_SPARK_BATCH_SIZE, validTonPools } from "@/lib/telegram/ton-sparklines.server";

/**
 * GET /api/telegram-ton-sparklines?pools=a,b (at most 12 exact TON pool addresses).
 * Public pool candles only; nothing about the user is read or sent upstream.
 */
export async function handleTelegramTonSparklines(request: Request, now = Date.now()): Promise<Response> {
  const ip = rateLimitIp(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown");
  const rate = await getRateStore().consume(now, [{ key: `tgtonsparks:${ip}`, limit: 30, windowMs: 60_000 }]);
  if (!rate.ok) return Response.json({ sparks: {} }, { status: 429, headers: { "cache-control": "no-store" } });
  const pools = validTonPools((new URL(request.url).searchParams.get("pools") ?? "").split(","));
  if (!pools.length) return Response.json({ error: "no valid pools" }, { status: 400 });
  if (pools.length > TON_SPARK_BATCH_SIZE) return Response.json({ error: `at most ${TON_SPARK_BATCH_SIZE} pools` }, { status: 400 });
  const sparks = await loadTonSparklines(pools).catch(() => ({}));
  return Response.json({ sparks }, { headers: { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } });
}

export const Route = createFileRoute("/api/telegram-ton-sparklines")({
  server: { handlers: { GET: async ({ request }) => handleTelegramTonSparklines(request) } },
});
