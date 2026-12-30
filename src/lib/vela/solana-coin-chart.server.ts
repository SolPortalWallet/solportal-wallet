// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana coin-sheet candles (2026-12-16, revised credited-pool design and
 * gate: BONK/wSOL/exact USDC each charted 96 real 15m candles from a
 * credited confirmed pool, thin sparse, the copycat zero credited).
 *
 * Token Check proposes, GeckoTerminal only confirms. The credited set is
 * always server-derived — warm Token Check memory, else the server-written
 * 15-minute snapshot, else one cold check through the shared Token Check
 * budget guard — and `creditedPools()` re-runs on every path, so a pool
 * Token Check excluded (the MONERO/SOL spoof, a concentrated copycat
 * reserve) is never even asked about. One `pools/multi` call confirms
 * exactly the requested addresses, choice is deterministic, and OHLCV is
 * read for the mint's proven side in USD, never inverted or base-hardcoded.
 * A genuine empty top pool tries the next confirmed pool once; there is no
 * cascade beyond two and no fallback outside the confirmed set.
 *
 * Quota: confirmation and candles go through the row sparklines' own
 * GeckoTerminal door (shared 24/minute + 12,000/day + general ops +
 * per-IP misses, 429 hard-stop cooldown), so no surface gets a second
 * allowance. Cache hits and in-flight joiners are free. Transient blanks
 * carry retryMs and are never remembered as no-chart; last-good stale is
 * same mint+pool+side+timeframe only, bounded 6h and always labelled
 * with its time — while the credit check is busy the persisted proven
 * pool is a hint for that stale serve only, never a substitute for the
 * credited check (a fresh answer, credited or not, always wins). Row
 * sparklines, TON, the
 * Token Check verdict and the signer are untouched.
 */
import { limitPerIp } from "@/lib/api-guard.server";
import { clientIp, type RateStore } from "@/lib/rate-store";
import { COIN_TIMEFRAME_QUERY, isCoinTimeframe, type CoinCandle, type CoinTimeframe } from "@/lib/telegram/coin-chart";
import { isSolanaAddress } from "@/lib/vela/address";
import { sharedChartKv, type ChartKv } from "@/lib/vela/chart-store.server";
import {
  CHART_CANDLE_RETENTION_MS,
  CHART_FUTURE_ALLOWANCE_MS,
  CHART_EMPTY_TTL_MS,
  CHART_REFUSAL_TTL_MS,
  CHART_STALE_MAX_MS,
  CREDITED_SNAPSHOT_TTL_MS,
  confirmCreditedPools,
  parseSolanaCoinCandles,
  parseStoredCandles,
  persistedChartHint,
  reuseSelection,
  selectionOf,
  type ConfirmedPool,
  type SolanaCoinChart,
  type StoredSelection,
} from "@/lib/vela/solana-coin-chart";
import { SOLANA_GECKO_BASE, getSolanaGeckoJson, type SolanaGeckoDeps } from "@/lib/vela/sparklines.server";
import { loadBirdeyeCandles } from "@/lib/vela/token-check-fallback.server";
import { creditedPools, type TokenCheckPool, type TokenCheckResponse } from "@/lib/vela/token-check";
import { guardTokenCheckBudget } from "@/lib/vela/token-check-api.server";
import { readCreditedSnapshot } from "@/lib/vela/token-check-snapshot.server";
import {
  TOKEN_CHECK_CACHE_MS,
  TokenCheckUnavailableError,
  coingeckoConfig,
  isTokenCheckWarm,
  loadTokenCheck,
  loadTokenCheckPoolsPage2,
  CoinGeckoError,
  type TokenCheckDeps,
} from "@/lib/vela/token-check.server";

export type SolanaCoinChartDeps = {
  now?: () => number;
  /** Shared chart/snapshot store; omitted = the real Redis, null = memory only. */
  kv?: ChartKv | null;
  /** GeckoTerminal get/reserve/sleep seams; omitted = the real shared budget door, never free. */
  gecko?: SolanaGeckoDeps;
  rateStore?: RateStore;
  tokenCheck?: TokenCheckDeps;
  isWarm?: (mint: string, now: number) => boolean;
  loadCheck?: (mint: string) => Promise<TokenCheckResponse>;
  loadPoolPage2?: (mint: string) => Promise<TokenCheckPool[]>;
  /** Birdeye candle backup; omitted = env-key loader, null = disabled. Tests inject. */
  birdeye?: ((mint: string, tf: CoinTimeframe, limit: number) => Promise<CoinCandle[] | null>) | null;
};

