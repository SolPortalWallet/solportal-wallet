// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure door rules for the web Market credited coin sheet (2026-12-16).
 *
 * A mainnet web Market row or search result opens the #326 sheet only for
 * a validated exact Solana mint with proven decimals. Everything else
 * keeps its old door. Buy and Sell plans carry that exact mint into Swap:
 * a symbol never identifies the coin, so a copycat called SOL or BONK can
 * never be swapped for the known token, and wSOL itself never plans a
 * card on-ramp that is not live.
 */
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { coinSheetSellPair } from "@/lib/vela/solana-coin-sheet";

export type MarketDoorToken = {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
  priceUsd: number | null;
  image: string | null;
};

export type MarketDoorPlan = {
  input: string;
  output: string;
  buy?: boolean;
  sell?: boolean;
  token: MarketDoorToken;
};

/**
 * Ready mainnet web, not watching — locked included, exactly as Swap's
 * Chart pill (balances dash when locked). Playground, watching and a
 * wallet that has not settled keep today's doors. Telegram never renders
 * this Market at all.
 */
export function marketCreditedDoorAllowed(input: {
  ready: boolean;
  network: string;
  watching: boolean;
}): boolean {
  return input.ready && input.network === "mainnet" && !input.watching;
}

/**
 * Gate loss clears the door, it does not merely hide it: watch, playground
 * or a later gate change can never reopen a sheet without a fresh tap.
 */
export function marketDoorAfterGate(door: MarketDoorToken | null, allowed: boolean): MarketDoorToken | null {
  return allowed ? door : null;
}

/** One validated door token, or null — no trimming, guessing or default decimals. */
export function marketDoorToken(input: {
  network: string;
  address: string | null | undefined;
  symbol: string;
  name: string;
  decimals: number | null | undefined;
  priceUsd: number | null;
  image: string | null;
}): MarketDoorToken | null {
  if (input.network !== "sol") return null;
  const mint = validSolanaMint(input.address);
  const decimals = validCoinDecimals(input.decimals);
  if (!mint || decimals === null || !input.symbol.trim()) return null;
  return {
    symbol: input.symbol,
    name: input.name,
    mint,
    decimals,
    priceUsd: input.priceUsd !== null && Number.isFinite(input.priceUsd) && input.priceUsd >= 0 ? input.priceUsd : null,
    image: input.image,
  };
}

/** Buy: SOL into the exact coin; wSOL itself is bought with USDC, never a card. */
export function marketDoorBuyPlan(token: MarketDoorToken): MarketDoorPlan {
  return {
    input: token.mint === WSOL_MINT ? "USDC" : "SOL",
    output: token.symbol,
    buy: true,
    token,
  };
}

/**
 * Sell: the exact coin pays, SOL receives (USDC when the coin is SOL
 * itself), by #326's exact-mint pair. `sell:true` is its own Swap branch
 * because `buy:true` resolves only the output exactly and the generic
 * prefill can flip on sandbox holdings.
 */
export function marketDoorSellPlan(token: MarketDoorToken): MarketDoorPlan {
  const pair = coinSheetSellPair(token.mint);
  return { input: token.symbol, output: pair.receiveSymbol, sell: true, token };
}
