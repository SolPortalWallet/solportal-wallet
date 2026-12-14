// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import {
  SPARK_CANDLES,
  SPARK_MISS_TTL_MS,
  SPARK_TTL_MS,
  backoffDelay,
  chunk,
  isRetryableStatus,
  mapLimited,
  normalizeSpark24h,
  parseGeckoOhlcv,
  parseGeckoTopPools,
  spark429CooldownMs,
  type GeckoPoolRef,
  type SparkPoint,
} from "@/lib/vela/sparklines";
import { spendUpstream } from "@/lib/upstream-budget.server";

/**
 * Batched 24h series for many mints at once (see sparklines.ts for the sources).
 *
 * GeckoTerminal's free API allows about 30 calls a minute per IP. The old path spent two calls per
 * asset row (pool lookup + candles) every two minutes, in parallel, and turned a 429 into an empty
 * series, so the rows past the first few went blank. Here pool lookups are batched, candle calls run
 * a few at a time, and results are cached for five minutes. The old DEX Screener fallback built
 * a five-point line from % changes (flat for hours, then a cliff), so it is gone: a mint without
 * enough real closes for its own side of its pool stays blank. A 429 is never retried — it puts
 * this instance's GeckoTerminal chart calls in cooldown instead.
 */

const GECKO = "https://api.geckoterminal.com/api/v2/networks/solana";
const POOL_TTL_MS = 60 * 60_000;
const GECKO_CONCURRENCY = 3;
const MAX_ATTEMPTS = 3;
/** Whole-request budget so the route answers well inside a serverless timeout. */
const BUDGET_MS = 9_000;

type Entry<T> = { at: number; value: T };
const seriesCache = new Map<string, Entry<SparkPoint[]>>();
const poolCache = new Map<string, Entry<GeckoPoolRef>>();
let geckoCooldownUntil = 0;
const inflight = new Map<string, Promise<SparkPoint[]>>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET JSON with retry + backoff on 5xx/network errors, never past `deadline`. A 429 is a hard stop: cooldown, no retry. Null when it gives up. */
async function getJsonRetry(url: string, deadline: number): Promise<unknown> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const left = deadline - Date.now();
    if (left <= 300 || Date.now() < geckoCooldownUntil) return null;
    if (!(await spendUpstream(url))) return null; // shared Gecko ceiling
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(6_000, left));
    let retryAfter: string | null = null;
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
      if (res.ok) return await res.json();
      if (res.status === 429) {
        geckoCooldownUntil = Date.now() + spark429CooldownMs(res.headers.get("retry-after"));
        return null;
      }
      if (!isRetryableStatus(res.status)) return null;
      retryAfter = res.headers.get("retry-after");
    } catch {
      // network error or timeout: retry
    } finally {
      clearTimeout(timer);
    }
    const wait = backoffDelay(attempt, retryAfter);
    if (Date.now() + wait >= deadline) return null;
    await sleep(wait);
  }
  return null;
}

async function topPools(mints: string[], deadline: number): Promise<Record<string, GeckoPoolRef>> {
  const now = Date.now();
  const out: Record<string, GeckoPoolRef> = {};
  const missing: string[] = [];
  for (const mint of mints) {
    const hit = poolCache.get(mint);
    if (hit && now - hit.at < POOL_TTL_MS) out[mint] = hit.value;
    else missing.push(mint);
  }
  for (const group of chunk(missing, 30)) {
    const payload = await getJsonRetry(`${GECKO}/tokens/multi/${group.map(encodeURIComponent).join(",")}?include=top_pools`, deadline);
    const found = parseGeckoTopPools(payload);
    for (const [mint, pool] of Object.entries(found)) {
      poolCache.set(mint, { at: Date.now(), value: pool });
      out[mint] = pool;
    }
  }
  return out;
}

async function geckoSeries(mints: string[], deadline: number): Promise<Record<string, SparkPoint[]>> {
  const pools = await topPools(mints, deadline);
  const withPool = mints.filter((mint) => pools[mint]);
  const lists = await mapLimited(withPool, GECKO_CONCURRENCY, async (mint) => {
    const ref = pools[mint]!;
    // The mint's OWN side of the pool — `base` hardcoded here drew the other coin for quote mints.
    const payload = await getJsonRetry(
      `${GECKO}/pools/${encodeURIComponent(ref.pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=${ref.side}`,
      deadline,
    );
    return normalizeSpark24h(parseGeckoOhlcv(payload), Date.now());
  });
  const out: Record<string, SparkPoint[]> = {};
  withPool.forEach((mint, i) => {
    const points = lists[i];
    if (points?.length) out[mint] = points; // normalizeSpark24h already enforced the real-data floor
  });
  return out;
}

async function fetchFresh(mints: string[]): Promise<Record<string, SparkPoint[]>> {
  const deadline = Date.now() + BUDGET_MS;
  const out = await geckoSeries(mints, deadline).catch(() => ({}) as Record<string, SparkPoint[]>);
  const now = Date.now();
  for (const mint of mints) {
    const points = out[mint];
    if (points && points.length >= 2) seriesCache.set(mint, { at: now, value: points });
    else {
      // Keep a stale series rather than blanking the row; remember the miss so it is retried after a minute.
      const stale = seriesCache.get(mint);
      if (stale?.value.length) out[mint] = stale.value;
      seriesCache.set(mint, { at: now - (SPARK_TTL_MS - SPARK_MISS_TTL_MS), value: stale?.value ?? [] });
    }
  }
  return out;
}

/** 24h series for each mint that has one. Fresh cache hits are free; concurrent asks for a mint share one fetch. */
export async function loadSparklines(mints: string[]): Promise<Record<string, SparkPoint[]>> {
  const now = Date.now();
  const out: Record<string, SparkPoint[]> = {};
  const waits: Array<Promise<void>> = [];
  const todo: string[] = [];
  for (const mint of mints) {
    const hit = seriesCache.get(mint);
    if (hit && now - hit.at < SPARK_TTL_MS) {
      if (hit.value.length >= 2) out[mint] = hit.value;
      continue;
    }
    const pending = inflight.get(mint);
    if (pending) waits.push(pending.then((points) => void (points.length >= 2 && (out[mint] = points))));
    else todo.push(mint);
  }
  if (todo.length) {
    const batch = fetchFresh(todo);
    for (const mint of todo) {
      const one = batch.then((found) => found[mint] ?? []).catch(() => [] as SparkPoint[]);
      inflight.set(mint, one);
      void one.finally(() => inflight.delete(mint));
      waits.push(one.then((points) => void (points.length >= 2 && (out[mint] = points))));
    }
  }
  await Promise.all(waits);
  return out;
}
