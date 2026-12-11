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
 */
import { mapLimited, parseGeckoOhlcv, SPARK_CANDLES, type SparkPoint } from "@/lib/vela/sparklines";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";

export const TON_SPARK_BATCH_SIZE = 12;
const TTL_MS = 15 * 60_000;
const MISS_TTL_MS = 2 * 60_000;
const DEFAULT_COOLDOWN_MS = 60_000;
const GECKO_TON = "https://api.geckoterminal.com/api/v2/networks/ton";

export type TonSparkDeps = {
  get: (url: string) => Promise<{ status: number; body: unknown; retryAfter?: string | null }>;
  now?: () => number;
};
/** retryMs > 0 means some wanted pools failed transiently (or are in 429 cooldown) and are worth asking again then. */
export type TonSparkResult = { sparks: Record<string, SparkPoint[]>; retryMs: number };

const cache = new Map<string, { at: number; points: SparkPoint[] }>();
const inflight = new Map<string, Promise<{ points: SparkPoint[]; transient: boolean }>>();
let cooldownUntil = 0;

export function clearTonSparkCache(): void {
  cache.clear();
  inflight.clear();
  cooldownUntil = 0;
}

/** Unique, valid TON pool addresses only (friendly or raw); anything else never reaches a URL. */
export function validTonPools(raw: readonly string[]): string[] {
  return [...new Set(raw.map((v) => v.trim()).filter((v) => tonAddressIdentity(v) !== null))];
}

const defaultDeps: TonSparkDeps = {
  get: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(4_000), headers: { accept: "application/json" } });
    return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null, retryAfter: res.headers.get("retry-after") };
  },
};

export async function loadTonSparklinesDetailed(pools: readonly string[], deps: TonSparkDeps = defaultDeps): Promise<TonSparkResult> {
  const now = deps.now ?? Date.now;
  const wanted = validTonPools(pools).slice(0, TON_SPARK_BATCH_SIZE);
  const sparks: Record<string, SparkPoint[]> = {};
  let transient = false;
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
  if (todo.length && now() < cooldownUntil) {
    transient = true;
    for (const pool of todo) { const stale = cache.get(pool)?.points; if (stale && stale.length >= 2) sparks[pool] = stale; }
  } else if (todo.length) {
    const jobs = mapLimited(todo, 6, async (pool) => {
      const stale = cache.get(pool)?.points ?? [];
      if (now() < cooldownUntil) return { points: stale, transient: stale.length < 2 }; // 429 hard stop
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
  return { sparks, retryMs: transient ? Math.max(cooldownMs, 5_000) : 0 };
}

export async function loadTonSparklines(pools: readonly string[], deps: TonSparkDeps = defaultDeps): Promise<Record<string, SparkPoint[]>> {
  return (await loadTonSparklinesDetailed(pools, deps)).sparks;
}
