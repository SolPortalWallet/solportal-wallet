// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { isNativeSparkId, SPARK_BATCH_SIZE, uniqueMints, type SparkPoint } from "@/lib/vela/sparklines";
import { loadNativeEvmSparkline, loadSparklinesDetailed, type NativeEvmSparkId } from "@/lib/vela/sparklines.server";
import { loadPinnedCoinCandles } from "@/lib/telegram/ton-sparklines.server";
import { marketSpark24h } from "@/lib/telegram/coin-chart";
import { limitPerIp } from "@/lib/api-guard.server";
import { clientIp } from "@/lib/rate-store";

/**
 * Batched 24h sparklines: GET /api/sparklines?mints=a,b,c (up to SPARK_BATCH_SIZE).
 * Solana mints plus the exact native ids (native-eth/bnb/btc/gram) for the
 * other-chain Home rows — never a client network, token or pool. Coins without a
 * real series are left out; transient blanks carry retryMs.
 */
export async function handleSparklines(request: Request): Promise<Response> {
  const raw = new URL(request.url).searchParams.get("mints") ?? "";
  const wanted = uniqueMints(raw.split(","));
  const mints = wanted.filter(isSolanaAddress);
  const natives = wanted.filter(isNativeSparkId);
  if (!mints.length && !natives.length) return Response.json({ error: "no valid mints" }, { status: 400 });
  if (mints.length + natives.length > SPARK_BATCH_SIZE) return Response.json({ error: `at most ${SPARK_BATCH_SIZE} mints` }, { status: 400 });
  const limited = await limitPerIp(request, "sparklines", 60, 900);
  if (limited) return limited;
  // Same normalized IP limitPerIp keys on: upstream misses spend TON's
  // exact per-IP chart allowance, cache hits stay free.
  const ip = clientIp(request);
  const sparks: Record<string, SparkPoint[]> = {};
  let retryMs = 0;
  // All loads in parallel: in series their upstream deadlines stacked
  // past the serverless budget and one slow leg lost every graph in the batch.
  const evmIds = natives.filter((id): id is NativeEvmSparkId => id !== "native-gram");
  const [sol, evm, gramOut] = await Promise.all([
    mints.length ? loadSparklinesDetailed(mints, undefined, clientIp(request)) : null,
    Promise.all(
      evmIds.map((id) =>
        loadNativeEvmSparkline(id, undefined, ip)
          .then((r) => [id, r] as const)
          .catch(() => [id, { points: [] as SparkPoint[], retryMs: 5_000 }] as const),
      ),
    ),
    natives.includes("native-gram") ? loadPinnedCoinCandles("gram", "15m", undefined, ip).catch(() => null) : null,
  ]);
  if (sol) {
    Object.assign(sparks, sol.sparks);
    retryMs = Math.max(retryMs, sol.retryMs);
  }
  for (const [id, r] of evm) {
    if (r.points.length >= 2) sparks[id] = r.points;
    retryMs = Math.max(retryMs, r.retryMs);
  }
  if (natives.includes("native-gram")) {
    // GRAM's pinned DeDust pool, same loader/budget as Telegram Market. A
    // stale-flagged or sparse/gapped series is no line, never an old chart —
    // and a blanked GRAM is a partial answer: retryMs is forced so the blank
    // is never CDN-cached as settled (stale last-good carries retryMs 0).
    const gram = gramOut && !("stale" in gramOut && gramOut.stale) ? marketSpark24h(gramOut.candles, Date.now()) : { points: [], change24hPct: null };
    if (gram.points.length >= 2) sparks["native-gram"] = gram.points;
    else retryMs = Math.max(retryMs, gramOut?.retryMs ?? 0, 5_000);
  }
  // A partial answer is never CDN-cached: that kept real graphs blank
  // for five minutes after one upstream 429 (phone, 2026-12-14). A missing
  // big-four native is partial too — those four coins always have a real
  // series upstream, so a blank is a delivery failure, not a settled answer
  // worth caching while the client retries (Joe, 2026-12-22).
  const nativeMissing = natives.some((id) => !sparks[id]);
  return Response.json(
    { sparks, retryMs },
    { headers: { "cache-control": retryMs > 0 || nativeMissing ? "no-store" : "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } },
  );
}

export const Route = createFileRoute("/api/sparklines")({
  server: {
    handlers: {
      GET: async ({ request }) => handleSparklines(request),
    },
  },
});
