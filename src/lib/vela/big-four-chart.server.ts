// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server loader for big-four coin page candles. ETH/BNB/BTC reuse the
 * Home graphs' pinned wrapped contracts (sparklines.server
 * NATIVE_EVM_SPARK_SOURCES) and proven-side pool discovery, then read
 * full OHLCV for the requested timeframe instead of 15m closes. GRAM
 * reuses Telegram's pinned-pool candle loader unchanged. Every
 * GeckoTerminal call rides the one shared chart budget door
 * (getSolanaGeckoJson) — no second allowance for this surface.
 *
 * Fresh candles cache per coin+timeframe for the timeframe TTL; a
 * transient failure serves bounded last-good labelled stale, else
 * retryMs (never a remembered no-chart); a settled empty answer is
 * remembered briefly as no-candles. Pool refs cache 2h, winner first.
 */
import { limitPerIp } from "@/lib/api-guard.server";
import { clientIp } from "@/lib/rate-store";
import { COIN_TIMEFRAME_QUERY, isCoinTimeframe, parseCoinCandles, type CoinCandle, type CoinTimeframe } from "@/lib/telegram/coin-chart";
import { loadPinnedCoinCandles } from "@/lib/telegram/ton-sparklines.server";
import { isBigFourChartId, type BigFourChartAnswer, type BigFourChartId } from "@/lib/vela/big-four-chart";
import { parseGeckoTopPools, type GeckoPoolRef } from "@/lib/vela/sparklines";
import { NATIVE_EVM_SPARK_SOURCES, getSolanaGeckoJson, type NativeEvmSparkId, type SolanaGeckoResult } from "@/lib/vela/sparklines.server";

export type BigFourChartDeps = {
  now?: () => number;
  /** Shared-budget GeckoTerminal door; omitted = the real one, never free. */
  get?: (url: string, deadline: number, ip?: string) => Promise<SolanaGeckoResult>;
  /** GRAM pinned-pool loader; omitted = Telegram's real one. */
  gram?: (tf: CoinTimeframe, ip?: string) => Promise<{ candles: CoinCandle[]; retryMs: number; stale?: boolean; asOf?: number } | null>;
};

const BUDGET_MS = 9_000;
const POOL_TTL_MS = 2 * 60 * 60_000;
const MISS_TTL_MS = 10 * 60_000;
const STALE_MAX_MS = 6 * 60 * 60_000;

