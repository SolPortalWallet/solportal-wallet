// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkedMintTicks, exploreDisplayName, exploreIssuerLabel, exploreTokenCheckHref, headlineCoinAllowed, headlineCoins, marketHeat, shortMint, staleDataLabel } from "./explore-presentation.ts";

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
  it("astrolabe Market Heat is real feed math, dash state when feed is empty", () => {
    const coins = [
      { mint: USDC, symbol: "A", name: "A", change24hPct: 1.5 },
      { mint: "So11111111111111111111111111111111111111112", symbol: "B", name: "B", change24hPct: -2 },
      { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "C", name: "C", change24hPct: 0.1 },
      { mint: "bad", symbol: "D", name: "D", change24hPct: 9 },
      { mint: USDC, symbol: "A2", name: "A2", change24hPct: null },
    ];
    assert.deepEqual(marketHeat(coins), { pct: 67, up: 2, total: 3 });
    assert.equal(marketHeat([]), null);
    assert.equal(marketHeat([{ mint: USDC, change24hPct: null }]), null);
    assert.equal(marketHeat([{ mint: USDC, change24hPct: Number.NaN }]), null);
  });
  it("astrolabe inner ticks light only for exact mints the feed actually checked", () => {
    const feed = [
      { mint: USDC, safetyState: "checked" as const },
      { mint: "So11111111111111111111111111111111111111112", safetyState: "not-checked" as const },
      { mint: "bad", safetyState: "checked" as const },
      { mint: USDC, safetyState: "not-checked" as const },
    ];
    assert.deepEqual(checkedMintTicks(feed), { checked: 1, total: 2, litTicks: 15, ticks: 30 });
    assert.deepEqual(checkedMintTicks([]), { checked: 0, total: 0, litTicks: 0, ticks: 30 });
  });
  it("astrolabe hero keeps search, honesty lines, glow motion guard, no sparkline or star", () => {
    const view = read("../../components/vela/explore-view.tsx");
    const dial = read("../../components/vela/explore-astrolabe.tsx");
    const markets = read("../../components/vela/explore-markets.tsx");
    const css = read("../../styles.css");
    assert.match(view, /Search apps or type URL/);
    assert.match(view, /ExploreAstrolabe/);
    assert.match(dial, /MARKET HEAT/);
    assert.match(dial, /ecosystem-solomon\.svg/);
    assert.match(dial, /FREE SCAN/);
    assert.doesNotMatch(dial, /Sparkline|★|☆/);
    assert.match(markets, /Jupiter verified · not a safety verdict/);
    assert.match(markets, /Exact mint · check first/);
    assert.match(css, /astrolabe-glow/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.astrolabe-glow/);
  });
});
