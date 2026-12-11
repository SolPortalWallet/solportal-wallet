// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Real 24h charts for Telegram TON Market rows. Each series is GeckoTerminal
 * OHLCV (15-minute base-token closes) for the exact pool that priced the row —
 * never a symbol lookup, a borrowed token, or a line built from % changes.
 * The client only asks for rows near the screen, in batches of at most
 * TON_SPARK_BATCH_SIZE; answers are cached here, candle calls run three at a
 * time, and a 429 stops all further upstream chart calls until its cooldown
 * passes (cached series still serve). No series simply means no chart.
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

const cache = new Map<string, { at: number; points: SparkPoint[] }>();
const inflight = new Map<string, Promise<SparkPoint[]>>();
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
      return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null, retryAfter: res.headers.get("retry-after") };
    } finally {
      clearTimeout(timer);
    }
  },
};

export async function loadTonSparklines(pools: readonly string[], deps: TonSparkDeps = defaultDeps): Promise<Record<string, SparkPoint[]>> {
  const now = deps.now ?? Date.now;
  const wanted = validTonPools(pools).slice(0, TON_SPARK_BATCH_SIZE);
  const out: Record<string, SparkPoint[]> = {};
  const todo: string[] = [];
  const waits: Array<Promise<void>> = [];
  for (const pool of wanted) {
    const hit = cache.get(pool);
    if (hit && now() - hit.at < (hit.points.length >= 2 ? TTL_MS : MISS_TTL_MS)) {
      if (hit.points.length >= 2) out[pool] = hit.points;
      continue;
    }
    const pending = inflight.get(pool);
    if (pending) waits.push(pending.then((p) => void (p.length >= 2 && (out[pool] = p))));
    else todo.push(pool);
  }
  if (todo.length && now() >= cooldownUntil) {
    const jobs = mapLimited(todo, 3, async (pool) => {
      if (now() < cooldownUntil) return [] as SparkPoint[]; // 429 hard stop
      let points: SparkPoint[] = [];
      try {
        const res = await deps.get(`${GECKO_TON}/pools/${encodeURIComponent(pool)}/ohlcv/minute?aggregate=15&limit=${SPARK_CANDLES}&currency=usd&token=base`);
        if (res.status === 429) {
          const secs = Number(res.retryAfter);
          cooldownUntil = now() + (Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 5 * 60_000) : DEFAULT_COOLDOWN_MS);
        } else if (res.status >= 200 && res.status < 300) points = parseGeckoOhlcv(res.body);
      } catch { /* no chart for this row */ }
      const stale = cache.get(pool)?.points ?? [];
      const value = points.length >= 2 ? points : stale;
      // A cooldown miss is not cached as a real miss, so it can retry after cooldown.
      if (points.length >= 2 || now() >= cooldownUntil) cache.set(pool, { at: now(), points: value });
      return value;
    });
    todo.forEach((pool, i) => {
      const one = jobs.then((lists) => lists[i] ?? []).catch(() => [] as SparkPoint[]);
      inflight.set(pool, one);
      void one.finally(() => inflight.delete(pool));
      waits.push(one.then((p) => void (p.length >= 2 && (out[pool] = p))));
    });
  } else {
    for (const pool of todo) { const stale = cache.get(pool)?.points; if (stale && stale.length >= 2) out[pool] = stale; }
  }
  await Promise.all(waits);
  return out;
}
