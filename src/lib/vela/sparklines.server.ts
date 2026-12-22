// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Redis } from "@upstash/redis";
import { getRateStore, redisCredentials } from "@/lib/rate-store";
import {
  SPARK_CANDLES,
  SPARK_MIN_COVERAGE_MS,
  SPARK_MIN_HOURLY_POINTS,
  backoffDelay,
  chunk,
  isRetryableStatus,
  mapLimited,
  normalizeSpark24h,
  parseGeckoOhlcv,
  parseGeckoTokenPools,
  parseGeckoTopPools,
  spark429CooldownMs,
  type GeckoPoolRef,
  type SparkPoint,
} from "@/lib/vela/sparklines";
import { noteBudgetDenial, upstreamBudgetOps } from "@/lib/upstream-budget.server";
import { NATIVE_PRICE_SOURCES } from "@/lib/vela/native-prices";

/**
 * Batched real 24h series for Solana mints (see sparklines.ts).
 *
 * Phone check 2026-12-14: SOL/USDC drew gapped lines while USDT/JUP/JitoSOL/
 * BONK were dashed blanks. A bounded live check proved the USDT pool had 96
 * candles in 24h (25 hourly buckets) and JUP 19 hourly buckets spanning
 * 23.5h — both clear the real-data floor — then GeckoTerminal answered 429
 * on the sixth call. The data existed; delivery dropped it, exactly as TON
 * Market graphs did on 2026-12-11. This path now mirrors that proven fix:
 * series live 60 minutes in memory and the existing shared Redis/KV when
 * configured (15-minute candles do not need a 5-minute cache; a graph can be
 * up to an hour old, the price beside it is not), upstream calls spend the
 * SAME shared chart budget as TON so the two surfaces cannot burst the free
 * tier together, only a real empty/sparse 200 is remembered as a miss, and a
 * 429, budget denial, timeout or 5xx is reported as retryMs so the client
 * asks again instead of leaving a blank. A 429 is never retried upstream: it
 * puts this instance's chart calls in cooldown. 2026-12-20: SOL/BTC/USDC/
 * JitoSOL/BONK were flat while ETH/USDT/JUP drew — only top_pools[0] was
 * tried, and a sparse top pool blanked the row even when the next proven
 * pool had a full day; fetchFresh now cascades up to three proven pools,
 * transient failures stop the cascade as retryMs, and only all-pools-sparse
 * is a remembered miss. Same day, SOL/USDC stayed dashed: their top_pools
 * list has exactly one spoof-liquidity pool, so an all-sparse cascade now
 * falls back to side-proven, volume/reserve-screened pool discovery.
 * No synthetic, interpolated,
 * inverted or other-side series is ever built; a mint without enough real
 * closes for its own proven side of its pool stays blank.
 */

const GECKO = "https://api.geckoterminal.com/api/v2/networks/solana";
export const SOLANA_GECKO_BASE = GECKO;
export const SOL_SPARK_TTL_MS = 60 * 60_000;
const MISS_TTL_MS = 10 * 60_000;
/** Proven pool refs outlive one series TTL so a promoted winner (below) is still first next refresh. */
const POOL_TTL_MS = 2 * 60 * 60_000;
/**
 * Stale-while-revalidate bound (Joe, 2026-12-22, graphs still flat after
 * #447): the last real series stays in the shared store this long and is
 * served — real closes only, re-clearing the floor — when a refresh is
 * transient (budget denial/429/5xx/deadline), instead of a flat row.
 * A settled miss (upstream answered: no proven pool / all sparse) never
 * resurrects it, and nothing older than this bound is ever served.
 */
export const SPARK_STALE_MAX_MS = 6 * 60 * 60_000;
/** A stored series whose newest close is this young is fresh; older is stale fallback only. */
const SPARK_FRESH_NEWEST_MS = SOL_SPARK_TTL_MS + 15 * 60_000;
const GECKO_CONCURRENCY = 3;
const MAX_ATTEMPTS = 3;
/** Whole-request budget so the route answers well inside a serverless timeout. */
const BUDGET_MS = 9_000;

