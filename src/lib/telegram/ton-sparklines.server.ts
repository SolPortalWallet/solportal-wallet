// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Real 24h charts for Telegram TON Market rows. Each series is GeckoTerminal
 * OHLCV (15-minute base-token closes) for the exact pool that priced the row —
 * never a symbol lookup or a line built from % changes.
 *
 * Speed (phone check 2026-12-11: graphs trickled in, most rows blank): the old
 * shape made one request wait for up to 12 pools at 3-at-a-time, so one slow
 * pool blocked every graph, a transient failure was cached as "no data" for
 * 2 minutes, and the route CDN-cached that partial answer for 5 more. A live
 * check showed one pool answers in ~1s and a blank row (PX) really had 96
 * candles upstream — the data existed, delivery was the problem. GeckoTerminal
 * free is 30 calls/minute, so calls stay bounded, but now the client asks per
 * pool (each graph lands as soon as it is ready, and a per-pool URL is what a
 * CDN can actually reuse), only a real empty 200 is cached as a miss, errors
 * and 429 cooldowns are reported so the client can retry, and a 429 still
 * stops all further upstream chart calls on this instance until it passes.
 *
 * Round 2 (phone 2026-12-11: Home instant, Market still half blank): the
 * arithmetic is the bottleneck — up to ~60 pools against a 30/minute free
 * upstream, a 15-minute TTL, and a per-instance memory cache that a new
 * serverless instance does not have, so most opens started cold again.
 * 15-minute candles do not need a 15-minute cache: series are now kept
 * 60 minutes (a graph can be up to an hour old; prices beside it are not),
 * written through to the existing shared Redis/KV when configured, served
 * cache-only inside the Market feed itself, and upstream calls are budgeted
 * under the free limit instead of bursting into a 429 cooldown. The client
 * prewarms the feed's pools in the background from Home (see ton-sparkline).
 * No Vercel Cron: the repo's only cron is weekly and the plan's frequency
 * allowance is unknown, so a minute-level cron could be broken on arrival.
 */
import { mapLimited, parseGeckoOhlcv, SPARK_CANDLES, type SparkPoint } from "@/lib/vela/sparklines";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import { Redis } from "@upstash/redis";
import { getRateStore, redisCredentials } from "@/lib/rate-store";
import { noteBudgetDenial, upstreamBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { marketJetton, tradableJetton } from "@/lib/vela/mainnet-core";
import { cleanCoinCandles, COIN_TIMEFRAME_QUERY, isCoinTimeframe, parseCoinCandles, type CoinCandle } from "@/lib/telegram/coin-chart";

export const TON_SPARK_BATCH_SIZE = 13;
export const TON_SPARK_TTL_MS = 60 * 60_000;
const TTL_MS = TON_SPARK_TTL_MS;
const MISS_TTL_MS = 10 * 60_000;
/** Upstream chart calls per minute, shared across instances when Redis/KV is configured (audit C-M3: it was per-instance): under GeckoTerminal free (30), leaving room for the feed pages. */
export const TON_SPARK_UPSTREAM_PER_MIN = 24;
/** Sustained ceiling so junk pools cannot burn the free tier all day; warm pools are cache hits and never spend it. */
export const TON_SPARK_UPSTREAM_PER_DAY = 12_000;
/** Per-IP upstream MISSES only (audit 2026-12-12 M2): cache hits are free, one junk-pool script cannot take the shared minute or day. 18/min still lets a cold Market open land most visible graphs, then retryMs paces the rest. */
export const TON_SPARK_IP_MISS_PER_MIN = 18;
export const TON_SPARK_IP_MISS_PER_DAY = 600;
const DEFAULT_COOLDOWN_MS = 60_000;
const GECKO_TON = "https://api.geckoterminal.com/api/v2/networks/ton";

/** Shared public-series store (existing Redis/KV when configured). Pool address -> candles, nothing about a user. */
export type TonSparkStore = {
  get: (pools: string[]) => Promise<Record<string, SparkPoint[]>>;
  set: (pool: string, points: SparkPoint[]) => Promise<void>;
};
export type TonCandleStore = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: { at: number; candles: CoinCandle[] }) => Promise<void>;
};
export type TonSparkDeps = {
  get: (url: string) => Promise<{ status: number; body: unknown; retryAfter?: string | null }>;
  now?: () => number;
  store?: TonSparkStore | null;
  candleStore?: TonCandleStore | null;
};
export type TonCandleResult = { candles: CoinCandle[]; retryMs: number; stale?: boolean; asOf?: number };
/** retryMs > 0 means some wanted pools failed transiently (or are in 429 cooldown) and are worth asking again then. */
export type TonSparkResult = { sparks: Record<string, SparkPoint[]>; retryMs: number };

