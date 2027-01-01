// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server loader for big-four native Market stats (see market-native-stats.ts).
 * Volume/change: keyless GeckoTerminal, spent through the shared upstream
 * budget like every other GeckoTerminal call. Price/MC/change-fallback: one
 * CoinGecko simple/price call for all four ids through the existing
 * coingeckoConfig + shared CoinGecko budget, cached 10 minutes — the same
 * call that already supplied MC, with extra fields requested, so price
 * freshness adds zero upstream spends. NOTE: CoinGecko Analyst credits end
 * 2026-12-31; if keyless simple/price then fails, price falls back to the
 * catalog and MC dashes — deliberately: DexScreener/Jupiter/GeckoTerminal
 * cannot supply a true global MC for ETH/BNB/BTC/GRAM, and a wrapped
 * token's cap must never pose as the native coin's (2026-12-29 backup
 * covers Token Check/charts instead). Volume/change survive. Failures serve bounded stale (stats 30m, quote
 * 60m total age at serve time), then catalog/dash. No new key, env or
 * paid API.
 *
 * Budget safety (review M1): this lane must never starve Token Check/Radar
 * on the shared CoinGecko budget. A failed refresh backs off 20 minutes
 * (not 60s), the call is not retried (one budget spend = one upstream
 * call), and a cg:marketmc day sub-ceiling bounds total spends across
 * instances even if every per-instance cache is cold. The GeckoTerminal
 * stats leg obeys the same one-spend-one-call rule (PR #590 review
 * Medium): a 429/5xx there dashes until the 60s fail-retry, never
 * retries inside one spend against the shared Gecko budget.
 */
import { getRateStore, type RateConsume } from "@/lib/rate-store";
import { withTransientRetry } from "@/lib/retry-429.server";
import { coingeckoBudgetOps, noteBudgetDenial, spendUpstream } from "@/lib/upstream-budget.server";
import { coingeckoConfig, type CoinGeckoConfig } from "@/lib/vela/token-check.server";
import {
  BIG_NATIVE_STAT_SOURCES,
  NO_BIG_NATIVE_STATS,
  parseCoinGeckoNativeQuotes,
  parseGeckoPinnedPoolStats,
  parseGeckoTokenStats,
  type BigNativeStats,
  type CoinGeckoNativeQuote,
} from "@/lib/vela/market-native-stats";

const STATS_TTL_MS = 5 * 60_000;
const STATS_STALE_MS = 30 * 60_000;
const CG_TTL_MS = 10 * 60_000;
const CG_STALE_MS = 60 * 60_000;
const FAIL_RETRY_MS = 60_000;
/** CoinGecko failure backoff: at most ~3 shared-budget spends/hour while CoinGecko is down. */
const CG_FAIL_RETRY_MS = 20 * 60_000;
/** Enrichment deadline: decoration never blocks the priced feed past this. */
const DEFAULT_DEADLINE_MS = 4_000;

export type BigNativeStatsDeps = {
  now?: () => number;
  /** GET JSON or throw/null on any failure. Headers carry the CoinGecko key when configured. */
  fetchJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  /** Spend one shared GeckoTerminal budget unit for this URL. */
  spendGecko?: (url: string) => Promise<boolean>;
  /** Spend one shared CoinGecko budget unit. */
  spendCoinGecko?: () => Promise<boolean>;
  config?: CoinGeckoConfig;
  /** Time-box per enrichment branch; a hung upstream dashes instead of blocking. */
  deadlineMs?: number;
};

/**
 * Every budget counter one CoinGecko call spends: a minute burst guard, a
 * day sub-ceiling for this lane alone (success cadence is ~144/day at the
 * 10m TTL, failure cadence ~72/day at the 20m backoff; 180 bounds both
 * across instances), then the shared CoinGecko hour/day ceilings. Keys and
 * limits are exactly the #442 ones — price/change ride the same call.
 */
export function marketMcBudgetOps(plan: string): RateConsume[] {
  return [
    { key: "cg:marketmc", limit: 6, windowMs: 60_000 },
    { key: "cg:marketmc:day", limit: 180, windowMs: 24 * 60 * 60_000 },
    ...coingeckoBudgetOps(1, plan),
  ];
}