export type SolSparkStore = {
  get: (mints: string[]) => Promise<Record<string, SparkPoint[]>>;
  set: (mint: string, points: SparkPoint[]) => Promise<void>;
  /** Proven pool refs (promoted winner first), persisted so a cold instance skips the lookup/discovery cascade. */
  getPools?: (mints: string[]) => Promise<Record<string, GeckoPoolRef[]>>;
  setPools?: (mint: string, refs: GeckoPoolRef[]) => Promise<void>;
};
export type SolSparkDeps = {
  get: (url: string) => Promise<{ status: number; body: unknown; retryAfter?: string | null }>;
  now?: () => number;
  store?: SolSparkStore | null;
  /** Reserve one upstream call; 0 = allowed, else ms until worth asking again. Omitted = the real shared budget below, never free. */
  reserve?: (now: number, ip?: string) => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
};
/** retryMs > 0 means some wanted mints failed transiently and are worth asking again then. */
export type SolSparkResult = { sparks: Record<string, SparkPoint[]>; retryMs: number };

type Entry = { at: number; points: SparkPoint[] };
const seriesCache = new Map<string, Entry>();
const poolCache = new Map<string, { at: number; value: GeckoPoolRef[] }>();
let geckoCooldownUntil = 0;
const inflight = new Map<string, Promise<MintResult>>();

export function clearSolSparkCache(): void {
  seriesCache.clear();
  poolCache.clear();
  inflight.clear();
  geckoCooldownUntil = 0;
  // Same counter resets as clearTonSparkCache: the keys below are shared.
  getRateStore().reset("gecko:ton-spark");
  getRateStore().reset("upstream:geckoterminal"); getRateStore().reset("upstream:hour:geckoterminal"); getRateStore().reset("upstream:day:geckoterminal");
}

