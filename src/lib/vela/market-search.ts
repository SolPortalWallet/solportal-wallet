// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure helpers for the web Market search pill. The pill filters only the
 * coins already loaded for the chosen network/tab — it never fetches, and a
 * name or symbol is never identity. A pasted Solana address is different:
 * it matches a loaded row only by exact (case-sensitive) mint, and the one
 * action offered for it is an explicit Token Check tap.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { ALL_NETWORK } from "@/lib/vela/market-networks";

/** The trimmed query when it is a valid Solana address on a Solana surface, else null. */
export function marketMintQuery(query: string, network: string): string | null {
  if (network !== ALL_NETWORK && network !== "sol") return null;
  const q = query.trim();
  return isSolanaAddress(q) ? q : null;
}

/**
 * Filter loaded rows. Empty query keeps everything. A valid mint query keeps
 * only the Solana row with that exact address (a look-alike symbol or a
 * same-text row on another chain never matches). Anything else is a plain
 * case-insensitive name/symbol contains check over the loaded rows.
 */
export function filterMarketCoins(coins: MarketCoin[], query: string, network: string): MarketCoin[] {
  const q = query.trim();
  if (!q) return coins;
  const mint = marketMintQuery(q, network);
  if (mint) return coins.filter((coin) => coin.network === "sol" && coin.address === mint);
  const needle = q.toLowerCase();
  return coins.filter((coin) => coin.symbol.toLowerCase().includes(needle) || coin.name.toLowerCase().includes(needle));
}

/** Token Check link for a validated mint query, else null. Navigation only — nothing auto-runs. */
export function marketMintCheckHref(query: string, network: string): string | null {
  const mint = marketMintQuery(query, network);
  return mint ? `/token-check?address=${encodeURIComponent(mint)}` : null;
}
