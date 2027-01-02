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
 * Jupiter/Helius price, so requiring every held coin to be live-priced left
 * the card dashing forever under "Loading live prices…". Once a live snapshot
 * has settled, total only the live-priced holdings and name the missing ones
 * as a partial total. Fallback table prices never enter the sum, so the total
 * cannot jump between price tables. Cap checks keep their own fresh-price gate.
 *
 * One exception: a Practice registry coin already known to be worth $0 (DEAD,
 * the Incinerator teaching example in the starter wallet) is known-zero, not
 * missing — otherwise the demo's own dead coin forces a partial total and
 * suppresses the chart forever. Known-zero needs the exact registry
 * symbol+mint and a quote for that same mint priced at exactly $0; a live
 * quote above $0 counts normally, and any other unpriced held coin still
 * makes the total partial and is named. No price is invented.
 */
export function practiceBalanceDisplay(input: {
  holdings: Record<string, number>;
  quotes: Record<string, MarketTokenQuote | undefined>;
  chainHoldings: Record<string, { amount: number }>;
  chainPrices: Record<string, number | null | undefined>;
  live: boolean;
  updatedAt: number;
  now?: number;
  /** Practice native stake positions: SOL left available holdings, so value them once here. */
  nativeStakes?: Array<{ amountSol: number }>;
  /** Live SOL-per-LST rates only (never fallback); values an LST whose USD quote is fallback/missing. */
  lstSolPerToken?: Record<string, number | null | undefined>;
  /** Exact-mint custom Practice coins (PUMP etc.); only a fresh quote totals. */
  customTokens?: Array<{ symbol: string; mint: string; priceUsd: number; priceAtMs?: number }>;
  /** Practice registry coins known to be worth $0, by exact symbol+mint (DEAD). */
  knownZeroTokens?: ReadonlyArray<{ symbol: string; mint: string }>;
}): PracticeBalanceDisplay {
  const missing: string[] = [];
  let totalUsd = 0;
  let priced = 0;

  const solQuote = input.quotes.SOL;
  const solLivePrice =
    solQuote?.source === "live" && Number.isFinite(solQuote.priceUsd) && solQuote.priceUsd > 0 ? solQuote.priceUsd : null;
  for (const [symbol, amount] of Object.entries(input.holdings)) {
    if (!(amount > 0)) continue;
    const quote = input.quotes[symbol];
    if (quote?.source === "live" && Number.isFinite(quote.priceUsd) && quote.priceUsd > 0) {
      totalUsd += amount * quote.priceUsd;
      priced += 1;
    } else if (
      // Known-zero registry coin (DEAD): exact symbol+mint, and the quote in
      // hand is for that same mint at exactly $0. A copycat mint, a missing
      // quote, or a nonzero/NaN fallback price is not known-zero and stays
      // missing below; a live quote above $0 already counted above.
      quote?.priceUsd === 0 &&
      (input.knownZeroTokens ?? []).some((token) => token.symbol === symbol && token.mint === quote.mint)
    ) {
      priced += 1;
    } else {
      // LST receipt already sits in holdings (available SOL went down at stake).
      // Value it once from the live SOL-per-token rate x live SOL price instead
      // of dropping it when its own USD quote is fallback/missing.
      const custom = input.customTokens?.find((token) => token.symbol === symbol);
      const customFresh = custom && Number.isFinite(custom.priceUsd) && custom.priceUsd > 0 && typeof custom.priceAtMs === "number" && Math.abs((input.now ?? Date.now()) - custom.priceAtMs) <= 120_000;
      if (customFresh) {
        totalUsd += amount * custom.priceUsd;
        priced += 1;
        continue;
      }
      const rate = input.lstSolPerToken?.[symbol];
      if (solLivePrice !== null && typeof rate === "number" && Number.isFinite(rate) && rate >= 0.5 && rate <= 3) {
        totalUsd += amount * rate * solLivePrice;
        priced += 1;
      } else if (!missing.includes(symbol)) {
        missing.push(symbol);
      }
    }
  }

  const nativeSol = (input.nativeStakes ?? []).reduce(
    (sum, item) => sum + (Number.isFinite(item.amountSol) && item.amountSol > 0 ? item.amountSol : 0),
    0,
  );
  if (nativeSol > 0) {
    if (solLivePrice !== null) {
      totalUsd += nativeSol * solLivePrice;
      priced += 1;
    } else if (!missing.includes("staked SOL")) {
      missing.push("staked SOL");
    }
  }

  for (const [id, held] of Object.entries(input.chainHoldings)) {
    if (!(held.amount > 0)) continue;
    // Mirror practiceChainUsd: non-big/non-registry
    // credits never total, so they must not hold the display partial either.
    if (!isBigXchainId(id) && !isOtherEcosystemCoinId(id)) continue;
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
