// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server loader for big-four native Market stats (see market-native-stats.ts).
 * Volume/change: keyless GeckoTerminal, spent through the shared upstream
 * budget like every other GeckoTerminal call. Market cap: one CoinGecko
 * simple/price call for all four ids through the existing coingeckoConfig +
 * shared CoinGecko budget, cached 10 minutes. NOTE: CoinGecko Analyst
 * credits end 2026-12-31; if keyless simple/price then fails, MC dashes
 * again until the saved CoinGecko backup lands — volume/change survive.
 * Failures serve bounded stale (stats 30m, caps 60m), then dash. No new
 * key, env or paid API.
 */
import { getRateStore } from "@/lib/rate-store";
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

export type BigNativeStatsDeps = {
  now?: () => number;
  /** GET JSON or throw/null on any failure. Headers carry the CoinGecko key when configured. */
  fetchJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  /** Spend one shared GeckoTerminal budget unit for this URL. */
  spendGecko?: (url: string) => Promise<boolean>;
  /** Spend one shared CoinGecko budget unit. */
  spendCoinGecko?: () => Promise<boolean>;
  config?: CoinGeckoConfig;
};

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

async function defaultFetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await withTransientRetry(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      return await fetch(url, { signal: controller.signal, headers });
    } finally {
      clearTimeout(timer);
    }
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  return res.json();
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

/** Raw CoinGecko payload (parsed per call against live row prices), or null. */
async function loadCapsPayload(deps: BigNativeStatsDeps, now: number): Promise<{ payload: unknown; at: number } | null> {
  if (capsCache && now - capsCache.at < CAPS_TTL_MS) return { payload: capsCache.value, at: capsCache.at };
  if (capsCache && now - capsCache.failAt < FAIL_RETRY_MS) {
    return now - capsCache.at < CAPS_STALE_MS ? { payload: capsCache.value, at: capsCache.at } : null;
  }
  if (capsInflight) {
    const payload = await capsInflight;
    return payload ? { payload, at: capsCache?.at ?? now } : null;
  }
  const job = (async (): Promise<unknown> => {
    const cfg = safeConfig(deps);
    if (!cfg) throw new Error("config");
    const spend =
      deps.spendCoinGecko ??
      (async () => {
        const rate = await getRateStore().consume(now, [
          { key: "cg:marketmc", limit: 6, windowMs: 60_000 },
          ...coingeckoBudgetOps(1, cfg.plan),
        ]);
        if (!rate.ok) noteBudgetDenial("coingecko", now);
        return rate.ok;
      });
    if (!(await spend())) throw new Error("budget");
    const ids = [...new Set(Object.values(BIG_NATIVE_STAT_SOURCES).map((s) => s.coinGeckoId))].join(",");
    const url = `${cfg.baseUrl}/simple/price?ids=${ids}&vs_currencies=usd&include_market_cap=true&include_last_updated_at=true`;
    const payload = await (deps.fetchJson ?? defaultFetchJson)(url, cfg.headers);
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
  if (payload) return { payload, at: now };
  return capsCache && capsCache.value && now - capsCache.at < CAPS_STALE_MS
    ? { payload: capsCache.value, at: capsCache.at }
    : null;
}

/**
 * Stats + caps for the big native targets actually on screen. Never throws:
 * every failure path is a dash for that field, not a broken Market feed.
 */
export async function loadBigNativeStats(
  targets: string[],
  priceByTarget: Record<string, number | null | undefined>,
  deps: BigNativeStatsDeps = {},
): Promise<{ stats: Record<string, BigNativeStats>; caps: Record<string, number | null> }> {
  const now = (deps.now ?? Date.now)();
  const wanted = [...new Set(targets.filter((t) => BIG_NATIVE_STAT_SOURCES[t]))];
  const [statRows, capsPayload] = await Promise.all([
    Promise.all(wanted.map(async (t) => [t, await loadStats(t, deps, now)] as const)),
    wanted.length ? loadCapsPayload(deps, now) : Promise.resolve(null),
  ]);
  return {
    stats: Object.fromEntries(statRows),
    // Freshness is judged at fetch time; the stale bound above governs serving.
    caps: parseCoinGeckoMarketCaps(capsPayload?.payload ?? null, priceByTarget, capsPayload?.at ?? now),
  };
}
