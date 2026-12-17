// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CAP_PRICE_MAX_AGE_MS, capPriceFresh, capSolPriceUsd, fallbackMarketSnapshot, holdingsChange24h, withLivePrice, type MarketTokenQuote } from "./market.ts";
import { checkClaimAmount } from "./claim-link.ts";
import { swapCapCheck, USDC_MINT, WSOL_MINT } from "./mainnet-swap.ts";
import { holdingsUsd, tokenBySymbol } from "./tokens.ts";

function quote(partial: Partial<MarketTokenQuote> & { symbol: string }): MarketTokenQuote {
  return {
    mint: partial.mint ?? "mint",
    name: partial.name ?? partial.symbol,
    priceUsd: partial.priceUsd ?? 1,
    change24hPct: partial.change24hPct ?? null,
    image: partial.image ?? null,
    source: partial.source ?? "live",
    symbol: partial.symbol,
  };
}

describe("market helpers", () => {
  it("falls back to the demo token table", () => {
    const snapshot = fallbackMarketSnapshot(1);
    assert.equal(snapshot.live, false);
    assert.equal(snapshot.tokens.SOL?.priceUsd, tokenBySymbol("SOL").priceUsd);
    assert.equal(snapshot.tokens.SOL?.source, "fallback");
  });

  it("overrides a token price when the live quote is positive", () => {
    const live = withLivePrice(tokenBySymbol("SOL"), quote({ symbol: "SOL", priceUsd: 200 }));
    assert.equal(live.priceUsd, 200);
    assert.equal(withLivePrice(tokenBySymbol("SOL"), quote({ symbol: "SOL", priceUsd: 0 })).priceUsd, tokenBySymbol("SOL").priceUsd);
  });

  it("values holdings with live prices and weights 24h change", () => {
    const holdings = { SOL: 2, USDC: 100 };
    const quotes = {
      SOL: quote({ symbol: "SOL", priceUsd: 50, change24hPct: 10 }),
      USDC: quote({ symbol: "USDC", priceUsd: 1, change24hPct: -2 }),
    };
    assert.equal(holdingsUsd(holdings, { SOL: 50, USDC: 1 }), 200);
    const change = holdingsChange24h(holdings, quotes);
    // 100 * 10% + 100 * -2% = 8, / 200 = 4
    assert.equal(change, 4);
    assert.equal(holdingsChange24h(holdings, { SOL: quote({ symbol: "SOL", priceUsd: 50 }) }), null);
  });
});

describe("audit M5: cap checks never use the built-in fallback SOL price", () => {
  const NOW = 1_000_000_000_000;
  const liveAt = (updatedAt: number) => ({ live: true, updatedAt, tokens: { SOL: quote({ symbol: "SOL", priceUsd: 180 }) } });

  it("capSolPriceUsd returns only a live SOL price", () => {
    assert.equal(capSolPriceUsd(fallbackMarketSnapshot(NOW), NOW), null);
    assert.equal(capSolPriceUsd(liveAt(NOW), NOW), 180);
    // Server snapshot that is live for other tokens but filled SOL from the static table.
    assert.equal(capSolPriceUsd({ live: true, updatedAt: NOW, tokens: { SOL: quote({ symbol: "SOL", priceUsd: 73.21, source: "fallback" }) } }, NOW), null);
    assert.equal(capSolPriceUsd({ live: false, updatedAt: NOW, tokens: { SOL: quote({ symbol: "SOL", priceUsd: 180 }) } }, NOW), null);
    assert.equal(capSolPriceUsd({ live: true, updatedAt: NOW, tokens: { SOL: quote({ symbol: "SOL", priceUsd: 0 }) } }, NOW), null);
    assert.equal(capSolPriceUsd({ live: true, updatedAt: NOW, tokens: {} }, NOW), null);
    assert.equal(capSolPriceUsd(null, NOW), null);
  });

  it("claim-link M3: a stale, future, or unstamped snapshot prices no cap check", () => {
    assert.equal(CAP_PRICE_MAX_AGE_MS, 120_000);
    assert.equal(capSolPriceUsd(liveAt(NOW - 120_000), NOW), 180); // exactly 120 s old still counts
    assert.equal(capSolPriceUsd(liveAt(NOW - 120_001), NOW), null);
    assert.equal(capSolPriceUsd(liveAt(NOW - 3_600_000), NOW), null); // a failed client fetch kept it an hour
    assert.equal(capSolPriceUsd(liveAt(NOW + 30_000), NOW), 180); // clock skew slack
    assert.equal(capSolPriceUsd(liveAt(NOW + 30_001), NOW), null);
    assert.equal(capSolPriceUsd(liveAt(Number.NaN), NOW), null);
    assert.equal(capSolPriceUsd({ ...liveAt(NOW), updatedAt: undefined as unknown as number }, NOW), null);
    assert.equal(capPriceFresh(NOW - 120_000, NOW), true);
    assert.equal(capPriceFresh(NOW - 120_001, NOW), false);
    // The choke point is shared deliberately: a stale snapshot also refuses a token-priced swap
    // and a USDC claim link, not just the claim path that prompted the fix.
    const stale = capSolPriceUsd(liveAt(NOW - 121_000), NOW);
    assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: 1_000_000n, solPriceUsd: stale, mainnetEnabled: true }).ok, false);
    assert.equal(swapCapCheck({ inputMint: USDC_MINT, outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", inAmount: "1000000", outAmount: "4", feeRaw: 0n, feeSide: null, swapUsdValue: 1, solPriceUsd: stale, simulatedOutflowLamports: 0, inputUsdPrice: 1, inputDecimals: 6 }).ok, false);
  });

  it("a USDC claim link and a token-priced swap refuse on the fallback snapshot", () => {
    const price = capSolPriceUsd(fallbackMarketSnapshot(1));
    const claim = checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: 1_000_000n, solPriceUsd: price, mainnetEnabled: true });
    assert.equal(claim.ok, false);
    assert.match(claim.ok ? "" : claim.reason, /Can't get the SOL price right now/);
    const swap = swapCapCheck({ inputMint: USDC_MINT, outputMint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", inAmount: "1000000", outAmount: "4", feeRaw: 0n, feeSide: null, swapUsdValue: 1, solPriceUsd: price, simulatedOutflowLamports: 0, inputUsdPrice: 1, inputDecimals: 6 });
    assert.equal(swap.ok, false);
    assert.match(swap.ok ? "" : swap.reason, /price right now/);
    // SOL-denominated checks don't need a price and still work.
    const sol = swapCapCheck({ inputMint: WSOL_MINT, outputMint: USDC_MINT, inAmount: "100000000", outAmount: "1", feeRaw: 0n, feeSide: null, swapUsdValue: null, solPriceUsd: price, simulatedOutflowLamports: 0 });
    assert.equal(sol.ok, true);
  });
});