const cache = new Map<string, { at: number; points: SparkPoint[] }>();
const inflight = new Map<string, Promise<{ points: SparkPoint[]; transient: boolean }>>();
let cooldownUntil = 0;

export function clearTonSparkCache(): void {
  cache.clear();
  inflight.clear();
  cooldownUntil = 0;
  candleCache.clear(); candleInflight.clear(); candleMiss.clear();
  getRateStore().reset("gecko:ton-spark");
  getRateStore().reset("upstream:geckoterminal"); getRateStore().reset("upstream:hour:geckoterminal"); getRateStore().reset("upstream:day:geckoterminal");
}

/**
 * Unique, valid TON pool addresses only (friendly or raw); anything else never
 * reaches a URL. Friendly forms must pass the same CRC16/tag check as a wallet
 * address (audit C-M3: identity alone accepted any 48 chars, so one pool had
 * unbounded aliases), and aliases of one pool collapse to the first string.
 * The first string is kept, not rewritten to raw form, so the feed's warm
 * Redis/CDN keys and the client's response keys stay exactly as #178 left
 * them. Residual: EQ/UQ/raw spellings across separate requests are still
 * separate cache keys (three, not unbounded), and any real pool may be asked
 * for, not only feed pools; the shared budget below is what bounds that.
 */
export function validTonPools(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    const check = validateTonAddress(value.trim());
    if (!check.ok) continue;
    const identity = tonAddressIdentity(check.address);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    out.push(check.address);
  }
  return out;
}

function cleanPoints(v: unknown): SparkPoint[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is SparkPoint => !!x && Number.isFinite((x as SparkPoint).t) && Number.isFinite((x as SparkPoint).p)).slice(0, SPARK_CANDLES);
}
let redis: Redis | null | undefined;
function sharedRedis(): Redis | null {
  if (redis === undefined) { const c = redisCredentials(process.env); redis = c ? new Redis({ url: c.url, token: c.token }) : null; }
  return redis;
}
const timed = <T,>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), 600))]);
/** Fail-open: a slow/absent Redis never delays or breaks a graph; memory + CDN still work. */
const sharedStore: TonSparkStore = {
  get: async (pools) => {
    const r = sharedRedis(); if (!r || !pools.length) return {};
    try {
      const vals = await timed(r.mget<unknown[]>(...pools.map((p) => `tgspark:v1:${p}`)));
      const out: Record<string, SparkPoint[]> = {};
      pools.forEach((p, i) => { const pts = cleanPoints(vals[i]); if (pts.length >= 2) out[p] = pts; });
      return out;
    } catch { return {}; }
  },
  set: async (pool, points) => { const r = sharedRedis(); if (r) await timed(r.set(`tgspark:v1:${pool}`, points, { ex: TTL_MS / 1000 })).catch(() => {}); },
};
/** Last-good pinned candles in the same Redis. Keys are local coin id +
 * timeframe only (the pins plus native GRAM), values public candles + fetch time. Retained
 * 7 days so a cold instance can serve an honest stale chart; freshness
 * still uses each timeframe's own TTL below. Fail-open everywhere. */
