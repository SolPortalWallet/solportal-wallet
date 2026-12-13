// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { filterMarketCoins, marketMintCheckHref, marketMintQuery } from "./market-search.ts";
import { ALL_NETWORK } from "./market-networks.ts";
import type { MarketCoin } from "./market-coins.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FAKE = "So11111111111111111111111111111111111111112";

function coin(partial: Partial<MarketCoin> & Pick<MarketCoin, "id" | "network" | "symbol">): MarketCoin {
  return {
    address: null, name: partial.symbol, image: null, decimals: 6, verified: false,
    priceUsd: 1, change1hPct: 0, change24hPct: 0, volume1hUsd: 0, volume24hUsd: 0,
    marketCapUsd: 0, txns1h: 0, txns24h: 0, xchainTarget: null, native: false, rank: 0,
    ...partial,
  };
}

const rows = [
  coin({ id: "a", network: "sol", symbol: "USDC", name: "USD Coin", address: USDC }),
  coin({ id: "b", network: "sol", symbol: "USDC", name: "USD Coin copy", address: FAKE }),
  coin({ id: "c", network: "eth", symbol: "PEPE", name: "Pepe", address: USDC }),
  coin({ id: "d", network: "sol", symbol: "BONK", name: "Bonk" }),
];

describe("filterMarketCoins", () => {
  it("empty or blank query keeps every loaded row", () => {
    assert.equal(filterMarketCoins(rows, "", ALL_NETWORK).length, 4);
    assert.equal(filterMarketCoins(rows, "   ", "sol").length, 4);
  });
  it("name and symbol match case-insensitively, loaded rows only", () => {
    assert.deepEqual(filterMarketCoins(rows, "bon", ALL_NETWORK).map((c) => c.id), ["d"]);
    assert.deepEqual(filterMarketCoins(rows, "USD COIN", ALL_NETWORK).map((c) => c.id), ["a", "b"]);
    assert.deepEqual(filterMarketCoins(rows, "nope", ALL_NETWORK), []);
  });
  it("a valid mint matches only the exact Solana row, never symbol or other chain", () => {
    assert.deepEqual(filterMarketCoins(rows, USDC, ALL_NETWORK).map((c) => c.id), ["a"]);
    assert.deepEqual(filterMarketCoins(rows, ` ${USDC} `, "sol").map((c) => c.id), ["a"]);
    // Case-flipped base58 is a different (here invalid-length-safe) string: never the row.
    assert.deepEqual(filterMarketCoins(rows, USDC.toLowerCase(), "sol").map((c) => c.id), []);
  });
  it("off Solana a pasted address is just text, no mint identity", () => {
    assert.equal(marketMintQuery(USDC, "eth"), null);
    assert.equal(marketMintCheckHref(USDC, "eth"), null);
  });
});

describe("marketMintCheckHref", () => {
  it("validated mint on All/Solana gets the exact Token Check link", () => {
    assert.equal(marketMintCheckHref(USDC, ALL_NETWORK), `/token-check?address=${USDC}`);
    assert.equal(marketMintCheckHref(` ${USDC} `, "sol"), `/token-check?address=${USDC}`);
  });
  it("symbols, junk, URLs and short strings get nothing", () => {
    for (const q of ["USDC", "", "0".repeat(44), `https://x.example/${USDC}`, USDC.slice(0, 20), `${USDC} extra`]) {
      assert.equal(marketMintCheckHref(q, "sol"), null, q);
    }
  });
});
