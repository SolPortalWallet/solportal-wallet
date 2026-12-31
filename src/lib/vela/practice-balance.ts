// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { capPriceFresh, type MarketTokenQuote } from "@/lib/vela/market";
import { isOtherEcosystemCoinId } from "@/lib/vela/other-ecosystem-registry";
import { isBigXchainId } from "@/lib/vela/xchain-targets";

export type PracticeBalanceDisplay = {
  state: "loading" | "stale" | "complete" | "partial";
  totalUsd: number | null;
  missing: string[];
};

function chainLabel(id: string): string {
  const symbol = id.split(".").at(-1)?.toUpperCase() ?? id.toUpperCase();
  return symbol === "TON" ? "GRAM" : symbol;
}

/**
 * Display-only Practice total. A held coin can legitimately have no live
 * Jupiter/Helius price (DEAD in the starter wallet is the live example), so
 * requiring every held coin to be live-priced left the card dashing forever
 * under "Loading live prices…". Once a live snapshot has settled, total only
 * the live-priced holdings and name the missing ones as a partial total.
 * Fallback table prices never enter the sum, so the total cannot jump
 * between price tables. Cap checks keep their own fresh-price gate.
 */
export function practiceBalanceDisplay(input: {
  holdings: Record<string, number>;
  quotes: Record<string, MarketTokenQuote | undefined>;
  chainHoldings: Record<string, { amount: number }>;
  chainPrices: Record<string, number | null | undefined>;
  live: boolean;
  updatedAt: number;
  now?: number;
}): PracticeBalanceDisplay {
  const missing: string[] = [];
  let totalUsd = 0;
  let priced = 0;

  for (const [symbol, amount] of Object.entries(input.holdings)) {
    if (!(amount > 0)) continue;
    const quote = input.quotes[symbol];
    if (quote?.source === "live" && Number.isFinite(quote.priceUsd) && quote.priceUsd > 0) {
      totalUsd += amount * quote.priceUsd;
      priced += 1;
    } else if (!missing.includes(symbol)) {
      missing.push(symbol);
    }
  }

  for (const [id, held] of Object.entries(input.chainHoldings)) {
    if (!(held.amount > 0)) continue;
    // Mirror practiceChainUsd: invisible eth.usdc and non-big/non-registry
    // credits never total, so they must not hold the display partial either.
    if (id === "eth.usdc" || (!isBigXchainId(id) && !isOtherEcosystemCoinId(id))) continue;
    const price = input.chainPrices[id === "ton.ton" ? "ton.gram" : id];
    if (typeof price === "number" && Number.isFinite(price) && price > 0) {
      totalUsd += held.amount * price;
      priced += 1;
    } else {
      const label = chainLabel(id);
      if (!missing.includes(label)) missing.push(label);
    }
  }

  if (!input.live) return { state: "loading", totalUsd: null, missing };
  if (!capPriceFresh(input.updatedAt, input.now)) return { state: "stale", totalUsd: null, missing };
  if (missing.length === 0) return { state: "complete", totalUsd, missing };
  return { state: "partial", totalUsd: priced > 0 ? totalUsd : null, missing };
}
