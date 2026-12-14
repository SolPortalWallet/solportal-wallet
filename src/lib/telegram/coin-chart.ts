// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Real pinned-pool candles for the Telegram coin screen. Timeframes are only
 * the GeckoTerminal OHLCV shapes this app already uses in production
 * (minute/15, hour/1, hour/4, day/1 — helius.server.ts RANGE_QUERY). No 1s,
 * and no 1m: a 1-minute series for thin pools is mostly empty and would need
 * a short cache against a 30/min free upstream, so it is not budget-safe.
 * Candles are never interpolated, smoothed or invented: a sparse pool draws
 * the candles it really traded, gaps included, and broken rows are dropped.
 */

export type CoinCandle = { t: number; o: number; h: number; l: number; c: number; v: number | null };
export type CoinTimeframe = "15m" | "1H" | "4H" | "1D";

export const COIN_TIMEFRAMES: readonly CoinTimeframe[] = ["15m", "1H", "4H", "1D"];
export const COIN_TIMEFRAME_QUERY: Record<CoinTimeframe, { timeframe: "minute" | "hour" | "day"; aggregate: number; limit: number; ttlMs: number }> = {
  "15m": { timeframe: "minute", aggregate: 15, limit: 96, ttlMs: 15 * 60_000 },
  "1H": { timeframe: "hour", aggregate: 1, limit: 96, ttlMs: 30 * 60_000 },
  "4H": { timeframe: "hour", aggregate: 4, limit: 90, ttlMs: 60 * 60_000 },
  "1D": { timeframe: "day", aggregate: 1, limit: 90, ttlMs: 6 * 60 * 60_000 },
};

export function isCoinTimeframe(value: unknown): value is CoinTimeframe {
  return typeof value === "string" && (COIN_TIMEFRAMES as readonly string[]).includes(value);
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * GeckoTerminal OHLCV rows [time s, open, high, low, close, volume], oldest
 * first. A row must be internally possible (positive prices, high >= every
 * other price >= low, sane time) or it is dropped, never repaired. Duplicate
 * timestamps keep the first valid row. Bounded to the timeframe's limit.
 */
export function parseCoinCandles(payload: unknown, limit = 96): CoinCandle[] {
  const list = rec(rec(rec(payload)?.data)?.attributes)?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const seen = new Set<number>();
  const out: CoinCandle[] = [];
  for (const row of list.slice(0, 500)) {
    if (!Array.isArray(row)) continue;
    const [ts, o, h, l, c, v] = [num(row[0]), num(row[1]), num(row[2]), num(row[3]), num(row[4]), num(row[5])];
    if (ts === null || o === null || h === null || l === null || c === null) continue;
    if (ts <= 0 || ts > 4_102_444_800) continue; // before epoch / past 2100: broken
    if ([o, h, l, c].some((x) => x <= 0 || x > 1_000_000_000)) continue;
    if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) continue;
    const t = Math.round(ts) * 1000;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ t, o, h, l, c, v: v !== null && v >= 0 ? v : null });
  }
  return out.sort((a, b) => a.t - b.t).slice(-Math.max(1, Math.min(limit, 365)));
}

/** Candles arriving from our own route, re-validated the same way (never trusted blind). */
export function cleanCoinCandles(value: unknown): CoinCandle[] {
  if (!Array.isArray(value)) return [];
  return parseCoinCandles(
    { data: { attributes: { ohlcv_list: value.map((x) => { const r = rec(x); return r ? [num(r.t) !== null ? num(r.t)! / 1000 : null, r.o, r.h, r.l, r.c, r.v] : []; }) } } },
    365,
  );
}

export type ChartGeometry = {
  min: number; max: number;
  /** Price -> y inside [top, top+height]. Flat series sits mid-chart. */
  y: (price: number) => number;
  /** Candle index -> centre x. Index spacing: gaps stay visible as fewer candles, times are labelled. */
  x: (index: number) => number;
  bodyWidth: number;
  axis: number[];
};

/** Pure chart math so it is unit-tested without a DOM. Padding is 6% of range. */
export function chartGeometry(candles: readonly CoinCandle[], width: number, height: number, top = 6): ChartGeometry | null {
  if (!candles.length || width <= 0 || height <= 0) return null;
  let lo = Math.min(...candles.map((c) => c.l));
  let hi = Math.max(...candles.map((c) => c.h));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (hi === lo) { const pad = hi * 0.01 || 1; lo -= pad; hi += pad; }
  else { const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; }
  const step = width / candles.length;
  return {
    min: lo, max: hi,
    y: (price) => top + (1 - (price - lo) / (hi - lo)) * height,
    x: (i) => step * (i + 0.5),
    bodyWidth: Math.max(1.5, Math.min(10, step * 0.62)),
    axis: [0, 0.25, 0.5, 0.75, 1].map((f) => hi - f * (hi - lo)),
  };
}

/**
 * Up to three real candle times (first, middle, last), never invented
 * ticks. A sparse 15m/1H series can span days — Joe's FISH chart read
 * 8:45 AM / 5:15 AM / 2:45 AM with no dates, which looks backwards — so
 * intraday labels carry the date whenever the series crosses a local
 * day, and stay time-only inside one day. 4H/1D are dates.
 */
export function chartTimeLabels(candles: readonly CoinCandle[], tf: CoinTimeframe): Array<{ index: number; label: string }> {
  if (!candles.length) return [];
  const idx = [...new Set([0, Math.floor((candles.length - 1) / 2), candles.length - 1])];
  const day = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  const crossesDay = day(candles[0]!.t) !== day(candles.at(-1)!.t);
  return idx.map((index) => {
    const d = new Date(candles[index]!.t);
    const date = d.toLocaleDateString([], { month: "short", day: "numeric" });
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const label = tf === "4H" || tf === "1D" ? date : crossesDay ? `${date} ${time}` : time;
    return { index, label };
  });
}

