// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { exploreDisplayName, exploreIssuerLabel, exploreTokenCheckHref, headlineCoinAllowed, headlineCoins, shortMint, staleDataLabel } from "./explore-presentation.ts";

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
    const ant={mint:"ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe",name:"Anthropic - Backpack Securities"};
    assert.equal(exploreDisplayName(ant), "Backpack");
    assert.equal(exploreDisplayName(ant,"full"), "Backpack · Anthropic");
    assert.equal(exploreIssuerLabel(ant.mint), "Backpack");
    assert.equal(exploreIssuerLabel(USDC), null);
    const markets = read("../../components/vela/explore-markets.tsx");
    assert.match(markets, /<span className="shrink-0">\{issuer\}<\/span>/);
    assert.match(markets, /<span className="min-w-0 truncate">\{cap\}<\/span>/);
    for (const mode of ["compact","full"] as const) {
      assert.equal(exploreDisplayName({mint:USDC,name:"Anthropic - Backpack Securities"},mode), "Anthropic - Backpack Securities");
      assert.equal(exploreDisplayName({mint:USDC,name:"USD Coin"},mode), "USD Coin");
    }
  });
  it("Explore rows carry no graphs (Joe 2026-12-30); coin detail chart stays", () => {
    const markets = read("../../components/vela/explore-markets.tsx");
    assert.doesNotMatch(markets, /Sparkline|spark-store/, "no row graph render or data fetch on Explore (Hot Markets + Explore Markets, Practice twin shares this component)");
    assert.match(markets, /ChangeText/, "price and % change still tell the row story");
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /[Cc]hart/, "full chart stays on the coin detail page");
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