type Stamp<T> = { at: number; value: T; failAt: number };

const statsCache = new Map<string, Stamp<BigNativeStats>>();
const statsInflight = new Map<string, Promise<BigNativeStats>>();
let cgCache: Stamp<unknown> | null = null;
let cgInflight: Promise<unknown> | null = null;

export function clearBigNativeStatsCache(): void {
  statsCache.clear();
  statsInflight.clear();
  cgCache = null;
  cgInflight = null;
}

async function defaultFetchJson(url: string, headers: Record<string, string>, attempts = 3): Promise<unknown> {
  const res = await withTransientRetry(
    async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        return await fetch(url, { signal: controller.signal, headers });
      } finally {
        clearTimeout(timer);
      }
    },
    { attempts },
  );
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return res.json();
}

/** Resolve with the fallback if the branch outlives the deadline; the job itself keeps running and still caches. */
function bounded<T>(job: Promise<T>, fallback: T, deadlineMs: number): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), deadlineMs);
    (timer as { unref?: () => void }).unref?.();
    job.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

function safeConfig(deps: BigNativeStatsDeps): CoinGeckoConfig | null {
  if (deps.config) return deps.config;
  try {
    return coingeckoConfig();
  } catch {
    return null; // bad base-url env: catalog price + MC dash, key never sent anywhere odd
  }
}

async function loadStats(target: string, deps: BigNativeStatsDeps, now: number): Promise<BigNativeStats> {
  const source = BIG_NATIVE_STAT_SOURCES[target]!;
  const hit = statsCache.get(target);
  if (hit && now - hit.at < STATS_TTL_MS) return hit.value;
  if (hit && now - hit.failAt < FAIL_RETRY_MS) return now - hit.at < STATS_STALE_MS ? hit.value : NO_BIG_NATIVE_STATS;
  const running = statsInflight.get(target);
  if (running) return running;
  const job = (async (): Promise<BigNativeStats> => {
    const url = source.pinnedPoolAddress
      ? `https://api.geckoterminal.com/api/v2/networks/${source.geckoNetwork}/pools/multi/${encodeURIComponent(source.pinnedPoolAddress)}?include=base_token,quote_token`
      : `https://api.geckoterminal.com/api/v2/networks/${source.geckoNetwork}/tokens/multi/${encodeURIComponent(source.address)}?include=top_pools`;
    try {
      const spend = deps.spendGecko ?? ((u: string) => spendUpstream(u));
      if (!(await spend(url))) throw new Error("budget");
      // No retries: one budget spend must equal one upstream call (mirror
      // the CoinGecko leg). A 429/5xx dashes until the 60s fail-retry
      // instead of multiplying calls against the shared Gecko budget.
      // No retries: one budget spend must equal one upstream call
      // (mirror the CoinGecko leg; ETH #590 review Medium). A 429/5xx
      // dashes until the 60s fail-retry instead of multiplying calls
      // against the shared Gecko budget.
      const fetchJson = deps.fetchJson ?? ((u: string, h: Record<string, string>) => defaultFetchJson(u, h, 1));
      const payload = await fetchJson(url, { accept: "application/json" });
      const value = source.pinnedPoolAddress && source.pinnedPoolBaseAddress && source.pinnedPoolQuoteAddress
        ? parseGeckoPinnedPoolStats(payload, { poolAddress: source.pinnedPoolAddress, baseAddress: source.pinnedPoolBaseAddress, quoteAddress: source.pinnedPoolQuoteAddress })
        : parseGeckoTokenStats(payload, source.address, source.tokenCap ? { supplyMin: source.supplyMin, supplyMax: source.supplyMax } : undefined);
      if (value.volume24hUsd === null && value.change24hPct === null && value.poolLiquidityUsd === null && value.txns24h === null && !value.tokenMarketCapUsd) throw new Error("empty");
      statsCache.set(target, { at: now, value, failAt: 0 });
      return value;
    } catch {
      if (hit) statsCache.set(target, { ...hit, failAt: now });
      else statsCache.set(target, { at: 0, value: NO_BIG_NATIVE_STATS, failAt: now });
      return hit && now - hit.at < STATS_STALE_MS ? hit.value : NO_BIG_NATIVE_STATS;
    }
  })().finally(() => statsInflight.delete(target));
  statsInflight.set(target, job);
  return job;
}