/** Redis is not trusted blind: a stored series must still clear the real-data floor on its own points. */
function cleanStored(v: unknown): SparkPoint[] {
  if (!Array.isArray(v)) return [];
  const points = v
    .filter((x): x is SparkPoint => !!x && typeof x === "object" && Number.isFinite((x as SparkPoint).t) && Number.isFinite((x as SparkPoint).p) && (x as SparkPoint).p > 0)
    .map((x) => ({ t: x.t, p: x.p }))
    .sort((a, b) => a.t - b.t)
    .slice(0, 30);
  if (points.length < SPARK_MIN_HOURLY_POINTS) return [];
  if (points[points.length - 1]!.t - points[0]!.t < SPARK_MIN_COVERAGE_MS) return [];
  return points;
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
/** Fail-open public series store: mint -> real closes, nothing about a user. */
const sharedStore: SolSparkStore = {
  get: async (mints) => {
    const r = sharedRedis();
    if (!r || !mints.length) return {};
    try {
      const vals = await timed(r.mget<unknown[]>(...mints.map((m) => `solspark:v1:${m}`)));
      const out: Record<string, SparkPoint[]> = {};
      mints.forEach((m, i) => {
        const pts = cleanStored(vals[i]);
        if (pts.length) out[m] = pts;
      });
      return out;
    } catch {
      return {};
    }
  },
  set: async (mint, points) => {
    const r = sharedRedis();
    // Kept to the stale bound, not the fresh TTL: freshness is judged by the
    // newest close on read, and an older real series is the transient fallback.
    if (r) await timed(r.set(`solspark:v1:${mint}`, points, { ex: SPARK_STALE_MAX_MS / 1000 })).catch(() => {});
  },
  getPools: async (mints) => {
    const r = sharedRedis();
    if (!r || !mints.length) return {};
    try {
      const vals = await timed(r.mget<unknown[]>(...mints.map((m) => `solspark:pools:v1:${m}`)));
      const out: Record<string, GeckoPoolRef[]> = {};
      mints.forEach((m, i) => {
        const refs = cleanStoredPools(vals[i]);
        if (refs.length) out[m] = refs;
      });
      return out;
    } catch {
      return {};
    }
  },
  setPools: async (mint, refs) => {
    const r = sharedRedis();
    if (r) await timed(r.set(`solspark:pools:v1:${mint}`, refs, { ex: POOL_TTL_MS / 1000 })).catch(() => {});
  },
};

/**
 * Stored proven pools are re-validated on read, never trusted blind: exact
 * pool-address shape (Solana base58 or EVM 0x), a real side, deduped, capped
 * like the cascade. Anything else is dropped and the normal lookup runs.
 * The side was proven when the ref was written (top_pools/discovery); a
 * stored pool that has gone sparse falls through cascade/discovery as usual.
 */
const POOL_ADDRESS = /^(?:[1-9A-HJ-NP-Za-km-z]{32,44}|0x[0-9a-fA-F]{40})$/;
function cleanStoredPools(v: unknown): GeckoPoolRef[] {
  if (!Array.isArray(v)) return [];
  const out: GeckoPoolRef[] = [];
  const seen = new Set<string>();
  for (const x of v.slice(0, 10)) {
    if (!x || typeof x !== "object") continue;
    const { pool, side } = x as GeckoPoolRef;
    if (typeof pool !== "string" || !POOL_ADDRESS.test(pool) || seen.has(pool)) continue;
    if (side !== "base" && side !== "quote") continue;
    seen.add(pool);
    out.push({ pool, side });
    if (out.length >= 3) break;
  }
  return out;
}

/** Newest close age split: fresh series serve directly; older real series are transient fallback only, inside the stale bound and re-clearing the floor. */
function storedSeries(points: SparkPoint[] | undefined, now: number): { fresh: SparkPoint[]; stale: SparkPoint[] } {
  if (!points || points.length < 2) return { fresh: [], stale: [] };
  // A full stored series re-clears the floor (future-dated/out-of-window
  // closes drop) before any age judgement, on both legs.
  const clean = points.length >= SPARK_MIN_HOURLY_POINTS ? normalizeSpark24h(points, now) : points;
  if (clean.length < 2) return { fresh: [], stale: [] };
  const newest = Math.max(...clean.map((p) => p.t));
  if (newest >= now - SPARK_FRESH_NEWEST_MS) return { fresh: clean, stale: [] };
  if (newest < now - SPARK_STALE_MAX_MS) return { fresh: [], stale: [] };
  return { fresh: [], stale: clean };
}

/** The stale bound covers memory too: a series whose newest close is older than the bound is never served, wherever it was kept. */
function boundedStale(points: SparkPoint[], now: number): SparkPoint[] {
  if (points.length < 2) return [];
  return Math.max(...points.map((p) => p.t)) >= now - SPARK_STALE_MAX_MS ? points : [];
}

/**
 * One upstream chart call from the shared rate store. The minute/day keys are
 * the TON sparkline keys on purpose (legacy name, one GeckoTerminal free
 * tier): Solana and Telegram charts pace together under 30/minute instead of
 * each bursting to a 429. The per-IP miss keys and limits are TON's exact
 * ones too (TON_SPARK_IP_MISS_PER_MIN / _PER_DAY in ton-sparklines.server.ts,
 * restated here so this route does not import the Telegram market module):
 * one allowance across both surfaces, not a second one for switching, so a
 * junk-mint script cannot take the shared minute or day. Only an upstream
 * call reserves — memory/shared-store hits, remembered misses and joining
 * an in-flight fetch never reach here and stay free. A cold 25-mint open
 * already exceeded the shared 24/minute, so 18 misses lands most visible
 * graphs and retryMs paces the rest, exactly as on TON.
 */
async function reserveUpstream(now: number, ip?: string): Promise<number> {
  const r = await getRateStore().consume(now, [
    { key: "gecko:ton-spark", limit: 24, windowMs: 60_000 },
    { key: "gecko:ton-spark:day", limit: 12_000, windowMs: 24 * 60 * 60_000 },
    ...upstreamBudgetOps("geckoterminal", 1),
    ...(ip ? [
      { key: `gecko:ton-spark:ip:${ip}`, limit: 18, windowMs: 60_000 },
      { key: `gecko:ton-spark:day:ip:${ip}`, limit: 600, windowMs: 24 * 60 * 60_000 },
    ] : []),
  ]);
  if (!r.ok) noteBudgetDenial("geckoterminal", now);
  return r.ok ? 0 : Math.max(1_000, r.retryAfterSec * 1000);
}

const defaultDeps: SolSparkDeps = {
  store: sharedStore,
  reserve: reserveUpstream,
  get: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(6_000), headers: { accept: "application/json" } });
    return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null, retryAfter: res.headers.get("retry-after") };
  },
};

