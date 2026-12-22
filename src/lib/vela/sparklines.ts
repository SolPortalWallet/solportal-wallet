// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared, pure helpers for the 24h mini charts (Home asset rows, Explore Hot Markets and Explore Markets).
 *
 * Series come from /api/sparklines: GeckoTerminal `tokens/multi` finds each token's top pool AND
 * which side of it the mint is, then pool OHLCV (15-minute candles) is asked for that exact side.
 * Real closes only — there is no line built from % changes. Too little real data means no chart
 * (the row draws a dashed blank), never a made-up or borrowed one.
 * All free and keyless. The helpers here hold no state, so they are unit tested directly.
 */

export type SparkPoint = { t: number; p: number };

/**
 * Home graph ids for the other-chain big coins (no Solana mint to chart):
 * ETH/BNB/BTC read their pinned wrapped contract's proven pools (WETH/WBNB/
 * WBTC), GRAM the pinned DeDust pool. Exact ids only — never a
 * client-supplied network, token or pool.
 */
export const NATIVE_SPARK_IDS = ["native-eth", "native-bnb", "native-btc", "native-gram"] as const;
export type NativeSparkId = (typeof NATIVE_SPARK_IDS)[number];
export function isNativeSparkId(v: unknown): v is NativeSparkId {
  return typeof v === "string" && (NATIVE_SPARK_IDS as readonly string[]).includes(v);
}

/** How long a fetched series is reused before it is fetched again (client and server). */
export const SPARK_TTL_MS = 5 * 60_000;
/** How long a mint with no series is left alone before it is tried again. */
export const SPARK_MISS_TTL_MS = 60_000;
/** Mints per /api/sparklines request (GeckoTerminal batch calls allow 30). */
export const SPARK_BATCH_SIZE = 25;
/** Candles in a 24h series of 15-minute bars. */
export const SPARK_CANDLES = 96;
export const SPARK_WINDOW_MS = 24 * 3_600_000;
/** A real series needs at least this many hourly closes… */
export const SPARK_MIN_HOURLY_POINTS = 12;
/** …spanning at least this much of the day, or the row stays blank instead of stretching a stub. */
export const SPARK_MIN_COVERAGE_MS = 18 * 3_600_000;
/** Consecutive closes further apart than this are not joined by a line. */
export const SPARK_GAP_MS = 2.5 * 3_600_000;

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