const CANDLE_RETENTION_MS = 7 * 24 * 60 * 60_000;
const sharedCandleStore: TonCandleStore = {
  get: async (key) => { const r = sharedRedis(); return r ? timed(r.get(`tgcandle:v1:${key}`)).catch(() => null) : null; },
  set: async (key, value) => { const r = sharedRedis(); if (r) await timed(r.set(`tgcandle:v1:${key}`, value, { ex: CANDLE_RETENTION_MS / 1000 })).catch(() => {}); },
};
/** Redis is not trusted blind: bounded, re-validated, sane fetch time. */
function cleanStoredCandles(v: unknown, limit: number, now: number): { at: number; candles: CoinCandle[] } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { at, candles } = v as { at?: unknown; candles?: unknown };
  if (typeof at !== "number" || !Number.isFinite(at) || at > now + 5 * 60_000 || now - at > CANDLE_RETENTION_MS) return null;
  if (!Array.isArray(candles) || !candles.length || candles.length > 500) return null;
  const clean = cleanCoinCandles(candles).slice(-limit);
  return clean.length ? { at, candles: clean } : null;
}
/**
 * Reserve one upstream call from the shared rate store, or say how long until
 * it frees up. Shared across instances when Redis/KV is configured; the route
 * already consumes that store per request, so this adds no new dependency.
 * Public counters only: no pool or user data is in a key. The 429 cooldown
 * stays per-instance (a shared cooldown flag would need a write on the error
 * path; the shared minute budget already stops the pile-up).
 */
async function reserveUpstream(now: number, ip?: string): Promise<number> {
  const r = await getRateStore().consume(now, [
    { key: "gecko:ton-spark", limit: TON_SPARK_UPSTREAM_PER_MIN, windowMs: 60_000 },
    { key: "gecko:ton-spark:day", limit: TON_SPARK_UPSTREAM_PER_DAY, windowMs: 24 * 60 * 60_000 },
    ...upstreamBudgetOps("geckoterminal", 1),
    ...(ip ? [
      { key: `gecko:ton-spark:ip:${ip}`, limit: TON_SPARK_IP_MISS_PER_MIN, windowMs: 60_000 },
      { key: `gecko:ton-spark:day:ip:${ip}`, limit: TON_SPARK_IP_MISS_PER_DAY, windowMs: 24 * 60 * 60_000 },
    ] : []),
  ]);
  if (!r.ok) noteBudgetDenial("geckoterminal", now);
  return r.ok ? 0 : Math.max(1_000, r.retryAfterSec * 1000);
}

/** Cache-only series (memory, then shared store): never an upstream call, so the feed can carry warm graphs for free. */
export async function cachedTonSparklines(pools: readonly string[], deps: Pick<TonSparkDeps, "now" | "store"> = { store: sharedStore }): Promise<Record<string, SparkPoint[]>> {
  const now = deps.now ?? Date.now; const out: Record<string, SparkPoint[]> = {}; const miss: string[] = [];
  for (const pool of validTonPools(pools)) {
    const hit = cache.get(pool);
    if (hit && hit.points.length >= 2 && now() - hit.at < TTL_MS) out[pool] = hit.points; else miss.push(pool);
  }
  if (miss.length && deps.store) {
    const shared = await deps.store.get(miss).catch(() => ({} as Record<string, SparkPoint[]>));
    for (const [pool, pts] of Object.entries(shared)) if (pts.length >= 2) { out[pool] = pts; cache.set(pool, { at: now(), points: pts }); }
  }
  return out;
}

const defaultDeps: TonSparkDeps = {
  store: sharedStore,
  candleStore: sharedCandleStore,
  get: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(4_000), headers: { accept: "application/json" } });
    return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null, retryAfter: res.headers.get("retry-after") };
  },
};