type GetResult = { ok: true; body: unknown } | { ok: false; transient: boolean; waitMs: number };
type MintResult = { points: SparkPoint[]; transient: boolean; waitMs: number };

/** GET with retry + backoff on 5xx/network only, never past `deadline`. 429 = hard stop + cooldown. */
async function getJson(url: string, deadline: number, deps: SolSparkDeps, ip?: string): Promise<GetResult> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (deadline - now() <= 300) return { ok: false, transient: true, waitMs: 5_000 };
    if (now() < geckoCooldownUntil) return { ok: false, transient: true, waitMs: geckoCooldownUntil - now() };
    const wait = await (deps.reserve ?? reserveUpstream)(now(), ip);
    if (wait > 0) return { ok: false, transient: true, waitMs: wait };
    let retryAfter: string | null = null;
    try {
      const res = await deps.get(url);
      if (res.status >= 200 && res.status < 300) return { ok: true, body: res.body };
      if (res.status === 429) {
        geckoCooldownUntil = now() + spark429CooldownMs(res.retryAfter ?? null);
        return { ok: false, transient: true, waitMs: geckoCooldownUntil - now() };
      }
      if (!isRetryableStatus(res.status)) return { ok: false, transient: false, waitMs: 0 };
      retryAfter = res.retryAfter ?? null;
    } catch {
      // network error or timeout: retryable
    }
    const pause = backoffDelay(attempt, retryAfter);
    if (attempt + 1 >= MAX_ATTEMPTS || now() + pause >= deadline) return { ok: false, transient: true, waitMs: 5_000 };
    await sleep(pause);
  }
  return { ok: false, transient: true, waitMs: 5_000 };
}

export type SolanaGeckoDeps = Partial<Pick<SolSparkDeps, "get" | "now" | "reserve" | "sleep">>;
export type SolanaGeckoResult = GetResult;

/**
 * The coin-sheet chart's door to GeckoTerminal (2026-12-16): the same
 * getJson as the row sparklines, so confirmation and candle calls spend
 * the one shared chart budget (24/minute, 12,000/day, general ops,
 * per-IP misses), reserve per attempt, retry 5xx/network only, and a 429
 * hard-stops into this instance's one cooldown — never a twin allowance
 * or a second cooldown a surface switch could walk around.
 */
export function getSolanaGeckoJson(url: string, deadline: number, deps: SolanaGeckoDeps = {}, ip?: string): Promise<GetResult> {
  return getJson(url, deadline, { ...defaultDeps, ...deps, store: null }, ip);
}

