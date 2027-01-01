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
 *
 * Joe, 2026-12-31 (ETH chart stuck "busy"): those caches were
 * in-memory per serverless instance only, so a cold instance paid
 * pool discovery + OHLCV from the shared budget and lost. Answers
 * and pool refs now also ride the shared Redis exactly like the
 * 2026-12-22 sparkline fix: exact coin:tf keys, write-on-fresh
 * only (one SET per fresh answer; pool SET only when the refs
 * actually change), a stored answer inside its timeframe TTL
 * serves fresh with no upstream spend, an older one inside the
 * 6h stale bound serves labelled stale on transient failure, and
 * anything older — or for the wrong coin/timeframe — never
 * serves. Redis down/unconfigured fails open to the old path:
 * upstream, then honest busy. Never fake data, no budget increase,
 * the shared door's 429 hard stop is untouched.
 */
import { Redis } from "@upstash/redis";
import { limitPerIp } from "@/lib/api-guard.server";
import { clientIp, redisCredentials } from "@/lib/rate-store";
import { COIN_TIMEFRAME_QUERY, isCoinTimeframe, parseCoinCandles, type CoinCandle, type CoinTimeframe } from "@/lib/telegram/coin-chart";
import { loadPinnedCoinCandles } from "@/lib/telegram/ton-sparklines.server";
import { isBigFourChartId, parseBigFourChart, type BigFourChartAnswer, type BigFourChartId } from "@/lib/vela/big-four-chart";
import { parseGeckoTopPools, type GeckoPoolRef } from "@/lib/vela/sparklines";
import { otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { NATIVE_EVM_SPARK_SOURCES, getSolanaGeckoJson, type NativeEvmSparkId, type SolanaGeckoResult } from "@/lib/vela/sparklines.server";

/** Shared last-good store: public candle answers + proven pool refs, nothing about a user. */
export type BigFourChartStore = {
  getAnswer: (coin: BigFourChartId, tf: CoinTimeframe) => Promise<unknown>;
  setAnswer: (coin: BigFourChartId, tf: CoinTimeframe, value: unknown) => Promise<void>;
  getPools: (coin: BigFourChartId) => Promise<unknown>;
  setPools: (coin: BigFourChartId, value: unknown) => Promise<void>;
};

export type BigFourChartDeps = {
  now?: () => number;
  /** Shared-budget GeckoTerminal door; omitted = the real one, never free. */
  get?: (url: string, deadline: number, ip?: string) => Promise<SolanaGeckoResult>;
  /** GRAM pinned-pool loader; omitted = Telegram's real one. */
  gram?: (tf: CoinTimeframe, ip?: string) => Promise<{ candles: CoinCandle[]; retryMs: number; stale?: boolean; asOf?: number } | null>;
  /** Shared Redis last-good; omitted = the real one, null = memory only. */
  store?: BigFourChartStore | null;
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
/**
 * Pinned registry contracts (exact identity, never symbol):
 * Ethereum stables + ETH Market 5 ERC-20s + BNB Market 5 BEP-20s.
 * Addresses read from the registry
 * itself so chart identity can never drift from Send/Home identity.
 * Pool discovery is the same proven-side GeckoTerminal path the
 * stables already ride — one shared budget door, write-on-fresh
 * Redis, labelled stale <=6h, 429 hard stop untouched.
 */
const PINNED_REGISTRY_SOURCES: Partial<Record<BigFourChartId, { network: string; address: string }>> = Object.fromEntries(
  (
    [
      ["usdt-eth", "eth.usdt"],
      ["usdc-eth", "eth.usdc"],
      ["link-eth", "eth.link"],
      ["uni-eth", "eth.uni"],
      ["pepe-eth", "eth.pepe"],
      ["aave-eth", "eth.aave"],
      ["shib-eth", "eth.shib"],
      ["usdt-bsc", "bsc.usdt"],
      ["usdc-bsc", "bsc.usdc"],
      ["aster-bsc", "bsc.aster"],
      ["cake-bsc", "bsc.cake"],
      ["twt-bsc", "bsc.twt"],
    ] as const
  ).map(([chartId, registryId]) => {
    const coin = otherEcosystemCoin(registryId)!;
    return [chartId, { network: coin.chain, address: coin.contract }];
  }),
);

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

let redis: Redis | null | undefined;
function sharedRedis(): Redis | null {
  if (redis === undefined) {
    const c = redisCredentials(process.env);
    redis = c ? new Redis({ url: c.url, token: c.token }) : null;
  }
  return redis;
}
const timed = <T,>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), 600))]);
/** Fail-open public store, mirroring sparklines.server sharedStore. */
const sharedStore: BigFourChartStore = {
  getAnswer: async (coin, tf) => {
    const r = sharedRedis();
    return r ? timed(r.get(`bigfour:v1:${coin}:${tf}`)).catch(() => null) : null;
  },
  setAnswer: async (coin, tf, value) => {
    const r = sharedRedis();
    // Kept to the stale bound, not the fresh TTL: freshness is judged
    // by the stored fetch time on read, older is transient fallback.
    if (r) await timed(r.set(`bigfour:v1:${coin}:${tf}`, value, { ex: STALE_MAX_MS / 1000 })).catch(() => {});
  },
  getPools: async (coin) => {
    const r = sharedRedis();
    return r ? timed(r.get(`bigfour:pools:v1:${coin}`)).catch(() => null) : null;
  },
  setPools: async (coin, value) => {
    const r = sharedRedis();
    if (r) await timed(r.set(`bigfour:pools:v1:${coin}`, value, { ex: POOL_TTL_MS / 1000 })).catch(() => {});
  },
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);