export async function loadTonSparklinesDetailed(pools: readonly string[], deps: TonSparkDeps = defaultDeps, ip?: string): Promise<TonSparkResult> {
  const now = deps.now ?? Date.now;
  const wanted = validTonPools(pools).slice(0, TON_SPARK_BATCH_SIZE);
  const sparks: Record<string, SparkPoint[]> = {};
  let transient = false;
  let waitMs = 0;
  const todo: string[] = [];
  const waits: Array<Promise<void>> = [];
  const take = (pool: string) => (r: { points: SparkPoint[]; transient: boolean }) => {
    if (r.points.length >= 2) sparks[pool] = r.points;
    else if (r.transient) transient = true;
  };
  for (const pool of wanted) {
    const hit = cache.get(pool);
    if (hit && now() - hit.at < (hit.points.length >= 2 ? TTL_MS : MISS_TTL_MS)) {
      if (hit.points.length >= 2) sparks[pool] = hit.points;
      continue;
    }
    const pending = inflight.get(pool);
    if (pending) waits.push(pending.then(take(pool)));
    else todo.push(pool);
  }
  if (todo.length && deps.store) {
    const shared = await deps.store.get(todo).catch(() => ({} as Record<string, SparkPoint[]>));
    for (let i = todo.length - 1; i >= 0; i--) { const pts = shared[todo[i]!]; if (pts && pts.length >= 2) { sparks[todo[i]!] = pts; cache.set(todo[i]!, { at: now(), points: pts }); todo.splice(i, 1); } }
  }
  if (todo.length && now() < cooldownUntil) {
    transient = true;
    for (const pool of todo) { const stale = cache.get(pool)?.points; if (stale && stale.length >= 2) sparks[pool] = stale; }
  } else if (todo.length) {
    const jobs = mapLimited(todo, 6, async (pool) => {
      const stale = cache.get(pool)?.points ?? [];
      if (now() < cooldownUntil) return { points: stale, transient: stale.length < 2 }; // 429 hard stop
      const budgetWait = await reserveUpstream(now(), ip);
      if (budgetWait > 0) { waitMs = Math.max(waitMs, budgetWait); return { points: stale, transient: stale.length < 2 }; }
      try {
        const res = await deps.get(`${GECKO_TON}/pools/${encodeURIComponent(pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=base`);
        if (res.status === 429) {
          const secs = Number(res.retryAfter);
          cooldownUntil = now() + (Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 5 * 60_000) : DEFAULT_COOLDOWN_MS);
          return { points: stale, transient: stale.length < 2 };
        }
        if (res.status < 200 || res.status >= 300) return { points: stale, transient: stale.length < 2 };
        const points = parseGeckoOhlcv(res.body);
        // Only a real answer is cached: series for 15m, a genuine empty pool as a short miss.
        cache.set(pool, { at: now(), points: points.length >= 2 ? points : [] });
        if (points.length >= 2 && deps.store) await deps.store.set(pool, points).catch(() => {});
        return { points, transient: false };
      } catch {
        return { points: stale, transient: stale.length < 2 }; // timeout/network: retryable, never a cached miss
      }
    });
    todo.forEach((pool, i) => {
      const one = jobs.then((lists) => lists[i] ?? { points: [], transient: true }).catch(() => ({ points: [] as SparkPoint[], transient: true }));
      inflight.set(pool, one);
      void one.finally(() => inflight.delete(pool));
      waits.push(one.then(take(pool)));
    });
  }
  await Promise.all(waits);
  const cooldownMs = Math.max(0, cooldownUntil - now());
  return { sparks, retryMs: transient ? Math.max(cooldownMs, waitMs, 5_000) : 0 };
}

export async function loadTonSparklines(pools: readonly string[], deps: TonSparkDeps = defaultDeps): Promise<Record<string, SparkPoint[]>> {
  return (await loadTonSparklinesDetailed(pools, deps)).sparks;
}

/**
 * Coin-screen candles: ONE pinned pool by local id only (a client pool
 * address is never accepted here), one proven timeframe, through the same
 * shared upstream budget, per-IP miss budget and 429 hard-stop cooldown as
 * the row sparklines above. Jettons read their pinned pool's base-token
 * USD OHLCV. Native GRAM is the one extra local id, "gram": the market
 * parser proves the pinned USDT pool is USDT base / zero-address native
 * quote (ton-market.ts), and GeckoTerminal documents token=quote as the
 * quote token's OHLCV, so GRAM reads that same fixed pool's quote-token
 * USD candles under its own cache key — never USDT's roughly-$1 base
 * series, never a client pool, never a line built from a % change. Only
 * the pins plus GRAM, four timeframes each, can ever be cached, so a
 * script cannot turn this into a general GeckoTerminal proxy. Default
 * 15m loads on the explicit coin tap; other timeframes only on their
 * explicit tap. Sparse stays sparse.
 */
