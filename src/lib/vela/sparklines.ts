// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared, pure helpers for the 24h mini charts (Home asset rows, Explore Hot Markets and Explore Markets).
 *
 * Series come from /api/sparklines, which batches every mint on screen into a couple of upstream calls:
 *   1. GeckoTerminal `tokens/multi` (up to 30 mints per call) to find each token's top pool,
 *   2. GeckoTerminal pool OHLCV (15-minute candles, last 24h), a few at a time with retry and backoff,
 *   3. DEX Screener `tokens/v1` (up to 30 mints per call) as a fallback: a coarse 24h line built from the
 *      pair's live price and its 24h / 6h / 1h / 5m price changes, for tokens GeckoTerminal can't serve.
 * All free and keyless. The helpers here hold no state, so they are unit tested directly.
 */

export type SparkPoint = { t: number; p: number };

/** How long a fetched series is reused before it is fetched again (client and server). */
export const SPARK_TTL_MS = 5 * 60_000;
/** How long a mint with no series is left alone before it is tried again. */
export const SPARK_MISS_TTL_MS = 60_000;
/** Mints per /api/sparklines request (and per GeckoTerminal / DEX Screener batch call, both allow 30). */
export const SPARK_BATCH_SIZE = 25;
/** Candles in a 24h series of 15-minute bars. */
export const SPARK_CANDLES = 96;

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : null);
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/** Split `items` into chunks of at most `size`. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  const step = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
  return out;
}

/** Unique, trimmed, non-empty values in first-seen order. */
export function uniqueMints(mints: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of mints) {
    const mint = raw.trim();
    if (mint) seen.add(mint);
  }
  return [...seen];
}

/**
 * Delay before retry number `attempt` (0-based): exponential from `baseMs`, capped at `maxMs`.
 * A Retry-After header (seconds) wins when present, within the same cap.
 */
export function backoffDelay(attempt: number, retryAfter: string | null = null, baseMs = 800, maxMs = 6_000): number {
  const header = retryAfter === null ? null : num(retryAfter);
  if (header !== null && header >= 0) return Math.min(maxMs, Math.round(header * 1000));
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
}

/** True for statuses worth retrying: rate limited or a server hiccup. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

/** Run `fn` over `items` with at most `limit` running at once. Results keep input order; a throw becomes undefined. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<Array<R | undefined>> {
  const out: Array<R | undefined> = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        out[index] = await fn(items[index]!, index);
      } catch {
        out[index] = undefined;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return out;
}

/** GeckoTerminal `tokens/multi/...?include=top_pools`: mint -> address of its top pool. */
export function parseGeckoTopPools(payload: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of arr(rec(payload)?.data)) {
    const token = rec(item);
    const mint = str(rec(token?.attributes)?.address);
    const first = rec(arr(rec(rec(rec(token?.relationships)?.top_pools))?.data)[0]);
    const id = str(first?.id);
    if (!mint || !id) continue;
    // Pool ids look like "solana_<address>".
    const address = id.includes("_") ? id.slice(id.indexOf("_") + 1) : id;
    if (address) out[mint] = address;
  }
  return out;
}

/** GeckoTerminal pool OHLCV rows are [time (s), open, high, low, close, volume]. Returns closes, oldest first. */
export function parseGeckoOhlcv(payload: unknown, limit = SPARK_CANDLES): SparkPoint[] {
  const list = arr(rec(rec(rec(payload)?.data)?.attributes)?.ohlcv_list);
  return list
    .map((row) => {
      const cells = arr(row);
      const t = num(cells[0]);
      const p = num(cells[4]);
      return t !== null && p !== null && p > 0 ? { t: t * 1000, p } : null;
    })
    .filter((point): point is SparkPoint => point !== null)
    .sort((a, b) => a.t - b.t)
    .slice(-limit);
}

/**
 * A coarse 24h line from a live price and its percentage changes over 24h, 6h, 1h and 5m
 * (the shape DEX Screener reports). Each past price is price / (1 + change). Changes that are
 * missing or impossible (<= -100%) are skipped. Needs the live price and the 24h change.
 */
export function seriesFromPriceChanges(
  priceUsd: number | null,
  changes: { m5?: unknown; h1?: unknown; h6?: unknown; h24?: unknown } | null | undefined,
  now: number,
): SparkPoint[] {
  if (priceUsd === null || !Number.isFinite(priceUsd) || priceUsd <= 0 || !changes) return [];
  const h24 = num(changes.h24);
  if (h24 === null || h24 <= -100) return [];
  const steps: Array<[number, unknown]> = [
    [24 * 3_600_000, h24],
    [6 * 3_600_000, changes.h6],
    [3_600_000, changes.h1],
    [5 * 60_000, changes.m5],
  ];
  const points: SparkPoint[] = [];
  for (const [ago, raw] of steps) {
    const pct = num(raw);
    if (pct === null || pct <= -100) continue;
    points.push({ t: now - ago, p: priceUsd / (1 + pct / 100) });
  }
  points.push({ t: now, p: priceUsd });
  return points.length >= 2 ? points : [];
}

/**
 * DEX Screener `tokens/v1/solana/<mints>` returns pairs. For each wanted mint, use its most liquid pair
 * where it is the base token (so priceUsd is that token's price) and build a coarse series from it.
 */
export function pickDexScreenerSeries(payload: unknown, mints: readonly string[], now: number): Record<string, SparkPoint[]> {
  const wanted = new Set(mints);
  const best = new Map<string, { liquidity: number; pair: Rec }>();
  for (const item of arr(payload)) {
    const pair = rec(item);
    const mint = str(rec(pair?.baseToken)?.address);
    if (!pair || !mint || !wanted.has(mint)) continue;
    const liquidity = num(rec(pair.liquidity)?.usd) ?? 0;
    const prev = best.get(mint);
    if (!prev || liquidity > prev.liquidity) best.set(mint, { liquidity, pair });
  }
  const out: Record<string, SparkPoint[]> = {};
  for (const [mint, { pair }] of best) {
    const series = seriesFromPriceChanges(num(pair.priceUsd), rec(pair.priceChange), now);
    if (series.length >= 2) out[mint] = series;
  }
  return out;
}

/** "up" when the line should be green: the 24h change when known, otherwise the series' own direction. */
export function sparkTrendUp(points: readonly SparkPoint[], change24hPct?: number | null): boolean {
  if (change24hPct !== null && change24hPct !== undefined && Number.isFinite(change24hPct)) return change24hPct >= 0;
  if (points.length < 2) return true;
  return points[points.length - 1]!.p >= points[0]!.p;
}