const EVM_IDS: Partial<Record<BigFourChartId, NativeEvmSparkId>> = {
  eth: "native-eth",
  bnb: "native-bnb",
  btc: "native-btc",
};
/** Pinned registry stable contracts (exact identity, never symbol). */
const STABLE_SOURCES: Partial<Record<BigFourChartId, { network: string; address: string }>> = {
  "usdt-eth": { network: "eth", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
  "usdc-eth": { network: "eth", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
};

type Entry = { at: number; answer: BigFourChartAnswer };
const candleCache = new Map<string, Entry>();
const missCache = new Map<string, number>();
const poolCache = new Map<string, { at: number; refs: GeckoPoolRef[] }>();
const inflight = new Map<string, Promise<BigFourChartAnswer>>();

export function clearBigFourChartCache(): void {
  candleCache.clear();
  missCache.clear();
  poolCache.clear();
  inflight.clear();
}

const blank = (coin: BigFourChartId, tf: CoinTimeframe, over: Partial<BigFourChartAnswer> = {}): BigFourChartAnswer => ({
  coin,
  tf,
  candles: [],
  pool: null,
  side: null,
  stale: false,
  asOf: null,
  retryMs: 0,
  unavailable: null,
  ...over,
});

export async function loadBigFourChart(
  coin: BigFourChartId,
  tf: CoinTimeframe,
  deps: BigFourChartDeps = {},
  ip?: string,
): Promise<BigFourChartAnswer> {
  const now = deps.now ?? Date.now;
  const key = `${coin}:${tf}`;
  const hit = candleCache.get(key);
  if (hit && now() - hit.at < COIN_TIMEFRAME_QUERY[tf].ttlMs) return hit.answer;
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = (async (): Promise<BigFourChartAnswer> => {
    const lastGood =
      hit && hit.answer.candles.length && now() - hit.at <= STALE_MAX_MS
        ? { ...hit.answer, stale: true, asOf: hit.at, retryMs: 0 }
        : null;
    const transient = (retryMs: number) => lastGood ?? blank(coin, tf, { retryMs: Math.max(1_000, retryMs) });
    const missAt = missCache.get(key);
    if (missAt !== undefined && now() - missAt < MISS_TTL_MS) return lastGood ?? blank(coin, tf, { unavailable: "no-candles" });

    if (coin === "gram") {
      const gram = deps.gram ?? ((t: CoinTimeframe, i?: string) => loadPinnedCoinCandles("gram", t, undefined, i));
      const out = await gram(tf, ip).catch(() => null);
      if (!out) return transient(5_000);
      if (!out.candles.length) {
        if (out.retryMs > 0) return transient(out.retryMs);
        missCache.set(key, now());
        return lastGood ?? blank(coin, tf, { unavailable: "no-candles" });
      }
      const answer = blank(coin, tf, {
        candles: out.candles,
        stale: out.stale === true,
        asOf: out.stale ? (out.asOf ?? null) : null,
      });
      if (!answer.stale) candleCache.set(key, { at: now(), answer });
      missCache.delete(key);
      return answer;
    }

    const source = STABLE_SOURCES[coin] ?? NATIVE_EVM_SPARK_SOURCES[EVM_IDS[coin]!];
    const gecko = `https://api.geckoterminal.com/api/v2/networks/${source.network}`;
    const get = deps.get ?? ((url: string, deadline: number, i?: string) => getSolanaGeckoJson(url, deadline, {}, i));
    const deadline = now() + BUDGET_MS;

    let refs = poolCache.get(coin)?.refs;
    if (!refs || now() - (poolCache.get(coin)?.at ?? 0) >= POOL_TTL_MS) {
      const res = await get(`${gecko}/tokens/multi/${encodeURIComponent(source.address)}?include=top_pools`, deadline, ip);
      if (!res.ok) return transient(res.transient ? res.waitMs : 5_000);
      const found = parseGeckoTopPools(res.body);
      const foundKey = Object.keys(found).find((k) => k.toLowerCase() === source.address.toLowerCase());
      refs = foundKey ? found[foundKey] : undefined;
      if (!refs?.length) {
        missCache.set(key, now());
        return lastGood ?? blank(coin, tf, { unavailable: "no-candles" });
      }
      poolCache.set(coin, { at: now(), refs });
    }

    const q = COIN_TIMEFRAME_QUERY[tf];
    for (const ref of refs) {
      const res = await get(
        `${gecko}/pools/${encodeURIComponent(ref.pool)}/ohlcv/${q.timeframe}?aggregate=${q.aggregate}&limit=${q.limit}&currency=usd&token=${ref.side}`,
        deadline,
        ip,
      );
      if (!res.ok) {
        if (res.transient) return transient(res.waitMs);
        continue;
      }
      const candles = parseCoinCandles(res.body, q.limit);
      if (!candles.length) continue;
      const promoted = [ref, ...refs.filter((r) => r.pool !== ref.pool)];
      poolCache.set(coin, { at: now(), refs: promoted });
      const answer = blank(coin, tf, { candles, pool: ref.pool, side: ref.side });
      candleCache.set(key, { at: now(), answer });
      missCache.delete(key);
      return answer;
    }
    missCache.set(key, now());
    return lastGood ?? blank(coin, tf, { unavailable: "no-candles" });
  })();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}

export async function handleBigFourChart(request: Request, deps: BigFourChartDeps = {}): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const coins = params.getAll("coin");
  const tfs = params.getAll("tf");
  if (coins.length !== 1 || !isBigFourChartId(coins[0]) || tfs.length !== 1 || !isCoinTimeframe(tfs[0])) {
    return Response.json(
      { error: "Send one chart coin (btc, eth, bnb, gram, usdt-eth or usdc-eth) and one timeframe (15m, 1H, 4H or 1D)." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  const limited = await limitPerIp(request, "big-four-chart", 60, 900, (deps.now ?? Date.now)());
  if (limited) return limited;
  const out = await loadBigFourChart(coins[0], tfs[0], deps, clientIp(request)).catch(() =>
    blank(coins[0] as BigFourChartId, tfs[0] as CoinTimeframe, { retryMs: 5_000 }),
  );
  const cacheable = out.candles.length > 0 && !out.stale && out.retryMs === 0;
  return Response.json(out, {
    headers: { "cache-control": cacheable ? "public, max-age=60, s-maxage=300" : "no-store" },
  });
}