/** Bounded-stale CoinGecko payload, or null (catalog/dash). Freshness is re-judged at parse time. */
function staleCgPayload(now: number): unknown {
  return cgCache && cgCache.value && now - cgCache.at < CG_STALE_MS ? cgCache.value : null;
}

/** Raw CoinGecko payload (parsed per call against live row prices), or null. */
async function loadCgPayload(deps: BigNativeStatsDeps, now: number): Promise<unknown> {
  if (cgCache && now - cgCache.at < CG_TTL_MS) return cgCache.value;
  if (cgCache && now - cgCache.failAt < CG_FAIL_RETRY_MS) return staleCgPayload(now);
  if (cgInflight) {
    // Joiner gets the same bounded stale as the owner when the refresh fails.
    const payload = await cgInflight;
    return payload ?? staleCgPayload(now);
  }
  const job = (async (): Promise<unknown> => {
    const cfg = safeConfig(deps);
    if (!cfg) throw new Error("config");
    const spend =
      deps.spendCoinGecko ??
      (async () => {
        const rate = await getRateStore().consume(now, marketMcBudgetOps(cfg.plan));
        if (!rate.ok) noteBudgetDenial("coingecko", now);
        return rate.ok;
      });
    if (!(await spend())) throw new Error("budget");
    const ids = [...new Set(Object.values(BIG_NATIVE_STAT_SOURCES).map((s) => s.coinGeckoId))].join(",");
    const url = `${cfg.baseUrl}/simple/price?ids=${ids}&vs_currencies=usd&include_market_cap=true&include_24h_change=true&include_last_updated_at=true`;
    // No retries: one budget spend must equal one upstream call, and a
    // transient failure just serves catalog/dash until the 20m backoff ends.
    const fetchJson = deps.fetchJson ?? ((u: string, h: Record<string, string>) => defaultFetchJson(u, h, 1));
    const payload = await fetchJson(url, cfg.headers);
    if (!payload || typeof payload !== "object") throw new Error("empty");
    cgCache = { at: now, value: payload, failAt: 0 };
    return payload;
  })()
    .catch(() => {
      if (cgCache) cgCache = { ...cgCache, failAt: now };
      else cgCache = { at: 0, value: null, failAt: now };
      return null;
    })
    .finally(() => {
      cgInflight = null;
    });
  cgInflight = job;
  const payload = await job;
  return payload ?? staleCgPayload(now);
}

/**
 * Stats + proven CoinGecko quotes for the big native targets actually on
 * screen. Never throws and never blocks past the deadline: every failure
 * path is catalog price / dash for that field, not a broken or hung feed.
 */
export async function loadBigNativeStats(
  targets: string[],
  priceByTarget: Record<string, number | null | undefined>,
  deps: BigNativeStatsDeps = {},
): Promise<{ stats: Record<string, BigNativeStats>; quotes: Record<string, CoinGeckoNativeQuote | null> }> {
  const now = (deps.now ?? Date.now)();
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const wanted = [...new Set(targets.filter((t) => BIG_NATIVE_STAT_SOURCES[t]))];
  const [statRows, cgPayload] = await Promise.all([
    Promise.all(
      wanted.map(async (t) => [t, await bounded(loadStats(t, deps, now), NO_BIG_NATIVE_STATS, deadlineMs)] as const),
    ),
    wanted.length ? bounded(loadCgPayload(deps, now), null, deadlineMs) : Promise.resolve(null),
  ]);
  return {
    stats: Object.fromEntries(statRows),
    // Freshness is judged at serve time, so fetch lag + stale-serve together
    // can never display a price/MC/change older than the parser's 60m bound.
    quotes: parseCoinGeckoNativeQuotes(cgPayload, priceByTarget, now),
  };
}
