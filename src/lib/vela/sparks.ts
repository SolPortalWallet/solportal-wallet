// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure helpers for the Market tab's 24h sparklines (/api/sparks, Coinbase 15-minute candles).
 *
 * Coinbase products are keyed by ticker symbol, and a ticker is not an identity: Coinbase's
 * JUP-USD, for one, is a different asset than Jupiter on Solana (about $0.002 against $0.25).
 * So a series is only used for a coin when its latest close agrees with that coin's live
 * Jupiter price. A coin without a matching series gets no sparkline rather than a borrowed one.
 */

/** How far the series' latest close may sit from the live price (fraction) and still count as the same asset. */
export const SPARK_PRICE_TOLERANCE = 0.1;

/** Coinbase candle rows are [time, low, high, open, close, volume], newest first. Returns the last `limit` closes, oldest first. */
export function parseCoinbaseCandles(rows: unknown, limit = 96): number[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .slice(0, limit)
    .map((row) => (Array.isArray(row) ? Number(row[4]) : NaN))
    .filter((close) => Number.isFinite(close) && close > 0)
    .reverse();
}

/** True when `points` is a usable series whose latest close is within `tolerance` of the live price. */
export function sparkMatchesPrice(
  points: readonly number[] | null | undefined,
  livePrice: number | null | undefined,
  tolerance = SPARK_PRICE_TOLERANCE,
): boolean {
  if (!points || points.length < 2) return false;
  if (livePrice === null || livePrice === undefined || !Number.isFinite(livePrice) || livePrice <= 0) return false;
  const last = points[points.length - 1]!;
  if (!Number.isFinite(last) || last <= 0) return false;
  return Math.abs(last - livePrice) / livePrice <= tolerance;
}

/**
 * Map each coin to its own validated series, by mint. `lists[i]` is the series fetched for `coins[i]`.
 * A coin whose fresh series is missing or fails the price check keeps its previous entry (same mint only,
 * and that entry was validated when it was stored) or is left out.
 */
export function pickSparks(
  coins: ReadonlyArray<{ mint: string }>,
  lists: ReadonlyArray<readonly number[] | undefined>,
  livePrices: Readonly<Record<string, number | null | undefined>>,
  previous: Readonly<Record<string, number[]>> | null = null,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  coins.forEach((coin, i) => {
    const points = lists[i];
    if (points && sparkMatchesPrice(points, livePrices[coin.mint])) out[coin.mint] = [...points];
    else if (previous?.[coin.mint]) out[coin.mint] = previous[coin.mint]!;
  });
  return out;
}