const GECKO_BUDGET_MS = 9_000;
const MAX_MEMORY = 500;
const selectionCache = new Map<string, StoredSelection>();
const candleCache = new Map<string, { at: number; candles: CoinCandle[] }>();
const emptyCache = new Map<string, number>();
// Confirmed-none and definitive upstream refusals are remembered separately
// from a genuine empty 200 and from each other: an empty may try the next
// confirmed pool once, a refusal never cascades. Memory only, short TTL,
// exact credited address/counterparty set in every key, so a coin that
// gains or loses credit is always re-asked. Transient/429/5xx never land here.
const confirmedNoneCache = new Map<string, number>();
const refusalCache = new Map<string, number>();
const inflight = new Map<string, Promise<SolanaCoinChart>>();
const page2Cache = new Map<string, { at: number; pools: TokenCheckPool[] }>();

export function clearSolanaCoinChartCache(): void {
  selectionCache.clear();
  candleCache.clear();
  emptyCache.clear();
  confirmedNoneCache.clear();
  refusalCache.clear();
  inflight.clear();
  page2Cache.clear();
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  if (map.size >= MAX_MEMORY) map.delete(map.keys().next().value as K);
  map.set(key, value);
}

/** Exact credit identity: mint plus every credited address with its exact counterparty, order-free. */
const creditIdentity = (mint: string, credited: readonly TokenCheckPool[]): string =>
  `${mint}|${credited.map((p) => `${p.address}:${p.counterpartyMint}`).sort().join("|")}`;
function remembered(map: Map<string, number>, key: string, at: number): boolean {
  const seen = map.get(key);
  if (seen === undefined) return false;
  if (at - seen < CHART_REFUSAL_TTL_MS) return true;
  map.delete(key);
  return false;
}

const blank = (mint: string, tf: CoinTimeframe, patch: Partial<SolanaCoinChart> = {}): SolanaCoinChart => ({
  mint, tf, candles: [], pool: null, side: null, liquidityUsd: null, volume24hUsd: null,
  generatedAt: null, stale: false, asOf: null, retryMs: 0, unavailable: null, ...patch,
});
const ofPool = (c: ConfirmedPool) => ({
  pool: c.pool.address,
  side: c.side,
  liquidityUsd: c.pool.liquidityUsd,
  volume24hUsd: c.pool.volume24hUsd,
  poolSource: c.pool.source === "dexscreener" ? "dexscreener" as const : "coingecko" as const,
  candleSource: "geckoterminal" as const,
});

/** Credited, exact and never the checked mint on both sides, whichever path supplied the pools. */
function creditedOf(mint: string, pools: TokenCheckPool[]): TokenCheckPool[] {
  return creditedPools(pools)
    .filter((p) => p.counterpartyMint && p.counterpartyMint !== mint)
    .map((p) => ({ ...p, address: p.address.trim() }));
}

type Credited = { ok: true; generatedAt: number; credited: TokenCheckPool[]; rawAddresses: string[] } | { ok: false; retryMs: number };

