// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { TOKENS, type Token } from "@/lib/vela/tokens";

export { holdingsUsd } from "@/lib/vela/tokens";

export type MarketTokenQuote = {
  symbol: string;
  mint: string;
  name: string;
  priceUsd: number;
  change24hPct: number | null;
  image: string | null;
  source: "live" | "fallback";
};

export type MarketSnapshot = {
  tokens: Record<string, MarketTokenQuote>;
  updatedAt: number;
  live: boolean;
};

export function fallbackMarketSnapshot(at = Date.now()): MarketSnapshot {
  const tokens: Record<string, MarketTokenQuote> = {};
  for (const token of TOKENS) {
    tokens[token.symbol] = {
      symbol: token.symbol,
      mint: token.mint,
      name: token.name,
      priceUsd: token.priceUsd,
      change24hPct: null,
      image: null,
      source: "fallback",
    };
  }
  return { tokens, updatedAt: at, live: false };
}

/** Oldest a market snapshot may be and still price a beta-limit (cap) check. */
export const CAP_PRICE_MAX_AGE_MS = 120_000;
/** Clock-skew slack for a snapshot stamped slightly in the future; anything beyond is not trusted. */
export const CAP_PRICE_MAX_FUTURE_MS = 30_000;

/** True when a snapshot timestamp is finite, at most 120 s old, and not materially in the future. */
export function capPriceFresh(updatedAt: number, now: number = Date.now()): boolean {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || !Number.isFinite(now)) return false;
  const age = now - updatedAt;
  return age <= CAP_PRICE_MAX_AGE_MS && age >= -CAP_PRICE_MAX_FUTURE_MS;
}

/**
 * Audit M5 + claim-link M3: the SOL/USD price a beta-limit (cap) check may use. Live and FRESH only:
 * a snapshot built from the static token table (fallbackMarketSnapshot, `live: false`,
 * `source: "fallback"`), a SOL quote the server filled from that table, or a snapshot whose
 * `updatedAt` is missing, over 120 seconds old, or over 30 seconds in the future returns null, so
 * the cap check refuses ("can't price right now") instead of valuing the spend at a stale price.
 * The server caches for 45 s and the client refreshes every 45 s, but a failed client fetch can
 * retain an old snapshot indefinitely, which is exactly what the age check closes.
 *
 * This is the one cap choke point, so every caller inherits freshness deliberately: USDC claim
 * links, token-priced swaps (swap-view), and the other mainnet cap checks in mainnet-more. Display
 * may still show fallback or older prices; it does not go through here.
 */
export function capSolPriceUsd(snapshot: Pick<MarketSnapshot, "live" | "tokens" | "updatedAt"> | null | undefined, now: number = Date.now()): number | null {
  const sol = snapshot?.tokens?.SOL;
  if (!snapshot?.live || !sol || sol.source !== "live" || !capPriceFresh(snapshot.updatedAt, now)) return null;
  const price = sol.priceUsd;
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null;
}

export function withLivePrice(token: Token, quote: MarketTokenQuote | undefined): Token {
  if (!quote || !(quote.priceUsd > 0)) return token;
  return { ...token, priceUsd: quote.priceUsd };
}

/** Portfolio-weighted 24h change in percent, or null when no live changes exist. */
export function holdingsChange24h(
  holdings: Record<string, number>,
  quotes: Record<string, MarketTokenQuote>,
): number | null {
  let value = 0;
  let weighted = 0;
  let hasChange = false;
  for (const [symbol, amount] of Object.entries(holdings)) {
    const quote = quotes[symbol];
    const price = quote?.priceUsd ?? TOKENS.find((token) => token.symbol === symbol)?.priceUsd ?? 0;
    const usd = amount * price;
    value += usd;
    if (quote && quote.change24hPct !== null) {
      hasChange = true;
      weighted += usd * quote.change24hPct;
    }
  }
  if (!hasChange || value <= 0) return null;
  return weighted / value;
}
