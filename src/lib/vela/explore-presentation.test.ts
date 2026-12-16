// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { exploreDisplayName, exploreTokenCheckHref, headlineCoinAllowed, headlineCoins, shortMint, staleDataLabel } from "./explore-presentation.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("Explore presentation", () => {
  it("keeps obvious profanity out of headlines, including spaced and leet forms", () => {
    for (const coin of [
      { symbol: "FUCK", name: "Coin" }, { symbol: "X", name: "f u c k coin" },
      { symbol: "SH1T", name: "Coin" }, { symbol: "X", name: "BigCock" },
    ]) assert.equal(headlineCoinAllowed(coin), false, JSON.stringify(coin));
  });
  it("does not punish innocent substrings and filters before slicing", () => {
    assert.equal(headlineCoinAllowed({ symbol: "SCUN", name: "Scunthorpe" }), true);
    assert.equal(headlineCoinAllowed({ symbol: "CLASS", name: "Classic" }), true);
    assert.deepEqual(headlineCoins([{symbol:"FUCK",name:"x"},{symbol:"SOL",name:"Solana"}]).map(c=>c.symbol), ["SOL"]);
  });
  it("Token Check and short mint require the exact validated mint", () => {
    assert.equal(exploreTokenCheckHref(USDC), `/token-check?address=${USDC}`);
    assert.equal(exploreTokenCheckHref("USDC"), null);
    assert.equal(exploreTokenCheckHref(` ${USDC}`), null);
    assert.equal(shortMint(USDC), "EPjF…Dt1v");
  });
  it("ANT issuer label is exact-mint only", () => {
    assert.equal(exploreDisplayName({mint:"ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe",name:"Anthropic - Backpack Securities"}), "Anthropic — Backpack");
    assert.equal(exploreDisplayName({mint:USDC,name:"Anthropic"}), "Anthropic");
  });
  it("stale labels never invent freshness", () => {
    assert.equal(staleDataLabel(true, 0, 30*60_000), "Stale · 30m old");
    assert.equal(staleDataLabel(false, 0, 30*60_000), null);
    assert.equal(staleDataLabel(true, null, 1), null);
    assert.equal(staleDataLabel(true, 2, 1), null);
  });
  it("page order and claims stay pinned", () => {
    const view = read("../../components/vela/explore-view.tsx");
    const banners = read("../../components/vela/explore-banners.tsx");
    const markets = read("../../components/vela/explore-markets.tsx");
    assert.ok(view.indexOf("<LearnCard") < view.indexOf("<NewsSection"), "News last");
    assert.doesNotMatch(banners.slice(banners.indexOf("function useBanners"), banners.indexOf("/** Home banners")), /Buy SOL from|setMore\("buy"\)/);
    assert.match(markets, /Jupiter verified/);
    assert.doesNotMatch(markets, /sortMemeCoins\(feed\.coins, "trending"\)/);
    assert.match(view, /useMainnetHoldings/);
  });
});