async function loadCredited(mint: string, deps: SolanaCoinChartDeps, kv: ChartKv | null, ip: string): Promise<Credited> {
  const now = deps.now ?? Date.now;
  const warm = deps.isWarm ?? isTokenCheckWarm;
  const load = deps.loadCheck ?? ((m: string) => loadTokenCheck(m, { ...deps.tokenCheck, snapshotKv: deps.tokenCheck?.snapshotKv === undefined ? kv : deps.tokenCheck.snapshotKv }));
  let warmRetryMs: number | null = null;
  const fromCheck = async (): Promise<Credited> => {
    try {
      const check = await load(mint);
      // A failed pools read is transient, never "no credited pool". It sits
      // in Token Check's memory cache, so ask again when that copy expires.
      if (!check.sources.pools) return { ok: false, retryMs: Math.min(TOKEN_CHECK_CACHE_MS, Math.max(5_000, check.generatedAt + TOKEN_CHECK_CACHE_MS - now())) };
      return { ok: true, generatedAt: check.generatedAt, credited: creditedOf(mint, check.data.pools), rawAddresses: check.data.pools.map((p) => p.address.trim()) };
    } catch (error) {
      return { ok: false, retryMs: error instanceof TokenCheckUnavailableError && error.rateLimited ? 30_000 : 5_000 };
    }
  };
  if (warm(mint, now())) {
    const hit = await fromCheck(); // warm/in-flight: free of every Token Check budget
    if (hit.ok) return hit;
    warmRetryMs = hit.retryMs;
  }
  const snapshot = await readCreditedSnapshot(mint, now(), kv);
  if (snapshot) return { ok: true, generatedAt: snapshot.generatedAt, credited: creditedOf(mint, snapshot.pools), rawAddresses: snapshot.pools.map((p) => p.address.trim()) }; // zero CoinGecko
  if (warmRetryMs !== null) return { ok: false, retryMs: warmRetryMs };
  const guard = await guardTokenCheckBudget({
    ip,
    mint,
    now,
    plan: () => (deps.tokenCheck?.config ?? coingeckoConfig()).plan,
    ipLimits: "cold-only",
    store: deps.rateStore,
    warm,
  });
  if (!guard.ok) return { ok: false, retryMs: Math.max(1_000, guard.retryAfterSec * 1000) };
  return fromCheck();
}

/**
 * Bounded labelled-stale from the persisted proven chart, ONLY while the
 * credit check itself is busy (budget/transient): the pool was credited
 * and Gecko-confirmed when stored, candles are real and at most 6h old,
 * and the answer is stale-labelled with a retry so the client keeps
 * asking for live. A fresh credit answer — credited or not — never comes
 * through here, so a pool that lost credit is never resurrected, and no
 * upstream spend happens on this path.
 */
async function persistedStaleChart(
  mint: string,
  tf: CoinTimeframe,
  deps: SolanaCoinChartDeps,
  kv: ChartKv | null,
  retryMs: number,
  /** When a fresh credited set exists, only its exact pools may serve stale. */
  creditedNow?: readonly TokenCheckPool[],
  /** Pools a fresh page-1 answer showed but excluded: their stale never serves. */
  excludedPools?: ReadonlySet<string>,
): Promise<SolanaCoinChart | null> {
  const now = deps.now ?? Date.now;
  const q = COIN_TIMEFRAME_QUERY[tf];
  const stored = selectionCache.get(mint) ?? (kv ? await kv.get(`solchart:sel:v1:${mint}`).catch(() => null) : null);
  const hint = persistedChartHint(stored, mint, now());
  if (!hint) return null;
  const allowed = (creditedNow
    ? hint.filter((c) => creditedNow.some((p) => p.address === c.pool && p.counterpartyMint === c.counterpartyMint))
    : hint
  ).filter((c) => !excludedPools?.has(c.pool));
  for (const candidate of allowed.slice(0, 2)) {
    const key = `${mint}:${candidate.pool}:${candidate.side}:${tf}`;
    let entry = candleCache.get(key) ?? null;
    if (entry && now() - entry.at > CHART_STALE_MAX_MS) entry = null;
    if (!entry && kv) entry = parseStoredCandles(await kv.get(`solchart:candle:v1:${key}`).catch(() => null), q.limit, now());
    if (!entry || !entry.candles.length) continue;
    return blank(mint, tf, {
      pool: candidate.pool,
      side: candidate.side,
      liquidityUsd: candidate.liquidityUsd,
      volume24hUsd: candidate.volume24hUsd,
      candles: entry.candles,
      stale: true,
      asOf: entry.at,
      retryMs,
    });
  }
  return null;
}