async function fetchFresh(
  mints: string[],
  deps: SolSparkDeps,
  ip?: string,
  staleFallback: Record<string, SparkPoint[]> = {},
): Promise<Map<string, MintResult>> {
  const now = deps.now ?? Date.now;
  const deadline = now() + BUDGET_MS;
  const out = new Map<string, MintResult>();
  const stale = (mint: string) => {
    const mem = boundedStale(seriesCache.get(mint)?.points ?? [], now());
    return mem.length >= 2 ? mem : boundedStale(staleFallback[mint] ?? [], now());
  };
  const settle = (mint: string, r: MintResult) => {
    const before = stale(mint);
    if (r.points.length >= 2) {
      seriesCache.set(mint, { at: now(), points: r.points });
      out.set(mint, r);
    } else if (r.transient && before.length >= 2) {
      // Bounded stale-while-revalidate: serve the last real series, keep
      // retryMs so a fresh one is still chased, and do not stamp the stale
      // series fresh in memory — the next ask retries upstream.
      seriesCache.set(mint, { at: Math.max(...before.map((x) => x.t)), points: before });
      out.set(mint, { points: before, transient: true, waitMs: r.waitMs });
    } else {
      // Settled miss stays a miss: upstream answered (no proven pool / all
      // sparse), so no stale series is resurrected over it — including after
      // the miss window, so the stored stale copy is cleared too.
      if (!r.transient) {
        seriesCache.set(mint, { at: now(), points: [] });
        if (deps.store && staleFallback[mint]?.length) void deps.store.set(mint, []).catch(() => {});
      }
      out.set(mint, { ...r, points: [] });
    }
  };

  // Proven pools + sides, batched; a transient lookup failure is retryable for
  // the whole group, never a remembered "no pool".
  const pools: Record<string, GeckoPoolRef[]> = {};
  let missing: string[] = [];
  for (const mint of mints) {
    const hit = poolCache.get(mint);
    if (hit && now() - hit.at < POOL_TTL_MS) pools[mint] = hit.value;
    else missing.push(mint);
  }
  if (missing.length && deps.store?.getPools) {
    // Cold instance: proven pools from the shared store skip tokens/multi
    // and the discovery cascade entirely (one OHLCV call per mint) — the
    // cascade per cold instance is what burned the shared 24/minute budget
    // and left SOL/USDC flat (Joe, 2026-12-22).
    const stored = await deps.store.getPools(missing).catch(() => ({} as Record<string, GeckoPoolRef[]>));
    missing = missing.filter((mint) => {
      const refs = cleanStoredPools(stored[mint]);
      if (!refs.length) return true;
      poolCache.set(mint, { at: now(), value: refs });
      pools[mint] = refs;
      return false;
    });
  }
  for (const group of chunk(missing, 30)) {
    const res = await getJson(`${GECKO}/tokens/multi/${group.map(encodeURIComponent).join(",")}?include=top_pools`, deadline, deps, ip);
    if (!res.ok) {
      for (const mint of group) settle(mint, { points: [], transient: res.transient, waitMs: res.waitMs });
      continue;
    }
    const found = parseGeckoTopPools(res.body);
    for (const mint of group) {
      const refs = found[mint];
      if (refs?.length) {
        poolCache.set(mint, { at: now(), value: refs });
        pools[mint] = refs;
        if (deps.store?.setPools) await deps.store.setPools(mint, refs).catch(() => {});
      } else settle(mint, { points: [], transient: false, waitMs: 0 }); // answered: no proven pool/side
    }
  }

  const withPool = mints.filter((mint) => pools[mint]?.length && !out.has(mint));
  await mapLimited(withPool, GECKO_CONCURRENCY, async (mint) => {
    // Cascade the proven pools in order: a sparse top pool (real 200, too few
    // closes for the floor) falls through to the next pool instead of blanking
    // the row for the miss window. Every attempt reserves from the same shared
    // budget inside getJson. A transient failure (429/budget/5xx/deadline)
    // stops the cascade and stays retryMs — burning the next pool into a rate
    // limit or a spent budget helps no one. Only when every proven pool
    // answered sparse (or a hard non-transient refusal) is it a remembered miss.
    const tried = new Set<string>();
    const tryRefs = async (refs: GeckoPoolRef[]): Promise<MintResult | null> => {
      for (const ref of refs) {
        if (tried.has(ref.pool)) continue;
        tried.add(ref.pool);
        // The mint's OWN side of THIS pool — `base` hardcoded here drew the other coin for quote mints.
        const res = await getJson(
          `${GECKO}/pools/${encodeURIComponent(ref.pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=${ref.side}`,
          deadline,
          deps,
          ip,
        );
        if (!res.ok) {
          if (res.transient) return { points: [], transient: true, waitMs: res.waitMs };
          continue; // this pool hard-refused (e.g. gone): the next proven pool may still answer
        }
        const points = normalizeSpark24h(parseGeckoOhlcv(res.body), now());
        if (points.length < 2) continue; // sparse real data: try the next proven pool
        // Promote the pool that actually drew, so the next refresh does not
        // re-burn budget on the known-sparse pools ahead of it.
        const promoted = [ref, ...pools[mint]!.filter((r) => r.pool !== ref.pool)];
        poolCache.set(mint, { at: now(), value: promoted });
        if (deps.store?.setPools) await deps.store.setPools(mint, promoted).catch(() => {});
        if (deps.store) await deps.store.set(mint, points).catch(() => {});
        return { points, transient: false, waitMs: 0 };
      }
      return null;
    };
    const cascaded = await tryRefs(pools[mint]!);
    if (cascaded) return settle(mint, cascaded);
    // Discovery fallback (2026-12-20 phone, SOL/USDC still dashed after the
    // cascade): top_pools can return a single spoof-liquidity pool, leaving
    // the cascade nothing to fall through to. Only on an all-sparse cascade,
    // walk the token's pool list (two pages — the real SOL/USDC pool sat on
    // page 2 for USDC) for side-proven candidates that clear the
    // volume/reserve spoof floor, at most three more OHLCV attempts, every
    // call on the same shared budget. Transient discovery stays retryMs;
    // no candidate anywhere is the remembered miss.
    let discoveryAttempts = 0;
    for (let page = 1; page <= 2 && discoveryAttempts < 3; page += 1) {
      const res = await getJson(
        `${GECKO}/tokens/${encodeURIComponent(mint)}/pools?page=${page}&include=base_token,quote_token`,
        deadline,
        deps,
        ip,
      );
      if (!res.ok) {
        if (res.transient) return settle(mint, { points: [], transient: true, waitMs: res.waitMs });
        continue;
      }
      const candidates = parseGeckoTokenPools(res.body, mint).filter((r) => !tried.has(r.pool)).slice(0, 3 - discoveryAttempts);
      if (!candidates.length) continue;
      discoveryAttempts += candidates.length;
      const found = await tryRefs(candidates);
      if (found) return settle(mint, found);
    }
    settle(mint, { points: [], transient: false, waitMs: 0 });
  });
  for (const mint of mints) if (!out.has(mint)) settle(mint, { points: [], transient: true, waitMs: 5_000 });
  return out;
}

