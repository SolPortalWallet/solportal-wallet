// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Coin-level market cap / 24h volume for the coin detail page
 * (Joe, 2026-12-31): detail used to fall back to Token Check's
 * GeckoTerminal pool market cap and the one credited chart pool's
 * volume, so SOL detail showed wrapped SOL's $864M cap and $69.7M
 * one-pool volume beside Ecosystem's $35.5B / $11.5B coin-level
 * numbers. Same label, different scope — two truths on two screens.
 *
 * The only source that may fill "Market cap" / "Volume 24h" for a
 * Solana mint is Jupiter's coin-level row for that exact mint, the
 * same scope the ECOSYSTEM top-30 board ranks by: `mcap` plus
 * `stats24h` buy+sell volume. Identity is the exact mint plus
 * Jupiter's verified flag — never the symbol, so a copycat mint
 * wearing SOL/WIF gets a dash, not the canonical coin's numbers.
 * FDV never poses as market cap: only `mcap` is read. The top-30
 * bad-row guard applies too (proven liquidity floor, claimed cap
 * bounded against it, both 24h volume legs present), so an
 * illiquid-pool price cannot manufacture a flagship-scale cap.
 * Anything unproven is null and the page dashes — pool numbers
 * never substitute under a coin-level label again. Pool liquidity
 * stays one-pool and keeps its own honest label.
 *
 * Display only: no signer, cap, fee or Token Check verdict change.
 */
import { jupiterAuditIsSus, validSolanaMint } from "@/lib/vela/coin-data";
import {
  ECOSYSTEM_TOP30_MAX_MCAP_TO_LIQUIDITY,
  ECOSYSTEM_TOP30_MIN_LIQUIDITY_USD,
} from "@/lib/vela/ecosystem-top30";

export type CoinLevelStats = {
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  txns24h: number | null;
};

export const NO_COIN_LEVEL_STATS: CoinLevelStats = {
  marketCapUsd: null,
  volume24hUsd: null,
  txns24h: null,
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positive(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n > 0 ? n : null;
}

/**
 * One Jupiter `tokens/v2` row -> coin-level stats for `mint`, or
 * nulls when the row is not that exact verified mint or fails the
 * bad-row guard. A row for a different mint (copycat symbol twin)
 * proves nothing here.
 */
export function parseJupiterCoinLevelStats(row: unknown, mint: string): CoinLevelStats {
  if (!row || typeof row !== "object" || Array.isArray(row)) return NO_COIN_LEVEL_STATS;
  const rec = row as Record<string, unknown>;
  if (validSolanaMint(rec.id) !== mint || rec.isVerified !== true || jupiterAuditIsSus(rec)) {
    return NO_COIN_LEVEL_STATS;
  }
  const marketCapUsd = positive(rec.mcap);
  const liquidityUsd = finite(rec.liquidity);
  const stats = rec.stats24h;
  const stats24h =
    stats && typeof stats === "object" && !Array.isArray(stats) ? (stats as Record<string, unknown>) : null;
  const buyVolume = stats24h ? finite(stats24h.buyVolume) : null;
  const sellVolume = stats24h ? finite(stats24h.sellVolume) : null;
  if (
    marketCapUsd === null ||
    liquidityUsd === null ||
    liquidityUsd < ECOSYSTEM_TOP30_MIN_LIQUIDITY_USD ||
    marketCapUsd > ECOSYSTEM_TOP30_MAX_MCAP_TO_LIQUIDITY * liquidityUsd ||
    buyVolume === null ||
    sellVolume === null ||
    buyVolume < 0 ||
    sellVolume < 0
  ) {
    return NO_COIN_LEVEL_STATS;
  }
  const numBuys = stats24h ? finite(stats24h.numBuys) : null;
  const numSells = stats24h ? finite(stats24h.numSells) : null;
  const volume = buyVolume + sellVolume;
  return {
    marketCapUsd,
    volume24hUsd: volume > 0 ? volume : null,
    txns24h:
      numBuys !== null && numSells !== null && numBuys >= 0 && numSells >= 0 && numBuys + numSells > 0
        ? numBuys + numSells
        : null,
  };
}

/**
 * The /api/token-search body -> coin-level stats for one exact mint.
 * Only a verified row naming that mint counts; duplicate exact-mint
 * rows are ambiguous and dash rather than pick a winner.
 */
export function parseCoinLevelStatsBody(body: unknown, mint: string): CoinLevelStats {
  if (!body || typeof body !== "object" || Array.isArray(body)) return NO_COIN_LEVEL_STATS;
  // The token-search route serves an unbounded-age cache hit flagged
  // stale on rate-limit/upstream error; stale coin-level numbers
  // dash rather than pose as current.
  if ((body as { stale?: unknown }).stale === true) return NO_COIN_LEVEL_STATS;
  const tokens = (body as { tokens?: unknown }).tokens;
  if (!Array.isArray(tokens)) return NO_COIN_LEVEL_STATS;
  const exact = tokens.filter(
    (t): t is Record<string, unknown> =>
      !!t && typeof t === "object" && !Array.isArray(t) && (t as Record<string, unknown>).mint === mint,
  );
  if (exact.length !== 1 || exact[0]!.verified !== true) return NO_COIN_LEVEL_STATS;
  return {
    marketCapUsd: positive(exact[0]!.marketCapUsd),
    volume24hUsd: positive(exact[0]!.volume24hUsd),
    txns24h: positive(exact[0]!.txns24h),
  };
}