async function loadChart(mint: string, tf: CoinTimeframe, deps: SolanaCoinChartDeps, ip: string): Promise<SolanaCoinChart> {
  const now = deps.now ?? Date.now;
  const kv = deps.kv === undefined ? sharedChartKv : deps.kv;
  const credited = await loadCredited(mint, deps, kv, ip);
  if (!credited.ok) {
    const stale = await persistedStaleChart(mint, tf, deps, kv, credited.retryMs);
    return stale ?? blank(mint, tf, { retryMs: credited.retryMs });
  }
  const { generatedAt } = credited;
  if (!credited.credited.length) {
    // Page 1 can be crowded out by concentrated spoof pools (USDC Dec 21).
    // One bounded, budget-guarded page-2 look, charts only; creditedPools()
    // unchanged, Token Check verdict untouched. Budget denial/failure is
    // busy/transient, never a false no-credited verdict.
    const cachedPage2 = page2Cache.get(mint);
    if (cachedPage2 && now() - cachedPage2.at < TOKEN_CHECK_CACHE_MS) {
      const seen = new Set<string>();
      credited.credited = creditedOf(mint, cachedPage2.pools).filter((p) => p.address && !seen.has(p.address) && seen.add(p.address));
    } else {
    const guard = await guardTokenCheckBudget({
      ip, mint, now,
      plan: () => (deps.tokenCheck?.config ?? coingeckoConfig()).plan,
      ipLimits: "always", store: deps.rateStore, warm: () => false,
    });
    if (!guard.ok) {
      const retryMs = Math.max(1_000, guard.retryAfterSec * 1000);
      return (await persistedStaleChart(mint, tf, deps, kv, retryMs, undefined, new Set(credited.rawAddresses))) ?? blank(mint, tf, { generatedAt, retryMs });
    }
    try {
      const page2 = await (deps.loadPoolPage2 ?? ((m: string) => loadTokenCheckPoolsPage2(m, deps.tokenCheck)))(mint);
      const seen = new Set<string>();
      setBounded(page2Cache, mint, { at: now(), pools: page2 });
      credited.credited = creditedOf(mint, page2).filter((p) => p.address && !seen.has(p.address) && seen.add(p.address));
    } catch (error) {
      const retryMs = error instanceof CoinGeckoError && error.status === 429 ? 30_000 : 5_000;
      return (await persistedStaleChart(mint, tf, deps, kv, retryMs, undefined, new Set(credited.rawAddresses))) ?? blank(mint, tf, { generatedAt, retryMs });
    }
    }
    if (!credited.credited.length) return blank(mint, tf, { generatedAt, unavailable: "no-credited-pool" });
  }

  const deadline = now() + GECKO_BUDGET_MS;
  const gecko = (url: string) => getSolanaGeckoJson(url, deadline, { ...deps.gecko, now }, ip);
  const selectionKey = `solchart:sel:v1:${mint}`;
  let selectionPersisted = false;
  let stored: StoredSelection | null = selectionCache.get(mint) ?? null;
  let confirmed = stored ? reuseSelection(stored, credited.credited, now()) : null;
  if (!confirmed && kv) {
    const shared = await kv.get(selectionKey).catch(() => null);
    confirmed = reuseSelection(shared, credited.credited, now());
    if (confirmed) {
      stored = shared as StoredSelection;
      selectionPersisted = true;
      setBounded(selectionCache, mint, stored);
    }
  }
  const credit = creditIdentity(mint, credited.credited);
  if (!confirmed) {
    if (remembered(confirmedNoneCache, credit, now()) || remembered(refusalCache, `${credit}|multi`, now()))
      return blank(mint, tf, { generatedAt, unavailable: "no-candles" });
    // Exactly the credited addresses, at most 20 by construction. No top
    // pool and no token listing a page could truncate the credited pool out of.
    const asked = credited.credited.map((p) => encodeURIComponent(p.address)).join(",");
    const res = await gecko(`${SOLANA_GECKO_BASE}/pools/multi/${asked}?include=base_token,quote_token`);
    if (!res.ok) {
      if (res.transient) {
        const retryMs = Math.max(1_000, res.waitMs);
        const stale = await persistedStaleChart(mint, tf, deps, kv, retryMs, credited.credited);
        return stale ? { ...stale, generatedAt } : blank(mint, tf, { generatedAt, retryMs });
      }
      setBounded(refusalCache, `${credit}|multi`, now());
      return blank(mint, tf, { generatedAt, unavailable: "no-candles" });
    }
    confirmed = confirmCreditedPools(res.body, mint, credited.credited);
    if (!confirmed) {
      const stale = await persistedStaleChart(mint, tf, deps, kv, 5_000, credited.credited);
      return stale ? { ...stale, generatedAt } : blank(mint, tf, { generatedAt, retryMs: 5_000 }); // not an answer shape: transient, not no-pool
    }
    if (!confirmed.length) {
      setBounded(confirmedNoneCache, credit, now());
      return blank(mint, tf, { generatedAt, unavailable: "no-candles" });
    }
    stored = selectionOf(now(), credited.credited, confirmed);
    setBounded(selectionCache, mint, stored);
    // Persist the proven selection NOW (Joe, 2026-12-22): if candles are
    // budget-busy, the next open still skips the pools/multi spend and
    // asks only for OHLCV. Credited + Gecko-confirmed pools only — an
    // arbitrary mint with no credited pool never mints a key.
    if (kv) selectionPersisted = await kv.set(selectionKey, stored, CHART_STALE_MAX_MS).then(() => true, () => false);
  }

  const q = COIN_TIMEFRAME_QUERY[tf];
  // Birdeye backup: only beside a GeckoTerminal-confirmed credited pool,
  // only when GT OHLCV failed/empty and no bounded stale exists. Candles
  // are mint-level Birdeye data (disclosed via candleSource), retryMs
  // keeps the client asking for the credited-pool GT series.
  const birdeyeChart = async (candidate: ConfirmedPool, retryMs: number): Promise<SolanaCoinChart | null> => {
    if (deps.birdeye === null || (deps.gecko && !deps.birdeye)) return null; // injected Gecko = hermetic tests
    const candles = await (deps.birdeye ?? loadBirdeyeCandles)(mint, tf, q.limit).catch(() => null);
    if (!candles?.length) return null;
    return blank(mint, tf, { ...ofPool(candidate), candleSource: "birdeye", generatedAt, candles, retryMs: Math.max(retryMs, 60_000) });
  };
  let staleFallback: { c: ConfirmedPool; at: number; candles: CoinCandle[] } | null = null;
  const stale = (f: { c: ConfirmedPool; at: number; candles: CoinCandle[] }, retryMs: number) =>
    blank(mint, tf, { ...ofPool(f.c), generatedAt, candles: f.candles, stale: true, asOf: f.at, retryMs });
  for (const candidate of confirmed.slice(0, 2)) {
    const key = `${mint}:${candidate.pool.address}:${candidate.side}:${tf}`;
    let entry = candleCache.get(key) ?? null;
    if (entry && now() - entry.at > CHART_CANDLE_RETENTION_MS) {
      candleCache.delete(key);
      entry = null;
    }
    if (!entry && kv) {
      entry = parseStoredCandles(await kv.get(`solchart:candle:v1:${key}`).catch(() => null), q.limit, now());
      if (entry) setBounded(candleCache, key, entry);
    }
    if (entry && now() - entry.at < q.ttlMs) return blank(mint, tf, { ...ofPool(candidate), generatedAt, candles: entry.candles });
    const emptyAt = emptyCache.get(key);
    if (emptyAt !== undefined && now() - emptyAt < CHART_EMPTY_TTL_MS) {
      if (entry) staleFallback ??= { c: candidate, ...entry };
      continue; // remembered genuine empty: the next confirmed pool, once
    }
    const refusalKey = `${credit}|ohlcv:${candidate.pool.address}:${candidate.side}:${tf}`;
    if (remembered(refusalCache, refusalKey, now())) {
      // Same answer as the refusal itself: same-pool stale if held, no cascade.
      if (entry) return stale({ c: candidate, ...entry }, 0);
      return staleFallback ? stale(staleFallback, 0) : blank(mint, tf, { ...ofPool(candidate), generatedAt, unavailable: "no-candles" });
    }
    const res = await gecko(
      `${SOLANA_GECKO_BASE}/pools/${encodeURIComponent(candidate.pool.address)}/ohlcv/${q.timeframe}?aggregate=${q.aggregate}&limit=${q.limit}&currency=usd&token=${candidate.side}`,
    );
    if (!res.ok && res.transient) {
      const retryMs = Math.max(1_000, res.waitMs);
      if (entry) return stale({ c: candidate, ...entry }, retryMs);
      if (staleFallback) return stale(staleFallback, retryMs);
      const persisted = await persistedStaleChart(mint, tf, deps, kv, retryMs, confirmed.map((c) => c.pool));
      if (persisted) return { ...persisted, generatedAt };
      return (await birdeyeChart(candidate, retryMs)) ?? blank(mint, tf, { ...ofPool(candidate), generatedAt, retryMs });
    }
    if (!res.ok) {
      // A definitive upstream refusal is not a genuine empty 200: no cascade.
      setBounded(refusalCache, refusalKey, now());
      if (entry) return stale({ c: candidate, ...entry }, 0);
      if (staleFallback) return stale(staleFallback, 0);
      return (await birdeyeChart(candidate, 0)) ?? blank(mint, tf, { ...ofPool(candidate), generatedAt, unavailable: "no-candles" });
    }
    const candles = parseSolanaCoinCandles(res.body, q.limit, now());
    if (!candles) {
      if (entry) return stale({ c: candidate, ...entry }, 5_000);
      if (staleFallback) return stale(staleFallback, 5_000);
      const persisted = await persistedStaleChart(mint, tf, deps, kv, 5_000, confirmed.map((c) => c.pool));
      return persisted ? { ...persisted, generatedAt } : blank(mint, tf, { ...ofPool(candidate), generatedAt, retryMs: 5_000 });
    }
    if (!candles.length) {
      setBounded(emptyCache, key, now()); // memory only, ten minutes: a blank mints no Redis key
      if (entry) staleFallback ??= { c: candidate, ...entry };
      continue;
    }
    const fresh = { at: now(), candles };
    setBounded(candleCache, key, fresh);
    emptyCache.delete(key);
    if (kv) {
      await kv.set(`solchart:candle:v1:${key}`, fresh, CHART_CANDLE_RETENTION_MS).catch(() => {});
      if (stored && !selectionPersisted) await kv.set(selectionKey, stored, CHART_STALE_MAX_MS).catch(() => {}); // hint lives to the stale bound; reuse still enforces its own 1h
    }
    return blank(mint, tf, { ...ofPool(candidate), generatedAt, candles });
  }
  if (staleFallback) return stale(staleFallback, 0);
  return (await birdeyeChart(confirmed[0]!, 0)) ?? blank(mint, tf, { ...ofPool(confirmed[0]!), generatedAt, unavailable: "no-candles" });
}

