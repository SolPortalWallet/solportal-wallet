// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Bounded recovery for dashed Market stats (Joe, 2027-01-02): the
 * GeckoTerminal stats leg fails intermittently in prod (keyless shared
 * egress), and a dashed answer used to stick — the feed cached it for
 * 45s, the stats leg backed off 60s per instance, and the client
 * fetched once, so waiting on the BNB Chain tab never resolved a Vol
 * dash. Two small bounds fix the stickiness without hammering the
 * upstream: a feed whose enriched rows still dash caches only briefly
 * server-side, and the client refetches at most twice, spaced past the
 * server backoff. A genuinely missing stat still dashes after that —
 * honest dash, never a forced number.
 */
import { BIG_NATIVE_STAT_SOURCES } from "@/lib/vela/market-native-stats";
import type { MarketCoin } from "@/lib/vela/market-coins";

/** Full feed cache when every enriched row carries its volume. */
export const MARKET_FEED_TTL_MS = 45_000;
/** Short cache while enriched rows dash, so the next look can heal. */
export const MARKET_FEED_DASHED_TTL_MS = 5_000;

/** Client refetch delays after the first dashed answer (bounded: two). */
const RETRY_DELAYS_MS = [6_000, 14_000] as const;

type StatsRow = Pick<MarketCoin, "network" | "xchainTarget" | "volume24hUsd">;

/** True when a row the stats leg enriches (exact target, own network) still dashes Vol. */
export function hasDashedEnrichedRow(coins: readonly StatsRow[]): boolean {
  return coins.some(
    (coin) =>
      coin.xchainTarget !== null &&
      BIG_NATIVE_STAT_SOURCES[coin.xchainTarget] !== undefined &&
      coin.network === coin.xchainTarget.split(".")[0] &&
      coin.volume24hUsd === null,
  );
}

/** Server feed-cache TTL for this answer: dashed enrichment heals fast. */
export function feedCacheTtlMs(coins: readonly StatsRow[]): number {
  return hasDashedEnrichedRow(coins) ? MARKET_FEED_DASHED_TTL_MS : MARKET_FEED_TTL_MS;
}

/**
 * Delay before the client's next refetch, or null when no retry is due:
 * populated rows, non-enriched lists, and exhausted attempts never retry.
 */
export function marketStatsRetryDelayMs(coins: readonly StatsRow[], attempt: number): number | null {
  if (!hasDashedEnrichedRow(coins)) return null;
  return RETRY_DELAYS_MS[attempt] ?? null;
}
