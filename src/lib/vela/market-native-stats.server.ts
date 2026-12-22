// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server loader for big-four native Market stats (see market-native-stats.ts).
 * Volume/change: keyless GeckoTerminal, spent through the shared upstream
 * budget like every other GeckoTerminal call. Market cap: one CoinGecko
 * simple/price call for all four ids through the existing coingeckoConfig +
 * shared CoinGecko budget, cached 10 minutes. NOTE: CoinGecko Analyst
 * credits end 2026-12-31; if keyless simple/price then fails, MC dashes
 * again until the saved CoinGecko backup lands — volume/change survive.
 * Failures serve bounded stale (stats 30m, caps 60m total age), then dash.
 * No new key, env or paid API.
 *
 * Budget safety (review M1): caps are decoration on a priced row, so they
 * must never starve Token Check/Radar on the shared CoinGecko budget. A
 * failed caps refresh backs off 20 minutes (not 60s), the caps call is not
 * retried (one budget spend = one upstream call), and a cg:marketmc day
 * sub-ceiling bounds total caps spends across instances even if every
 * per-instance cache is cold.
 */
import { getRateStore, type RateConsume } from "@/lib/rate-store";
import { withTransientRetry } from "@/lib/retry-429.server";
import { coingeckoBudgetOps, noteBudgetDenial, spendUpstream } from "@/lib/upstream-budget.server";
import { coingeckoConfig, type CoinGeckoConfig } from "@/lib/vela/token-check.server";
import {
  BIG_NATIVE_STAT_SOURCES,
  NO_BIG_NATIVE_STATS,
  parseCoinGeckoMarketCaps,
  parseGeckoTokenStats,
  type BigNativeStats,
} from "@/lib/vela/market-native-stats";

const STATS_TTL_MS = 5 * 60_000;
const STATS_STALE_MS = 30 * 60_000;
const CAPS_TTL_MS = 10 * 60_000;
const CAPS_STALE_MS = 60 * 60_000;
const FAIL_RETRY_MS = 60_000;
/** Caps failure backoff: at most ~3 shared-budget spends/hour while CoinGecko is down. */
const CAPS_FAIL_RETRY_MS = 20 * 60_000;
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
 * Every budget counter one caps call spends: a minute burst guard, a day
 * sub-ceiling for this decoration lane alone (success cadence is ~144/day at
 * the 10m TTL, failure cadence ~72/day at the 20m backoff; 180 bounds both
 * across instances), then the shared CoinGecko hour/day ceilings.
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
let capsCache: Stamp<unknown> | null = null;
let capsInflight: Promise<unknown> | null = null;

export function clearBigNativeStatsCache(): void {
  statsCache.clear();
  statsInflight.clear();
  capsCache = null;
  capsInflight = null;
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
    return null; // bad base-url env: MC dashes, key never sent anywhere odd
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
    const url = `https://api.geckoterminal.com/api/v2/networks/${source.geckoNetwork}/tokens/multi/${encodeURIComponent(source.address)}?include=top_pools`;
    try {
      const spend = deps.spendGecko ?? ((u: string) => spendUpstream(u));
      if (!(await spend(url))) throw new Error("budget");
      const payload = await (deps.fetchJson ?? defaultFetchJson)(url, { accept: "application/json" });
      const value = parseGeckoTokenStats(payload, source.address);
      if (value.volume24hUsd === null && value.change24hPct === null) throw new Error("empty");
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

/** Bounded-stale caps payload, or null (dash). Freshness is re-judged at parse time. */
function staleCapsPayload(now: number): unknown {
  return capsCache && capsCache.value && now - capsCache.at < CAPS_STALE_MS ? capsCache.value : null;
}

/** Raw CoinGecko payload (parsed per call against live row prices), or null. */
async function loadCapsPayload(deps: BigNativeStatsDeps, now: number): Promise<unknown> {
  if (capsCache && now - capsCache.at < CAPS_TTL_MS) return capsCache.value;
  if (capsCache && now - capsCache.failAt < CAPS_FAIL_RETRY_MS) return staleCapsPayload(now);
  if (capsInflight) {
    // Joiner gets the same bounded stale as the owner when the refresh fails.
    const payload = await capsInflight;
    return payload ?? staleCapsPayload(now);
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
    const url = `${cfg.baseUrl}/simple/price?ids=${ids}&vs_currencies=usd&include_market_cap=true&include_last_updated_at=true`;
    // No retries for caps: one budget spend must equal one upstream call, and
    // a transient failure just dashes MC until the 20m backoff expires.
    const fetchJson = deps.fetchJson ?? ((u: string, h: Record<string, string>) => defaultFetchJson(u, h, 1));
    const payload = await fetchJson(url, cfg.headers);
    if (!payload || typeof payload !== "object") throw new Error("empty");
    capsCache = { at: now, value: payload, failAt: 0 };
    return payload;
  })()
    .catch(() => {
      if (capsCache) capsCache = { ...capsCache, failAt: now };
      else capsCache = { at: 0, value: null, failAt: now };
      return null;
    })
    .finally(() => {
      capsInflight = null;
    });
  capsInflight = job;
  const payload = await job;
  return payload ?? staleCapsPayload(now);
}

/**
 * Stats + caps for the big native targets actually on screen. Never throws
 * and never blocks past the deadline: every failure path is a dash for that
 * field, not a broken or hung Market feed.
 */
export async function loadBigNativeStats(
  targets: string[],
  priceByTarget: Record<string, number | null | undefined>,
  deps: BigNativeStatsDeps = {},
): Promise<{ stats: Record<string, BigNativeStats>; caps: Record<string, number | null> }> {
  const now = (deps.now ?? Date.now)();
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const wanted = [...new Set(targets.filter((t) => BIG_NATIVE_STAT_SOURCES[t]))];
  const [statRows, capsPayload] = await Promise.all([
    Promise.all(
      wanted.map(async (t) => [t, await bounded(loadStats(t, deps, now), NO_BIG_NATIVE_STATS, deadlineMs)] as const),
    ),
    wanted.length ? bounded(loadCapsPayload(deps, now), null, deadlineMs) : Promise.resolve(null),
  ]);
  return {
    stats: Object.fromEntries(statRows),
    // Freshness is judged at serve time, so fetch lag + stale-serve together
    // can never display a cap older than the parser's 60m age bound.
    caps: parseCoinGeckoMarketCaps(capsPayload, priceByTarget, now),
  };
}