/** One exact mint + one proven timeframe. Concurrent same-key asks join one job and stay free. */
export function loadSolanaCoinChart(mint: string, tf: CoinTimeframe, deps: SolanaCoinChartDeps = {}, ip = ""): Promise<SolanaCoinChart> {
  const key = `${mint}:${tf}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = loadChart(mint, tf, deps, ip).finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

/**
 * GET /api/solana-coin-chart?mint=<valid>&tf=15m|1H|4H|1D
 *
 * Only mint + timeframe are read: a client pool, counterparty, side or
 * stats parameter is ignored and can never steer the chart. 200 JSON for
 * every chart answer (retryMs > 0 transient/busy, no-store; stale and
 * blanks no-store too, only fresh real candles are CDN-cached), 400 for
 * invalid input, 429 from the route per-IP limit.
 */
export async function handleSolanaCoinChart(request: Request, deps: SolanaCoinChartDeps = {}): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const mints = params.getAll("mint");
  const tfs = params.getAll("tf");
  const mint = mints.length === 1 ? mints[0]!.trim() : "";
  if (mints.length !== 1 || mint.length > 64 || !isSolanaAddress(mint) || tfs.length !== 1 || !isCoinTimeframe(tfs[0])) {
    return Response.json({ error: "Send one valid Solana mint and one timeframe (15m, 1H, 4H or 1D)." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const tf = tfs[0];
  const limited = await limitPerIp(request, "solana-coin-chart", 60, 900, (deps.now ?? Date.now)());
  if (limited) return limited;
  const out = await loadSolanaCoinChart(mint, tf, deps, clientIp(request)).catch(() => blank(mint, tf, { retryMs: 5_000 }));
  // Cache lifetime is bound to evidence lifetime (#326 Low 2): a chart is
  // only as credited as the Token Check answer behind it, so the header
  // never authorizes service past that window — no stale-while-revalidate,
  // and a missing, expired or future-beyond-allowance generatedAt is
  // no-store. This bounds the header emitted, not CDN behaviour in proof.
  const at = (deps.now ?? Date.now)();
  const remainingSec =
    out.generatedAt !== null && Number.isFinite(out.generatedAt) && out.generatedAt <= at + CHART_FUTURE_ALLOWANCE_MS
      ? Math.floor((out.generatedAt + CREDITED_SNAPSHOT_TTL_MS - at) / 1000)
      : 0;
  const cacheable = out.candles.length > 0 && out.retryMs === 0 && !out.stale && remainingSec > 0;
  return Response.json(out, {
    headers: {
      "cache-control": cacheable ? `public, max-age=${Math.min(60, remainingSec)}, s-maxage=${Math.min(300, remainingSec)}` : "no-store",
    },
  });
}