/**
 * Redis is not trusted blind: a stored answer must re-clear the
 * client parser bound to this exact coin+timeframe, carry real
 * candles, have been written fresh (a stored stale flag refuses),
 * and sit inside the stale bound with a sane fetch time.
 */
function cleanStoredAnswer(v: unknown, coin: BigFourChartId, tf: CoinTimeframe, now: number): Entry | null {
  const root = rec(v);
  const at = root?.at;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || at > now + 60_000 || now - at > STALE_MAX_MS) return null;
  const answer = parseBigFourChart(root?.answer, coin, tf);
  if (!answer || !answer.candles.length || answer.stale || answer.retryMs !== 0 || answer.unavailable) return null;
  return { at, answer };
}

/** Stored proven pools re-validated like sparklines: exact EVM pool shape, real side, deduped, capped. */
const EVM_POOL = /^0x[0-9a-fA-F]{40}$/;
function cleanStoredPools(v: unknown, now: number): { at: number; refs: GeckoPoolRef[] } | null {
  const root = rec(v);
  const at = root?.at;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || at > now + 60_000 || now - at >= POOL_TTL_MS) return null;
  if (!Array.isArray(root?.refs)) return null;
  const refs: GeckoPoolRef[] = [];
  const seen = new Set<string>();
  for (const x of root.refs.slice(0, 10)) {
    const row = rec(x);
    const pool = row?.pool;
    if (typeof pool !== "string" || !EVM_POOL.test(pool) || seen.has(pool.toLowerCase())) continue;
    if (row?.side !== "base" && row?.side !== "quote") continue;
    seen.add(pool.toLowerCase());
    refs.push({ pool, side: row.side });
    if (refs.length >= 3) break;
  }
  return refs.length ? { at, refs } : null;
}

const sameRefs = (a: GeckoPoolRef[], b: GeckoPoolRef[]): boolean =>
  a.length === b.length && a.every((r, i) => r.pool === b[i]!.pool && r.side === b[i]!.side);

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
  const store = deps.store === undefined ? sharedStore : deps.store;
  const job = (async (): Promise<BigFourChartAnswer> => {
    // Cold instance: the shared store's answer for this exact
    // coin:tf. Inside the timeframe TTL it is fresh by the same
    // rule memory uses, so it serves with no upstream spend.
    let stored: Entry | null = null;
    if (store) {
      stored = cleanStoredAnswer(await store.getAnswer(coin, tf).catch(() => null), coin, tf, now());
      if (stored && now() - stored.at < COIN_TIMEFRAME_QUERY[tf].ttlMs) {
        candleCache.set(key, stored);
        return stored.answer;
      }
    }
    const newest = [hit, stored]
      .filter((e): e is Entry => !!e && e.answer.candles.length > 0 && now() - e.at <= STALE_MAX_MS)
      .sort((a, b) => b.at - a.at)[0];
    const lastGood = newest ? { ...newest.answer, stale: true, asOf: newest.at, retryMs: 0 } : null;
    const transient = (retryMs: number) => lastGood ?? blank(coin, tf, { retryMs: Math.max(1_000, retryMs) });
    const missAt = missCache.get(key);
    if (missAt !== undefined && now() - missAt < MISS_TTL_MS) return lastGood ?? blank(coin, tf, { unavailable: "no-candles" });
    /** Write-on-fresh only: memory + one shared SET, never for stale/busy/miss. */
    const keepFresh = async (answer: BigFourChartAnswer): Promise<BigFourChartAnswer> => {
      const entry = { at: now(), answer };
      candleCache.set(key, entry);
      missCache.delete(key);
      if (store) await store.setAnswer(coin, tf, entry).catch(() => {});
      return answer;
    };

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
      if (answer.stale) {
        // The Telegram loader's own stale vs ours: newest wins, and
        // a stale answer never overwrites the shared fresh record.
        return lastGood && (answer.asOf === null || lastGood.asOf! >= answer.asOf) ? lastGood : answer;
      }
      return keepFresh(answer);
    }

    const source = PINNED_REGISTRY_SOURCES[coin] ?? NATIVE_EVM_SPARK_SOURCES[EVM_IDS[coin]!];
    const gecko = `https://api.geckoterminal.com/api/v2/networks/${source.network}`;
    const get = deps.get ?? ((url: string, deadline: number, i?: string) => getSolanaGeckoJson(url, deadline, {}, i));
    const deadline = now() + BUDGET_MS;

    let refs = poolCache.get(coin)?.refs;
    if (!refs || now() - (poolCache.get(coin)?.at ?? 0) >= POOL_TTL_MS) {
      // Cold instance: proven pool refs from the shared store skip
      // the discovery call entirely (one budget call saved).
      const fromStore = store ? cleanStoredPools(await store.getPools(coin).catch(() => null), now()) : null;
      if (fromStore) {
        refs = fromStore.refs;
        poolCache.set(coin, fromStore);
      }
    }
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
      if (store) await store.setPools(coin, { at: now(), refs }).catch(() => {});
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
      // Pool SET only when promotion actually reorders (burn budget).
      if (!sameRefs(promoted, refs) && store) await store.setPools(coin, { at: now(), refs: promoted }).catch(() => {});
      poolCache.set(coin, { at: now(), refs: promoted });
      return keepFresh(blank(coin, tf, { candles, pool: ref.pool, side: ref.side }));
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
      { error: "Send one chart coin (btc, eth, bnb, gram, usdt-eth, usdc-eth, link-eth, uni-eth, pepe-eth, aave-eth, shib-eth, usdt-bsc, usdc-bsc, aster-bsc, cake-bsc or twt-bsc) and one timeframe (15m, 1H, 4H or 1D)." },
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
