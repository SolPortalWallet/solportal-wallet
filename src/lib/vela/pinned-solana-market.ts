// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe-pinned Solana Market coins beyond the verified top 30 (Joe,
 * 2027-01-02: "Add fart coin and find 2 more to add"). Identity is the
 * exact mint, verified live 2027-01-02 (Jupiter verified, no mint or
 * freeze authority; FARTCOIN/TROLL classic SPL, ANSEM Token-2022 with
 * metadataPointer+tokenMetadata only). A copycat mint wearing one of
 * these symbols gets no row, no logo and no door from this list.
 *
 * Display identity only: send eligibility, ceilings and the strict mint
 * gate live in spl-send.ts (batch 5), so this light module can ride the
 * market feed and Home without dragging the signer into either.
 */
export type PinnedSolanaMarketCoin = {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Real Jupiter token icon, hash-pinned local file keyed by exact mint. */
  icon: string;
};

export const PINNED_SOLANA_MARKET_COINS: readonly PinnedSolanaMarketCoin[] = Object.freeze([
  { mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", symbol: "FARTCOIN", name: "Fartcoin", decimals: 6, icon: "/tokens/market/9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump.svg" },
  { mint: "5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2", symbol: "TROLL", name: "TROLL", decimals: 6, icon: "/tokens/market/5UUH9RTDiSpq6HKS6bp4NdU9PNJpXRXuiw6ShBTBhgH2.svg" },
  { mint: "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump", symbol: "ANSEM", name: "The Black Bull", decimals: 6, icon: "/tokens/market/9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump.svg" },
]);

const BY_MINT = new Map(PINNED_SOLANA_MARKET_COINS.map((coin) => [coin.mint, coin]));

/** Exact-mint lookup only; a same-symbol copycat mint returns null. */
export function pinnedSolanaMarketCoin(mint: string): PinnedSolanaMarketCoin | null {
  return BY_MINT.get(mint) ?? null;
}
