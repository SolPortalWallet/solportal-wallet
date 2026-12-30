// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Market stats for other-ecosystem coin detail (BNB/ETH/BTC/GRAM and
 * pinned Ethereum USDC/USDT): exact target-id match in the Market feed
 * only, never symbol. Feed carries true MC + volume for big natives
 * (market-native-stats) and pool liquidity when reported; holders are
 * not in the feed, so they stay null and render an honest dash.
 */
export type OtherCoinStats = {
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  holderCount: number | null;
  txns24h: number | null;
};

export const NO_OTHER_COIN_STATS: OtherCoinStats = {
  marketCapUsd: null,
  volume24hUsd: null,
  liquidityUsd: null,
  holderCount: null,
  txns24h: null,
};

/** Market feed network slug for an Instaswap target id, or null. */
export function otherCoinStatsNetwork(targetId: string | null | undefined): string | null {
  const prefix = targetId?.split(".")[0];
  return prefix === "eth" || prefix === "bsc" || prefix === "btc" || prefix === "ton" ? prefix : null;
}

function pos(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** Parse a /api/market-coins body; only the exact xchainTarget row counts. */
export function parseOtherCoinStats(body: unknown, targetId: string | null | undefined): OtherCoinStats {
  if (!targetId || !body || typeof body !== "object") return NO_OTHER_COIN_STATS;
  const coins = (body as { coins?: unknown }).coins;
  if (!Array.isArray(coins)) return NO_OTHER_COIN_STATS;
  const row = coins.find(
    (c): c is Record<string, unknown> =>
      Boolean(c) && typeof c === "object" && (c as Record<string, unknown>).xchainTarget === targetId,
  );
  if (!row) return NO_OTHER_COIN_STATS;
  return {
    marketCapUsd: pos(row.marketCapUsd),
    volume24hUsd: pos(row.volume24hUsd),
    liquidityUsd: pos(row.liquidityUsd),
    holderCount: pos(row.holderCount),
    txns24h: pos(row.txns24h),
  };
}
