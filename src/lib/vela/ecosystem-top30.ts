// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Web ECOSYSTEM board rule (Joe, 2026-12-26): the default Solana board is
 * the top 30 Solana coins by market cap among Jupiter-verified mints only.
 * One row per exact mint and one row per symbol, so a copycat mint wearing
 * a real coin's ticker can never sit beside (or above) the canonical coin.
 *
 * Identity is the exact mint plus Jupiter's `isVerified` flag — never the
 * symbol, never a pool. A row with no proven market cap cannot be ranked,
 * so it is out and the next verified coin backfills. Price, volume and %
 * come from the same Jupiter row, keyed by that mint; a missing or broken
 * number dashes, it is never filled from another coin or a sample.
 *
 * Bad-row guard (Joe, 2026-12-30): Jupiter itself returned HPEx at
 * $413,148 with a $105B market cap, no liquidity and no 24h stats — an
 * illiquid-pool price, not a scaling bug here (no clean decimal factor;
 * legit xStocks like NVDAx price normally on the same feed). A board row
 * must therefore prove it is tradable and traded: liquidity at or above
 * the floor below, both 24h volume legs present, and a claimed market
 * cap no more than 10,000x that liquidity (tSAT claimed $10B on $38K of
 * liquidity the same day). Rows that fail are out and the next verified
 * coin backfills; no price is ever rescaled.
 *
 * This is display only. It changes no signer, cap, fee, swap or claim
 * path, and the coin-detail door still opens by exact mint.
 *
 * Joe-pinned coins (pinned-solana-market.ts, 2027-01-02) always list
 * after the top 30: with their real feed stats when the verified row
 * proves them, as an honest dash row when the feed misses or the row
 * fails the guards above. The pinned mint also wins its symbol, so a
 * verified copycat wearing FARTCOIN/TROLL/ANSEM can never take the row.
 * Pinned rows wear the hash-pinned local logo and pinned name/symbol,
 * never feed art.
 */