/** 24h series per mint that has one, plus when transient blanks are worth re-asking. `ip` is the route's normalized client IP, charged only for upstream misses (see reserveUpstream); omitted only by internal/test callers, as on TON. */
export async function loadSparklinesDetailed(mints: string[], deps: SolSparkDeps = defaultDeps, ip?: string): Promise<SolSparkResult> {
  const now = deps.now ?? Date.now;
  const sparks: Record<string, SparkPoint[]> = {};
  let retryMs = 0;
  const waits: Array<Promise<void>> = [];
  const take = (mint: string) => (r: MintResult) => {
    if (r.points.length >= 2) sparks[mint] = r.points;
    if (r.transient) retryMs = Math.max(retryMs, r.waitMs, 5_000);
  };
  let todo: string[] = [];
  for (const mint of mints) {
    const hit = seriesCache.get(mint);
    if (hit && now() - hit.at < (hit.points.length >= 2 ? SOL_SPARK_TTL_MS : MISS_TTL_MS)) {
      if (hit.points.length >= 2) sparks[mint] = hit.points;
      continue;
    }
    const pending = inflight.get(mint);
    if (pending) waits.push(pending.then(take(mint)));
    else todo.push(mint);
  }
  const staleFallback: Record<string, SparkPoint[]> = {};
  if (todo.length && deps.store) {
    const shared = await deps.store.get(todo).catch(() => ({} as Record<string, SparkPoint[]>));
    todo = todo.filter((mint) => {
      const { fresh, stale } = storedSeries(shared[mint], now());
      if (fresh.length >= 2) {
        sparks[mint] = fresh;
        seriesCache.set(mint, { at: now(), points: fresh });
        return false;
      }
      if (stale.length >= 2) staleFallback[mint] = stale;
      return true;
    });
  }
  if (todo.length) {
    const batch = fetchFresh(todo, deps, ip, staleFallback);
    for (const mint of todo) {
      const one = batch.then((found) => found.get(mint) ?? { points: [], transient: true, waitMs: 5_000 }).catch(() => ({ points: [], transient: true, waitMs: 5_000 }));
      inflight.set(mint, one);
      void one.finally(() => inflight.delete(mint));
      waits.push(one.then(take(mint)));
    }
  }
  await Promise.all(waits);
  return { sparks, retryMs };
}