/** Bounded auto-retry: honour the server's retryMs (never sooner), at most
 * two retries, junk becomes a plain 5s wait. A 429 cooldown can be 5m. */
export function chartRetryDelay(retryMs: unknown, retriesDone: number): number | null {
  if (!Number.isInteger(retriesDone) || retriesDone < 0 || retriesDone >= 2) return null;
  if (retryMs === 0) return null;
  const ms = typeof retryMs === "number" && Number.isFinite(retryMs) && retryMs > 0 ? retryMs : 5_000;
  return Math.min(Math.max(ms, 1_000), 5 * 60_000);
}
/** The gold current-price pill wins: an axis label under it is not drawn. */
export function axisLabelHidden(axisY: number, lastY: number): boolean {
  return Number.isFinite(axisY) && Number.isFinite(lastY) && Math.abs(axisY - lastY) < 10;
}

/**
 * A Market-row sparkline and 24h change from the coin screen's own real
 * 15m candles (native GRAM: the pinned DeDust GRAM/USDT pool's quote-token
 * series, #255) — the same candles, never another pool, a symbol lookup
 * or a line built from a % change. Only candles inside the last 24h of
 * the newest one draw, so a sparse series spanning days is never dressed
 * as a day. The % is the newest close against the open of the oldest
 * candle in that window, and line and % alike only when the window
 * really spans at least 23h (96 complete 15m candles span 23.75h) with
 * at least half its candles, no internal hole over an hour (the row
 * renderer joins neighbours, so a bigger hole would draw a straight
 * line through hours that never traded), inside sanity bounds; anything
 * shorter, sparser, absurd, broken or older than two hours stays an honest dash
 * with no line — a few candles stretched full width is not a day. Callers must also refuse a server-flagged stale chart:
 * a row has nowhere to label it.
 */
export function marketSpark24h(
  candles: readonly CoinCandle[],
  now: number,
): { points: Array<{ t: number; p: number }>; change24hPct: number | null } {
  const none = { points: [], change24hPct: null };
  const clean = cleanCoinCandles(candles);
  const last = clean.at(-1);
  if (!last || !Number.isFinite(now) || last.t > now + 15 * 60_000 || now - last.t > 2 * 60 * 60_000) return none;
  const window = clean.filter((c) => c.t >= last.t - 24 * 60 * 60_000);
  const first = window[0];
  if (!first || window.length < 48 || last.t - first.t < 23 * 60 * 60_000) return none;
  // 15m candles: neighbours over an hour apart mean at least three missing
  // candles. Count and span alone pass a day with a hole in the middle.
  for (let i = 1; i < window.length; i++) if (window[i]!.t - window[i - 1]!.t > 60 * 60_000) return none;
  const change = (last.c / first.o - 1) * 100;
  if (!Number.isFinite(change) || Math.abs(change) > 10_000) return none;
  return { points: window.map((c) => ({ t: c.t, p: c.c })), change24hPct: change };
}

export type GramMarketSpark = ReturnType<typeof marketSpark24h>;
export const GRAM_SPARK_NONE: GramMarketSpark = { points: [], change24hPct: null };
const GRAM_SPARK_TTL_MS = 5 * 60_000;
/** Short: a blank must not block recovery, but tab flips must not refetch. */
const GRAM_SPARK_MISS_TTL_MS = 60_000;

type GramSparkBody = { candles?: unknown; retryMs?: unknown; stale?: unknown } | null;

/**
 * One shared GRAM row loader, pure enough to runtime-test: one in-flight
 * request, a five-minute cache for a real series, and a one-minute
 * negative cache for every blank outcome (stale, empty, sparse, gapped,
 * broken or failed after the bounded retries) so later mounts cannot
 * repeat the request. Retries still honour the server's delay through
 * chartRetryDelay — a 429 cooldown is never retried sooner, and retryMs
 * 0 (a definitive answer) is never retried at all.
 */
export function createGramMarketSparkLoader(
  fetchBody: () => Promise<GramSparkBody>,
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): { load: () => Promise<GramMarketSpark>; cached: () => GramMarketSpark } {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let cache: { until: number; value: GramMarketSpark } | null = null;
  let inflight: Promise<GramMarketSpark> | null = null;
  const remember = (value: GramMarketSpark) => {
    cache = { until: now() + (value.points.length >= 2 ? GRAM_SPARK_TTL_MS : GRAM_SPARK_MISS_TTL_MS), value };
    return value;
  };
  const attempt = async (retries: number): Promise<GramMarketSpark> => {
    const body = await fetchBody().catch(() => null);
    if (body?.stale === true) return remember(GRAM_SPARK_NONE); // a row cannot label an old chart
    const value = marketSpark24h(cleanCoinCandles(body?.candles), now());
    if (value.points.length >= 2) return remember(value);
    const delay = chartRetryDelay(body ? body.retryMs : 5_000, retries);
    if (delay === null) return remember(GRAM_SPARK_NONE);
    await sleep(delay);
    return attempt(retries + 1);
  };
  return {
    cached: () => (cache && now() < cache.until ? cache.value : GRAM_SPARK_NONE),
    load: () => {
      if (cache && now() < cache.until) return Promise.resolve(cache.value);
      inflight ??= attempt(0).catch(() => remember(GRAM_SPARK_NONE)).finally(() => { inflight = null; });
      return inflight;
    },
  };
}