import { jupiterAuditIsSus, validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { PINNED_SOLANA_MARKET_COINS, pinnedSolanaMarketCoin } from "@/lib/vela/pinned-solana-market";

/** Board size Joe asked for: top 30 Solana coins, no more. */
export const ECOSYSTEM_TOP30_LIMIT = 30;

/**
 * Explicit opt-in the web board sends (`board=top30`). Telegram's Solana
 * list reads the same feed without it and stays exactly as it was; only
 * the web ECOSYSTEM board (live and Practice twins, one component) asks
 * for the verified top-30 universe.
 */
export const ECOSYSTEM_TOP30_BOARD = "top30";

/** Minimum proven pool liquidity (USD) for a board row. See bad-row guard. */
export const ECOSYSTEM_TOP30_MIN_LIQUIDITY_USD = 10_000;

/** Claimed market cap may not exceed this multiple of proven liquidity. */
export const ECOSYSTEM_TOP30_MAX_MCAP_TO_LIQUIDITY = 10_000;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function statsOf(row: Record<string, unknown>, key: "stats1h" | "stats24h"): Record<string, unknown> {
  const stats = row[key];
  return stats && typeof stats === "object" && !Array.isArray(stats) ? (stats as Record<string, unknown>) : {};
}

/** Buy + sell volume, only when both legs are real non-negative numbers. */
function volumeOf(stats: Record<string, unknown>): number | null {
  const buy = finite(stats.buyVolume);
  const sell = finite(stats.sellVolume);
  return buy !== null && sell !== null && buy >= 0 && sell >= 0 ? buy + sell : null;
}

/** Buys + sells, only when both counts are real non-negative numbers. */
function txnsOf(stats: Record<string, unknown>): number | null {
  const buys = finite(stats.numBuys);
  const sells = finite(stats.numSells);
  return buys !== null && sells !== null && buys >= 0 && sells >= 0 ? buys + sells : null;
}

/**
 * Jupiter `tokens/v2/tag?query=verified` rows -> the ECOSYSTEM top 30.
 * Verified-only (`isVerified` true, audit not sus), exact 32-byte mint,
 * proven decimals, proven positive market cap. Dedupe by mint first, then
 * by symbol (highest market cap wins each), rank by market cap descending
 * with a mint tie-break so the order is deterministic, cap at the limit.
 */
export function parseJupiterVerifiedTop30(body: unknown, limit = ECOSYSTEM_TOP30_LIMIT): MarketCoin[] {
  if (!Array.isArray(body)) return [];
  const byMint = new Map<string, MarketCoin>();
  for (const raw of body) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (row.isVerified !== true || jupiterAuditIsSus(row)) continue;
    const mint = validSolanaMint(row.id);
    const decimals = validCoinDecimals(row.decimals);
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    const marketCapUsd = finite(row.mcap);
    if (!mint || decimals === null || !symbol || marketCapUsd === null || marketCapUsd <= 0) continue;
    const liquidityUsd = finite(row.liquidity);
    const stats1h = statsOf(row, "stats1h");
    const stats24h = statsOf(row, "stats24h");
    const volume24hUsd = volumeOf(stats24h);
    if (liquidityUsd === null || liquidityUsd < ECOSYSTEM_TOP30_MIN_LIQUIDITY_USD || volume24hUsd === null) continue;
    if (marketCapUsd > ECOSYSTEM_TOP30_MAX_MCAP_TO_LIQUIDITY * liquidityUsd) continue;
    const price = finite(row.usdPrice);
    const coin: MarketCoin = {
      id: `sol:${mint.toLowerCase()}`,
      network: "sol",
      address: mint,
      symbol: symbol.slice(0, 16),
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 48) : symbol,
      image: typeof row.icon === "string" && /^https:\/\/[^\s"'<>]+$/i.test(row.icon) ? row.icon : null,
      decimals,
      verified: true,
      priceUsd: price !== null && price > 0 ? price : null,
      change1hPct: finite(stats1h.priceChange),
      change24hPct: finite(stats24h.priceChange),
      volume1hUsd: volumeOf(stats1h),
      volume24hUsd,
      marketCapUsd,
      txns1h: txnsOf(stats1h),
      txns24h: txnsOf(stats24h),
      xchainTarget: null,
      native: false,
      rank: 0,
    };
    const prev = byMint.get(mint);
    if (!prev || (coin.marketCapUsd ?? 0) > (prev.marketCapUsd ?? 0)) byMint.set(mint, coin);
  }
  const bySymbol = new Map<string, MarketCoin>();
  for (const coin of byMint.values()) {
    const key = coin.symbol.toLowerCase();
    const prev = bySymbol.get(key);
    // A Joe-pinned mint wins its symbol outright: a same-symbol row on
    // any other mint is a copycat here, whatever its claimed cap.
    const pinnedWins = pinnedSolanaMarketCoin(coin.address ?? "") !== null;
    const prevPinned = prev ? pinnedSolanaMarketCoin(prev.address ?? "") !== null : false;
    if (!prev || (pinnedWins && !prevPinned) || (pinnedWins === prevPinned && (coin.marketCapUsd ?? 0) > (prev.marketCapUsd ?? 0))) bySymbol.set(key, coin);
  }
  // No copycat row survives under a pinned symbol even when the pinned
  // mint itself is missing from the feed (it dashes below instead).
  const pinnedSymbols = new Set(PINNED_SOLANA_MARKET_COINS.map((coin) => coin.symbol.toLowerCase()));
  for (const [key, coin] of bySymbol) {
    if (pinnedSymbols.has(key) && !pinnedSolanaMarketCoin(coin.address ?? "")) bySymbol.delete(key);
  }
  // An empty verified set is a failed feed, not a board of three dashes:
  // the caller serves last-good or the honest couldn't-load state.
  if (!byMint.size) return [];
  const ranked = [...bySymbol.values()]
    .sort((a, b) => (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0) || (a.address ?? "").localeCompare(b.address ?? ""));
  const board = ranked.slice(0, Math.max(0, limit));
  const onBoard = new Set(board.map((coin) => coin.address));
  for (const pin of PINNED_SOLANA_MARKET_COINS) {
    if (onBoard.has(pin.mint)) {
      // Already in the top 30: keep the feed stats, wear pinned identity.
      const at = board.findIndex((coin) => coin.address === pin.mint);
      board[at] = { ...board[at]!, symbol: pin.symbol, name: pin.name, image: pin.icon, decimals: pin.decimals };
      continue;
    }
    const feedRow = byMint.get(pin.mint);
    board.push(feedRow
      ? { ...feedRow, symbol: pin.symbol, name: pin.name, image: pin.icon, decimals: pin.decimals }
      : {
          id: `sol:${pin.mint.toLowerCase()}`,
          network: "sol",
          address: pin.mint,
          symbol: pin.symbol,
          name: pin.name,
          image: pin.icon,
          decimals: pin.decimals,
          verified: true,
          priceUsd: null,
          change1hPct: null,
          change24hPct: null,
          volume1hUsd: null,
          volume24hUsd: null,
          marketCapUsd: null,
          txns1h: null,
          txns24h: null,
          xchainTarget: null,
          native: false,
          rank: 0,
        });
  }
  return board.map((coin, rank) => ({ ...coin, rank }));
}