const candleCache = new Map<string, { at: number; candles: CoinCandle[] }>();
const candleMiss = new Map<string, number>();
const CANDLE_MISS_TTL_MS = 2 * 60_000;
const candleInflight = new Map<string, Promise<TonCandleResult>>();

export function clearTonCandleCache(): void { candleCache.clear(); candleInflight.clear(); candleMiss.clear(); }

export async function loadPinnedCoinCandles(
  coinId: unknown,
  timeframe: unknown,
  deps: TonSparkDeps = defaultDeps,
  ip?: string,
): Promise<TonCandleResult | null> {
  const gram = coinId === "gram";
  const entry = gram ? tradableJetton("usdt") : marketJetton(coinId);
  if (!entry || !isCoinTimeframe(timeframe)) return null; // junk never reaches a URL or a Redis key
  const now = deps.now ?? Date.now;
  const q = COIN_TIMEFRAME_QUERY[timeframe];
  const key = `${gram ? "gram" : entry.id}:${timeframe}`; // GRAM never shares USDT's base-token cache
  const hit = candleCache.get(key);
  if (hit?.candles.length && now() - hit.at < q.ttlMs) return { candles: hit.candles, retryMs: 0 };
  const pending = candleInflight.get(key);
  if (pending) return pending;
  const job = (async (): Promise<TonCandleResult> => {
    // Shared last-good first: a fresh copy from another instance is a hit,
    // an old one is only the fallback if upstream/budget fails below.
    const shared = deps.candleStore ? cleanStoredCandles(await deps.candleStore.get(key).catch(() => null), q.limit, now()) : null;
    if (shared && now() - shared.at < q.ttlMs) { candleCache.set(key, shared); return { candles: shared.candles, retryMs: 0 }; }
    const last = [hit, shared].filter((x): x is { at: number; candles: CoinCandle[] } => !!x?.candles.length).sort((a, b) => b.at - a.at)[0] ?? null;
    const fallback = (retryMs: number): TonCandleResult =>
      last ? { candles: last.candles, retryMs: 0, stale: true, asOf: last.at } : { candles: [], retryMs };
    const missAt = candleMiss.get(key);
    if (missAt !== undefined && now() - missAt < CANDLE_MISS_TTL_MS) return fallback(0);
    if (now() < cooldownUntil) return fallback(Math.max(1_000, cooldownUntil - now()));
    const budgetWait = await reserveUpstream(now(), ip);
    if (budgetWait > 0) return fallback(budgetWait);
    try {
      const res = await deps.get(
        `${GECKO_TON}/pools/${encodeURIComponent(entry.pool)}/ohlcv/${q.timeframe}?aggregate=${q.aggregate}&limit=${q.limit}&currency=usd&token=${gram ? "quote" : "base"}`,
      );
      if (res.status === 429) {
        const secs = Number(res.retryAfter);
        cooldownUntil = now() + (Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 5 * 60_000) : DEFAULT_COOLDOWN_MS);
        return fallback(Math.max(1_000, cooldownUntil - now()));
      }
      if (res.status < 200 || res.status >= 300) return fallback(5_000);
      const candles = parseCoinCandles(res.body, q.limit);
      if (!candles.length) { candleMiss.set(key, now()); return fallback(0); }
      candleMiss.delete(key);
      const fresh = { at: now(), candles };
      candleCache.set(key, fresh);
      if (deps.candleStore) await deps.candleStore.set(key, fresh).catch(() => {});
      return { candles, retryMs: 0 };
    } catch {
      return fallback(5_000);
    }
  })().finally(() => candleInflight.delete(key));
  candleInflight.set(key, job);
  return job;
}
