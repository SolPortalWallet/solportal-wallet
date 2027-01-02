// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Market stats for other-ecosystem coin detail (BNB/ETH/BTC/GRAM and
 * pinned Ethereum USDC/USDT): exact target-id match in the Market feed
 * only, never symbol. Feed carries true MC + volume for big natives
 * (market-native-stats), one proven GeckoTerminal pool's liquidity and
 * 24h transactions, and that pool's name/address for the explain
 * sheet. Holders are not in the feed and no longer render here — the
 * fourth box is Transactions 24h. Zero/missing = null = honest dash.
 */
export type OtherCoinStats = {
  /** Feed price/change for the exact target row; header fallback when the door carried none (Home ETH Market 5 rows are unpriced there). */
  /** Feed price/change for the exact target row; header fallback when the door carried none (Home BNB Market 5 rows are unpriced there). */
  priceUsd: number | null;
  /** Feed price is the hour-cached catalog fallback; label it delayed. */
  priceDelayed: boolean;
  change24hPct: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  holderCount: number | null;
  txns24h: number | null;
  poolName: string | null;
  poolAddress: string | null;
};

export const NO_OTHER_COIN_STATS: OtherCoinStats = {
  priceUsd: null,
  priceDelayed: false,
  change24hPct: null,
  marketCapUsd: null,
  volume24hUsd: null,
  liquidityUsd: null,
  holderCount: null,
  txns24h: null,
  poolName: null,
  poolAddress: null,
};

/** Market feed network slug for an Instaswap target id, or null. */
export function otherCoinStatsNetwork(targetId: string | null | undefined): string | null {
  const prefix = targetId?.split(".")[0];
  return prefix === "eth" || prefix === "bsc" || prefix === "btc" || prefix === "ton" ? prefix : null;
}

function pos(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex -- strip control chars from upstream pool names
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return clean ? clean.slice(0, 64) : null;
}

/** Parse a /api/market-coins body; only the exact xchainTarget row counts.
 * Native GRAM is the one alias: Home names it ton.gram while the feed
 * dedupes to ton.ton — same native coin, and only a native=true TON row
 * may stand in, so a GRAM copycat jetton never supplies stats. */
export function parseOtherCoinStats(body: unknown, targetId: string | null | undefined): OtherCoinStats {
  if (!targetId || !body || typeof body !== "object") return NO_OTHER_COIN_STATS;
  const coins = (body as { coins?: unknown }).coins;
  if (!Array.isArray(coins)) return NO_OTHER_COIN_STATS;
  const gramAlias = targetId === "ton.gram" || targetId === "ton.ton";
  const row = coins.find((c): c is Record<string, unknown> => {
    if (!c || typeof c !== "object") return false;
    const r = c as Record<string, unknown>;
    if (gramAlias) return (r.xchainTarget === "ton.gram" || r.xchainTarget === "ton.ton") && r.native === true && r.network === "ton";
    return r.xchainTarget === targetId;
  });
  if (!row) return NO_OTHER_COIN_STATS;
  const change = typeof row.change24hPct === "number" && Number.isFinite(row.change24hPct) && Math.abs(row.change24hPct) <= 1_000 ? row.change24hPct : null;
  return {
    priceUsd: pos(row.priceUsd),
    priceDelayed: row.priceDelayed === true,
    change24hPct: change,
    marketCapUsd: pos(row.marketCapUsd),
    volume24hUsd: pos(row.volume24hUsd),
    liquidityUsd: pos(row.liquidityUsd),
    holderCount: pos(row.holderCount),
    txns24h: pos(row.txns24h),
    poolName: text(row.poolName),
    poolAddress: text(row.poolAddress),
  };
}