export async function loadSparklines(mints: string[]): Promise<Record<string, SparkPoint[]>> {
  return (await loadSparklinesDetailed(mints)).sparks;
}

export const NATIVE_BNB_SPARK_ID = "native-bnb";

/**
 * Pinned wrapped contracts whose proven pools draw the ETH/BNB/BTC Home
 * graphs (Joe, 2026-12-22): WETH (wrapped native, price == ETH) and WBTC
 * (custodied BTC wrapper, price tracks BTC) on Ethereum, WBNB on BNB Chain
 * (the exact contract native-prices.ts pins). Identity is the contract,
 * never a symbol; the row prices themselves are unchanged.
 */
export const NATIVE_EVM_SPARK_SOURCES = {
  "native-eth": { network: "eth", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
  "native-bnb": { network: "bsc", address: NATIVE_PRICE_SOURCES.bnb.address },
  "native-btc": { network: "eth", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" },
} as const;
export type NativeEvmSparkId = keyof typeof NATIVE_EVM_SPARK_SOURCES;

/**
 * A big coin's real 24h Home graph: its pinned wrapped contract's top pools,
 * proven side only, cascaded like Solana rows, through the SAME getJson —
 * one shared chart budget, per-IP miss allowance and 429 cooldown across
 * every surface. Series/miss caching shares the Solana maps under the native
 * id (60m real, 10m remembered miss, stale real kept on transient failure).
 * Sparse, malformed or unproven-side data is a blank, never a fake line.
 * Series also ride the shared Redis store under the native id, exactly like
 * Solana mints: without it every cold instance re-spent two shared-budget
 * calls per coin and lost to cache-warm Solana rows, leaving zero-balance
 * big-four rows flat while prices loaded (Joe, 2026-12-22). A stored series
 * must re-clear the real-data floor (normalizeSpark24h) before it draws.
 */
export async function loadNativeEvmSparkline(
  id: NativeEvmSparkId,
  deps: SolSparkDeps = defaultDeps,
  ip?: string,
): Promise<{ points: SparkPoint[]; retryMs: number }> {
  const source = NATIVE_EVM_SPARK_SOURCES[id];
  const gecko = `https://api.geckoterminal.com/api/v2/networks/${source.network}`;
  const now = deps.now ?? Date.now;
  const hit = seriesCache.get(id);
  if (hit && now() - hit.at < (hit.points.length >= 2 ? SOL_SPARK_TTL_MS : MISS_TTL_MS)) {
    return { points: hit.points, retryMs: 0 };
  }
  const pending = inflight.get(id);
  if (pending) {
    const r = await pending;
    return { points: r.points, retryMs: r.transient ? Math.max(r.waitMs, 5_000) : 0 };
  }
  const job = (async (): Promise<MintResult> => {
    let staleFallback: SparkPoint[] = [];
    if (deps.store) {
      const shared = await deps.store.get([id]).catch(() => ({} as Record<string, SparkPoint[]>));
      const { fresh, stale } = storedSeries(normalizeSpark24h(shared[id] ?? [], now()), now());
      if (fresh.length >= 2) {
        seriesCache.set(id, { at: now(), points: fresh });
        return { points: fresh, transient: false, waitMs: 0 };
      }
      staleFallback = stale;
    }
    const deadline = now() + BUDGET_MS;
    const mem = boundedStale(seriesCache.get(id)?.points ?? [], now());
    const stale = mem.length >= 2 ? mem : boundedStale(staleFallback, now());
    const settle = (r: MintResult): MintResult => {
      if (r.points.length >= 2) {
        seriesCache.set(id, { at: now(), points: r.points });
        return r;
      }
      if (r.transient && stale.length >= 2) {
        seriesCache.set(id, { at: Math.max(...stale.map((x) => x.t)), points: stale });
        return { points: stale, transient: true, waitMs: r.waitMs };
      }
      if (!r.transient) {
        seriesCache.set(id, { at: now(), points: [] });
        if (deps.store && staleFallback.length) void deps.store.set(id, []).catch(() => {});
      }
      return { ...r, points: [] };
    };
    let refs = poolCache.get(id)?.value;
    let refsFromStore = false;
    if ((!refs || now() - (poolCache.get(id)?.at ?? 0) >= POOL_TTL_MS) && deps.store?.getPools) {
      const stored = await deps.store.getPools([id]).catch(() => ({} as Record<string, GeckoPoolRef[]>));
      const clean = cleanStoredPools(stored[id]);
      if (clean.length) {
        refs = clean;
        refsFromStore = true;
        poolCache.set(id, { at: now(), value: refs });
      }
    }
    const lookup = async (): Promise<GeckoPoolRef[] | MintResult> => {
      const address = source.address;
      const res = await getJson(`${gecko}/tokens/multi/${encodeURIComponent(address)}?include=top_pools`, deadline, deps, ip);
      if (!res.ok) return { points: [], transient: res.transient, waitMs: res.waitMs };
      const found = parseGeckoTopPools(res.body);
      // EVM addresses come back in either case; identity is the pinned contract, case-insensitively.
      const key = Object.keys(found).find((k) => k.toLowerCase() === address.toLowerCase());
      const foundRefs = key ? found[key] : undefined;
      if (!foundRefs?.length) return { points: [], transient: false, waitMs: 0 };
      poolCache.set(id, { at: now(), value: foundRefs });
      if (deps.store?.setPools) await deps.store.setPools(id, foundRefs).catch(() => {});
      return foundRefs;
    };
    if (!refs || now() - (poolCache.get(id)?.at ?? 0) >= POOL_TTL_MS) {
      const looked = await lookup();
      if (!Array.isArray(looked)) return settle(looked);
      refs = looked;
    }
    const cascade = async (poolRefs: GeckoPoolRef[]): Promise<MintResult | null> => {
    for (const ref of poolRefs) {
      const res = await getJson(
        `${gecko}/pools/${encodeURIComponent(ref.pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=${ref.side}`,
        deadline,
        deps,
        ip,
      );
      if (!res.ok) {
        if (res.transient) return { points: [], transient: true, waitMs: res.waitMs };
        continue;
      }
      const points = normalizeSpark24h(parseGeckoOhlcv(res.body), now());
      if (points.length < 2) continue;
      const promoted = [ref, ...poolRefs.filter((r) => r.pool !== ref.pool)];
      poolCache.set(id, { at: now(), value: promoted });
      if (deps.store?.setPools) await deps.store.setPools(id, promoted).catch(() => {});
      if (deps.store) await deps.store.set(id, points).catch(() => {});
      return { points, transient: false, waitMs: 0 };
    }
    return null;
    };
    let result = await cascade(refs);
    if (!result && refsFromStore) {
      // Stored native pools gone sparse must self-heal: one fresh lookup and
      // cascade, instead of a settled miss locked in for the pool TTL across
      // every instance (Solana heals via discovery; native had no fallback).
      const looked = await lookup();
      if (!Array.isArray(looked)) return settle(looked);
      result = await cascade(looked);
    }
    return settle(result ?? { points: [], transient: false, waitMs: 0 });
  })();
  inflight.set(id, job);
  try {
    const r = await job;
    return { points: r.points, retryMs: r.transient ? Math.max(r.waitMs, 5_000) : 0 };
  } finally {
    inflight.delete(id);
  }
}

/** BNB's graph, kept as the named entry the #437 tests pin. */
export async function loadNativeBnbSparkline(
  deps: SolSparkDeps = defaultDeps,
  ip?: string,
): Promise<{ points: SparkPoint[]; retryMs: number }> {
  return loadNativeEvmSparkline(NATIVE_BNB_SPARK_ID, deps, ip);
}
