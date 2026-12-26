// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure door rules for the web Market credited coin sheet (2026-12-16).
 *
 * Viewing is safe, trading is gated (Joe, 2026-12-22): a Market row with a
 * validated exact Solana mint opens the #326 sheet/chart even when the
 * feed carried no decimals (GeckoTerminal trending rows often don't —
 * tapping them used to dead-end in a toast). Buy/Sell need proven
 * decimals: the feed's valid value, or existing verified metadata for the
 * exact same mint, with any mismatch refusing. Plans carry that exact
 * mint into Swap: a symbol never identifies the coin, so a copycat called
 * SOL or BONK can never be swapped for the known token, and wSOL itself
 * never plans a card on-ramp that is not live.
 */
import { provenCoinDecimals, validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { coinSheetSellPair } from "@/lib/vela/solana-coin-sheet";

export type MarketDoorToken = {
  symbol: string;
  name: string;
  mint: string;
  /** Feed decimals when valid; null = unproven, sheet views but Swap stays blocked. */
  decimals: number | null;
  priceUsd: number | null;
  image: string | null;
  /** Feed-reported exact-mint stats for the coin detail page; absent/null = dash. */
  change24hPct?: number | null;
  marketCapUsd?: number | null;
  volume24hUsd?: number | null;
  txns24h?: number | null;
};

/** A door token whose decimals are proven — the only shape Buy/Sell plans accept. */
export type MarketDoorTradeToken = MarketDoorToken & { decimals: number };

export type MarketDoorPlan = {
  input: string;
  output: string;
  buy?: boolean;
  sell?: boolean;
  token: MarketDoorTradeToken;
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

/**
 * One validated door token, or null — no trimming or repaired rows. Exact
 * mint + symbol open the sheet for viewing; junk/absent decimals read
 * unproven (null), never a guessed default.
 */
export function marketDoorToken(input: {
  network: string;
  address: string | null | undefined;
  symbol: string;
  name: string;
  decimals: number | null | undefined;
  priceUsd: number | null;
  image: string | null;
  change24hPct?: number | null;
  marketCapUsd?: number | null;
  volume24hUsd?: number | null;
  txns24h?: number | null;
}): MarketDoorToken | null {
  if (input.network !== "sol") return null;
  const mint = validSolanaMint(input.address);
  if (!mint || !input.symbol.trim()) return null;
  const decimals = validCoinDecimals(input.decimals);
  const stat = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  return {
    symbol: input.symbol,
    name: input.name,
    mint,
    decimals,
    priceUsd: input.priceUsd !== null && Number.isFinite(input.priceUsd) && input.priceUsd >= 0 ? input.priceUsd : null,
    image: input.image,
    change24hPct:
      typeof input.change24hPct === "number" && Number.isFinite(input.change24hPct) ? input.change24hPct : null,
    marketCapUsd: stat(input.marketCapUsd),
    volume24hUsd: stat(input.volume24hUsd),
    txns24h: stat(input.txns24h),
  };
}

/**
 * The tradeable form of a door token, or null while decimals are unproven.
 * Proof is the feed's valid decimals or existing verified metadata for the
 * exact same mint (provenCoinDecimals); a mismatch refuses, another
 * mint's decimals prove nothing, and viewing never implies buyable.
 */
export function marketDoorTradeToken(
  token: MarketDoorToken,
  known: { mint: string; decimals: number } | null | undefined,
): MarketDoorTradeToken | null {
  const decimals = provenCoinDecimals({ mint: token.mint, decimals: token.decimals }, known);
  return decimals === null ? null : { ...token, decimals };
}

/** Buy: SOL into the exact coin; wSOL itself is bought with USDC, never a card. */
export function marketDoorBuyPlan(token: MarketDoorTradeToken): MarketDoorPlan {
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
export function marketDoorSellPlan(token: MarketDoorTradeToken): MarketDoorPlan {
  const pair = coinSheetSellPair(token.mint);
  return { input: token.symbol, output: pair.receiveSymbol, sell: true, token };
}