/** True for statuses worth retrying: a server hiccup. NEVER 429 — retrying a rate limit only digs it deeper. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status >= 500;
}

/** How long to leave the provider alone after a 429: Retry-After (seconds) when sane, else a minute. */
export function spark429CooldownMs(retryAfter: string | null = null): number {
  const header = retryAfter === null ? null : num(retryAfter);
  if (header !== null && header > 0) return Math.min(5 * 60_000, Math.max(5_000, Math.round(header * 1000)));
  return 60_000;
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

export type GeckoPoolRef = { pool: string; side: "base" | "quote" };

/** Proven top pools kept per mint for the sparse-pool cascade (each extra pool is one upstream call). */
export const SPARK_MAX_POOLS = 3;
/** Top-pool entries scanned per mint, so a huge unproven list cannot make the parser walk it all. */
export const SPARK_MAX_POOL_SCAN = 10;

/**
 * Address identity for pool-side proof. Solana base58 is case-sensitive and
 * must match exactly; EVM 0x addresses are the same contract in checksummed
 * or lowercase form, and GeckoTerminal mixes the two (token attributes vs
 * relationship ids), which proved neither side and blanked ETH/BNB/BTC Home
 * graphs as a remembered miss (Joe, 2026-12-22). Fold case only for exact
 * 40-hex 0x addresses, never for base58.
 */
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export function samePoolAddress(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return EVM_ADDRESS.test(a) && EVM_ADDRESS.test(b) && a.toLowerCase() === b.toLowerCase();
}

/** GeckoTerminal ids look like "solana_<address>". */
const idAddress = (id: string | null): string | null => (id ? (id.includes("_") ? id.slice(id.indexOf("_") + 1) || null : id) : null);

/**
 * GeckoTerminal `tokens/multi/...?include=top_pools`: mint -> its proven top pools (in
 * GeckoTerminal's order, at most SPARK_MAX_POOLS) and which side of each pool the mint is, read
 * from the included pool's base_token / quote_token relationships (an included token's own
 * address wins over the address inside its id). OHLCV is per side, so asking for `token=base`
 * when the mint is the quote draws the OTHER coin. A pool whose side cannot be proven — pool not
 * included, relationships missing, mint on neither or both sides — is skipped, never guessed:
 * blank beats wrong. More than the first pool is kept because a sparse/new/spoof-like top pool
 * can fail the real-data floor while the next proven pool has a full day of candles (Joe's
 * 2026-12-20 screenshots: SOL/BTC/USDC/JitoSOL/BONK flat, ETH/USDT/JUP drawn); the server
 * cascades in this order until a series clears the floor.
 */
export function parseGeckoTopPools(payload: unknown): Record<string, GeckoPoolRef[]> {
  const included = new Map<string, Rec>();
  for (const item of arr(rec(payload)?.included)) {
    const row = rec(item);
    const id = str(row?.id);
    if (row && id) included.set(id, row);
  }
  const sideMint = (pool: Rec, key: string): string | null => {
    const id = str(rec(rec(rec(pool.relationships)?.[key])?.data)?.id);
    return str(rec(included.get(id ?? "")?.attributes)?.address) ?? idAddress(id);
  };
  const out: Record<string, GeckoPoolRef[]> = {};
  for (const item of arr(rec(payload)?.data)) {
    const token = rec(item);
    const mint = str(rec(token?.attributes)?.address);
    if (!mint) continue;
    const refs: GeckoPoolRef[] = [];
    const seen = new Set<string>();
    for (const entry of arr(rec(rec(rec(token?.relationships)?.top_pools))?.data).slice(0, SPARK_MAX_POOL_SCAN)) {
      if (refs.length >= SPARK_MAX_POOLS) break;
      const poolId = str(rec(entry)?.id);
      const pool = poolId ? included.get(poolId) : undefined;
      const address = str(rec(pool?.attributes)?.address) ?? idAddress(poolId);
      if (!pool || !address || seen.has(address)) continue;
      const isBase = samePoolAddress(sideMint(pool, "base_token"), mint);
      const isQuote = samePoolAddress(sideMint(pool, "quote_token"), mint);
      if (isBase === isQuote) continue; // neither side, or impossibly both: unproven
      seen.add(address);
      refs.push({ pool: address, side: isBase ? "base" : "quote" });
    }
    if (refs.length) out[mint] = refs;
  }
  return out;
}

/**
 * Fallback pool discovery (Joe's phone 2026-12-20, after the top-pool cascade):
 * GeckoTerminal `tokens/multi?include=top_pools` returns exactly ONE pool for
 * SOL and USDC, and that pool is spoof-liquidity (billions in fake reserve,
 * 13 sparse candles for SOL) — the cascade had nothing to cascade to, so both
 * rows stayed dashed while BTC/JitoSOL/BONK drew. The token's pool list does
 * contain the real SOL/USDC pool, buried under spoof pools whose 24h volume
 * is a rounding error against their claimed reserve (live: spoofs
 * vol/reserve < 0.004, real pool 2.33). Candidates must prove the mint's side
 * from included base/quote tokens AND clear a volume/reserve floor an order
 * of magnitude above the spoofs; sorted by real 24h volume, capped like the
 * cascade. Display-only series, same trust class as a top pool.
 */
export const SPARK_MIN_VOL_RESERVE_RATIO = 0.01;
/** Absolute floors so a dust pool cannot pass the ratio on wash volume alone. */
export const SPARK_MIN_POOL_RESERVE_USD = 10_000;
export const SPARK_MIN_POOL_VOLUME_USD = 1_000;
export function parseGeckoTokenPools(payload: unknown, mint: string): GeckoPoolRef[] {
  const included = new Map<string, Rec>();
  for (const item of arr(rec(payload)?.included)) {
    const row = rec(item);
    const id = str(row?.id);
    if (row && id) included.set(id, row);
  }
  const sideMint = (pool: Rec, key: string): string | null => {
    const id = str(rec(rec(rec(pool.relationships)?.[key])?.data)?.id);
    return str(rec(included.get(id ?? "")?.attributes)?.address) ?? idAddress(id);
  };
  const ranked: Array<{ ref: GeckoPoolRef; volume: number }> = [];
  const seen = new Set<string>();
  for (const item of arr(rec(payload)?.data).slice(0, 40)) {
    const pool = rec(item);
    const address = str(rec(pool?.attributes)?.address);
    if (!pool || !address || seen.has(address)) continue;
    const isBase = samePoolAddress(sideMint(pool, "base_token"), mint);
    const isQuote = samePoolAddress(sideMint(pool, "quote_token"), mint);
    if (isBase === isQuote) continue;
    const reserve = num(rec(pool.attributes)?.reserve_in_usd);
    const volume = num(rec(rec(pool.attributes)?.volume_usd)?.h24);
    if (reserve === null || volume === null || reserve < SPARK_MIN_POOL_RESERVE_USD || volume < SPARK_MIN_POOL_VOLUME_USD) continue;
    if (volume / reserve < SPARK_MIN_VOL_RESERVE_RATIO) continue; // spoof-liquidity shape
    seen.add(address);
    ranked.push({ ref: { pool: address, side: isBase ? "base" : "quote" }, volume });
  }
  return ranked.sort((a, b) => b.volume - a.volume).slice(0, SPARK_MAX_POOLS).map((r) => r.ref);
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
 * Real closes -> the 24h series a row may draw, or [] when there is not enough real data.
 * Only the last 24h up to `now` (future rows dropped), de-duplicated by time, one point per hour
 * bucket — the last real close in that hour, at its own time. Empty hours stay empty: nothing is
 * interpolated or carried forward. Needs >= SPARK_MIN_HOURLY_POINTS hourly closes spanning
 * >= SPARK_MIN_COVERAGE_MS, so a thin or stub series blanks instead of being stretched full width.
 */
export function normalizeSpark24h(points: readonly SparkPoint[], now: number): SparkPoint[] {
  const byTime = new Map<number, SparkPoint>();
  for (const point of points) {
    if (!Number.isFinite(point.t) || !Number.isFinite(point.p) || point.p <= 0) continue;
    if (point.t < now - SPARK_WINDOW_MS || point.t > now) continue;
    byTime.set(point.t, point);
  }
  const byHour = new Map<number, SparkPoint>();
  for (const point of [...byTime.values()].sort((a, b) => a.t - b.t)) byHour.set(Math.floor(point.t / 3_600_000), point);
  const hourly = [...byHour.values()].sort((a, b) => a.t - b.t);
  if (hourly.length < SPARK_MIN_HOURLY_POINTS) return [];
  if (hourly[hourly.length - 1]!.t - hourly[0]!.t < SPARK_MIN_COVERAGE_MS) return [];
  return hourly;
}

/** X for a time on a FIXED domain (clamped), so a series is never stretched to its own first/last point. */
export function sparkDomainX(t: number, start: number, end: number, width: number): number {
  if (!(end > start)) return 0;
  return Math.min(width, Math.max(0, ((t - start) / (end - start)) * width));
}

/**
 * Points inside [start, end], oldest first, split where consecutive real closes are more than
 * `gapMs` apart — the renderer joins points only within a segment, so a hole in trading stays a
 * hole. A lone point is not a line and is dropped.
 */
export function sparkSegments(points: readonly SparkPoint[], start: number, end: number, gapMs = SPARK_GAP_MS): SparkPoint[][] {
  const inside = points
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.p) && point.p > 0 && point.t >= start && point.t <= end)
    .sort((a, b) => a.t - b.t);
  const segments: SparkPoint[][] = [];
  for (const point of inside) {
    const last = segments[segments.length - 1];
    if (last && point.t - last[last.length - 1]!.t <= gapMs) last.push(point);
    else segments.push([point]);
  }
  return segments.filter((segment) => segment.length >= 2);
}

// Exact official mints only (USDC_MINT / USDT_MINT in mainnet-swap.ts; kept here so this leaf
// module does not pull the swap/wallet chain into every chart). Never matched by symbol — a
// look-alike called "USDC" must not get a stablecoin's flat treatment.
const SPARK_STABLE_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
]);

/** Smallest price range a chart draws, as a fraction of price: 2% for exact USDC/USDT, else 0.5%. */
export function sparkMinSpanFraction(mint?: string | null): number {
  return mint && SPARK_STABLE_MINTS.has(mint) ? 0.02 : 0.005;
}

/** "up" when the line should be green: the 24h change when known, otherwise the series' own direction. */
export function sparkTrendUp(points: readonly SparkPoint[], change24hPct?: number | null): boolean {
  if (change24hPct !== null && change24hPct !== undefined && Number.isFinite(change24hPct)) return change24hPct >= 0;
  if (points.length < 2) return true;
  return points[points.length - 1]!.p >= points[0]!.p;
}
