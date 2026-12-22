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
const GECKO_CONCURRENCY = 3;
const MAX_ATTEMPTS = 3;
/** Whole-request budget so the route answers well inside a serverless timeout. */
const BUDGET_MS = 9_000;

export type SolSparkStore = {
  get: (mints: string[]) => Promise<Record<string, SparkPoint[]>>;
  set: (mint: string, points: SparkPoint[]) => Promise<void>;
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
    if (r) await timed(r.set(`solspark:v1:${mint}`, points, { ex: SOL_SPARK_TTL_MS / 1000 })).catch(() => {});
  },
};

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

async function fetchFresh(mints: string[], deps: SolSparkDeps, ip?: string): Promise<Map<string, MintResult>> {
  const now = deps.now ?? Date.now;
  const deadline = now() + BUDGET_MS;
  const out = new Map<string, MintResult>();
  const stale = (mint: string) => seriesCache.get(mint)?.points ?? [];
  const settle = (mint: string, r: MintResult) => {
    const before = stale(mint);
    if (r.points.length >= 2) seriesCache.set(mint, { at: now(), points: r.points });
    // A real miss with nothing before it is remembered; a stale real series
    // is kept (and re-tried next ask) rather than blanking a row that drew.
    else if (!r.transient && before.length < 2) seriesCache.set(mint, { at: now(), points: [] });
    out.set(mint, r.points.length >= 2 ? r : { ...r, points: before, transient: r.transient && before.length < 2 });
  };

  // Proven pools + sides, batched; a transient lookup failure is retryable for
  // the whole group, never a remembered "no pool".
  const pools: Record<string, GeckoPoolRef[]> = {};
  const missing: string[] = [];
  for (const mint of mints) {
    const hit = poolCache.get(mint);
    if (hit && now() - hit.at < POOL_TTL_MS) pools[mint] = hit.value;
    else missing.push(mint);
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
        poolCache.set(mint, { at: now(), value: [ref, ...pools[mint]!.filter((r) => r.pool !== ref.pool)] });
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
    else if (r.transient) retryMs = Math.max(retryMs, r.waitMs, 5_000);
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
  if (todo.length && deps.store) {
    const shared = await deps.store.get(todo).catch(() => ({} as Record<string, SparkPoint[]>));
    todo = todo.filter((mint) => {
      const pts = shared[mint];
      if (!pts || pts.length < 2) return true;
      sparks[mint] = pts;
      seriesCache.set(mint, { at: now(), points: pts });
      return false;
    });
  }
  if (todo.length) {
    const batch = fetchFresh(todo, deps, ip);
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
    return { points: r.points, retryMs: r.transient && r.points.length < 2 ? Math.max(r.waitMs, 5_000) : 0 };
  }
  const job = (async (): Promise<MintResult> => {
    if (deps.store) {
      const shared = await deps.store.get([id]).catch(() => ({} as Record<string, SparkPoint[]>));
      const stored = normalizeSpark24h(shared[id] ?? [], now());
      if (stored.length >= 2) {
        seriesCache.set(id, { at: now(), points: stored });
        return { points: stored, transient: false, waitMs: 0 };
      }
    }
    const deadline = now() + BUDGET_MS;
    const stale = seriesCache.get(id)?.points ?? [];
    const settle = (r: MintResult): MintResult => {
      if (r.points.length >= 2) seriesCache.set(id, { at: now(), points: r.points });
      else if (!r.transient && stale.length < 2) seriesCache.set(id, { at: now(), points: [] });
      return r.points.length >= 2 ? r : { ...r, points: stale, transient: r.transient && stale.length < 2 };
    };
    let refs = poolCache.get(id)?.value;
    if (!refs || now() - (poolCache.get(id)?.at ?? 0) >= POOL_TTL_MS) {
      const address = source.address;
      const res = await getJson(`${gecko}/tokens/multi/${encodeURIComponent(address)}?include=top_pools`, deadline, deps, ip);
      if (!res.ok) return settle({ points: [], transient: res.transient, waitMs: res.waitMs });
      const found = parseGeckoTopPools(res.body);
      // EVM addresses come back in either case; identity is the pinned contract, case-insensitively.
      const key = Object.keys(found).find((k) => k.toLowerCase() === address.toLowerCase());
      refs = key ? found[key] : undefined;
      if (!refs?.length) return settle({ points: [], transient: false, waitMs: 0 });
      poolCache.set(id, { at: now(), value: refs });
    }
    for (const ref of refs) {
      const res = await getJson(
        `${gecko}/pools/${encodeURIComponent(ref.pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=${ref.side}`,
        deadline,
        deps,
        ip,
      );
      if (!res.ok) {
        if (res.transient) return settle({ points: [], transient: true, waitMs: res.waitMs });
        continue;
      }
      const points = normalizeSpark24h(parseGeckoOhlcv(res.body), now());
      if (points.length < 2) continue;
      poolCache.set(id, { at: now(), value: [ref, ...refs.filter((r) => r.pool !== ref.pool)] });
      if (deps.store) await deps.store.set(id, points).catch(() => {});
      return settle({ points, transient: false, waitMs: 0 });
    }
    return settle({ points: [], transient: false, waitMs: 0 });
  })();
  inflight.set(id, job);
  try {
    const r = await job;
    return { points: r.points, retryMs: r.transient && r.points.length < 2 ? Math.max(r.waitMs, 5_000) : 0 };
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
