// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { astrolabeMarkers, checkedMintTicks, exploreDisplayName, exploreIssuerLabel, exploreTokenCheckHref, headlineCoinAllowed, headlineCoins, marketHeat, marketHeatMood, shortMint, staleDataLabel } from "./explore-presentation.ts";
import { mergeNewsSnapshot, parseJupiterTrending } from "./social.ts";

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
    // Joe 2027-01-02: no Recents on Explore, Learn below News.
    assert.doesNotMatch(view, /Recents/);
    const discoverAt = view.indexOf("<Discover");
    const newsAt = view.indexOf("<NewsSection");
    const learnAt = view.indexOf("<LearnCard");
    assert.ok(discoverAt >= 0 && newsAt > discoverAt, "News after Discover");
    assert.ok(learnAt > newsAt, "Learn below News");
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
    assert.match(dial, /explore-solomon-magnifier\.svg/);
    assert.match(dial, /X-ray any wallet — free/);
    assert.doesNotMatch(dial, /Sparkline|★|☆/);
    assert.match(markets, /Jupiter verified · not a safety verdict/);
    assert.match(markets, /Exact mint · check first/);
    assert.match(css, /astrolabe-glow/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.astrolabe-glow/);
  });
  it("astrolabe markers are exact-mint logos, hottest furthest out, copycats borrow nothing", () => {
    const SOL = "So11111111111111111111111111111111111111112";
    const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const coins = [
      { mint: SOL, symbol: "SOL", image: "https://cdn.example/sol.png" },
      { mint: USDC, symbol: "USDC", image: "https://cdn.example/usdc.png" },
      // Copycat wears the SOL symbol on a different mint with no logo of its own:
      // it must fall back to its initial, never borrow SOL's logo by symbol.
      { mint: USDT, symbol: "SOL", image: null },
      { mint: BONK, symbol: "BONK", image: "javascript:alert(1)" },
      { mint: SOL, symbol: "SOL2", image: "https://cdn.example/dupe.png" },
      { mint: "bad", symbol: "BAD", image: "https://cdn.example/bad.png" },
    ];
    const markers = astrolabeMarkers(coins);
    assert.deepEqual(markers.map((m) => m.mint), [SOL, USDC, USDT, BONK], "exact mints only, deduped, feed rank order kept");
    assert.equal(markers[0]?.image, `/api/image?u=${encodeURIComponent("https://cdn.example/sol.png")}`, "logo rides the same-origin image proxy (CSP img-src self)");
    assert.equal(markers[2]?.image, null, "copycat symbol never borrows a logo");
    assert.equal(markers[2]?.initial, "S", "clean initial medallion fallback");
    assert.equal(markers[3]?.image, null, "non-https logo refused, fallback initial");
    assert.equal(markers[3]?.initial, "B");
    const radii = markers.map((m) => m.radius);
    assert.ok(radii.every((r, i) => i === 0 || r < radii[i - 1]!), `hottest furthest, cooler closer in: ${radii}`);
    assert.equal(astrolabeMarkers(coins.slice(0, 1))[0]?.radius, radii[0], "a lone hottest coin sits outermost");
    assert.ok(astrolabeMarkers(Array.from({ length: 15 }, (_, i) => ({ mint: [SOL, USDC, USDT, BONK][i % 4]!, symbol: "X", image: null }))).length <= 8, "marker count capped so logos stay legible, never overlapping");
  });
  it("Market Heat fills from the real Jupiter payload shape (stats24h.priceChange + icon)", () => {
    // Live shape checked 2026-12-30 against api.jup.ag/tokens/v2/toptrending/1h:
    // stats24h.priceChange is a numeric percent, icon is an https logo URL.
    const live = (id: string, symbol: string, priceChange: number) => ({
      id, symbol, name: symbol, decimals: 6, isVerified: true, usdPrice: 1,
      icon: `https://static.datapi.jup.ag/token-icons/${symbol.toLowerCase()}`,
      audit: { topHoldersPercentage: 12.7, devMints: 1 },
      stats1h: { priceChange: 0.5 }, stats24h: { priceChange, buyVolume: 10, sellVolume: 9 },
    });
    const rows = parseJupiterTrending([
      live(USDC, "USDC", 1.19),
      live("So11111111111111111111111111111111111111112", "SOL", -0.49),
      live("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "USDT", 0.21),
    ]);
    assert.deepEqual(rows.map((r) => r.change24hPct), [1.19, -0.49, 0.21]);
    assert.ok(rows.every((r) => r.image?.startsWith("https://static.datapi.jup.ag/")), "logo URL rides the exact-mint row");
    assert.deepEqual(marketHeat(rows), { pct: 67, up: 2, total: 3 }, "heat fills, no dash, from live-shaped data");
  });
  it("an empty trending leg never wipes the last-good hot coins inside expiry", () => {
    const t = 1_000_000_000;
    const coin = { mint: USDC, symbol: "USDC", name: "USD Coin", priceUsd: 1, change24hPct: 1, image: null, decimals: 6 };
    const previous = { headlines: [], trending: [coin], updatedAt: t, headlinesUpdatedAt: t, trendingUpdatedAt: t, trendingStale: false };
    const incoming = { headlines: [], trending: [], updatedAt: t + 60_000, headlinesUpdatedAt: t + 60_000, trendingUpdatedAt: null, trendingStale: false };
    const merged = mergeNewsSnapshot(incoming, previous, t + 60_000);
    assert.deepEqual(merged.trending, [coin], "last-good hot coins survive an empty leg");
    assert.equal(merged.trendingUpdatedAt, t, "age stays honest, never reset");
    assert.equal(merged.trendingStale, true);
    const expired = mergeNewsSnapshot(incoming, previous, t + 61 * 60_000);
    assert.deepEqual(expired.trending, [], "past hard expiry the dash is honest");
    const fresh = mergeNewsSnapshot({ ...incoming, trending: [{ ...coin, symbol: "NEW" }], trendingUpdatedAt: t + 60_000 }, previous, t + 60_000);
    assert.equal(fresh.trending[0]?.symbol, "NEW", "a real fresh leg always wins");
    assert.equal(fresh.trendingStale, false);
  });
  it("astrolabe logo dial: smaller, layered glow + needle glint, reduced-motion static, Practice twin", () => {
    const view = read("../../components/vela/explore-view.tsx");
    const dial = read("../../components/vela/explore-astrolabe.tsx");
    const css = read("../../styles.css");
    assert.match(dial, /astrolabeMarkers\(hot\)/);
    assert.match(dial, /<image/, "real coin logos on the dial, not letters");
    assert.match(dial, /onError/, "broken logo falls back to the initial medallion");
    assert.match(dial, /max-w-\[268px\]/, "smaller dial so Explore breathes (was 330px)");
    assert.doesNotMatch(dial, /max-w-\[330px\]/);
    assert.match(dial, /astrolabe-glow-halo/);
    assert.match(dial, /astrolabe-glint/);
    assert.match(dial, /Fuller gauge = hotter market/);
    assert.match(css, /@keyframes astrolabe-glow/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.astrolabe-glow[\s\S]*?animation: none/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.astrolabe-glint[\s\S]*?animation: none/);
    assert.match(view, /practice=\{practice\}/, "Practice twin shares the dial");
    assert.match(dial, /Practice, no real money/);
    assert.match(view, /searching \? null : \(\s*<ExploreAstrolabe/, "dial still hides while searching");
    assert.ok(view.indexOf("<TopBar") < view.indexOf("<ExploreAstrolabe"), "search sits compact under the header, above the dial");
    assert.match(view, /Search apps or type URL/);
    assert.match(view, /h-11/, "search tap target stays 44px even though compact");
  });

  it("Designer 3 final: centered header, no banners/Hot Markets, disconnected plaque, dragon X-ray button", () => {
    const view = read("../../components/vela/explore-view.tsx");
    const dial = read("../../components/vela/explore-astrolabe.tsx");
    assert.match(view, /text-center[\s\S]*?Solana discovery[\s\S]*?>Explore</, "centered Explore header");
    assert.doesNotMatch(view, /No\. 05|Chronometer|ExploreBanners|HotMarkets/, "no chronometer text, banners or Hot Markets on Explore");
    assert.match(view, /<ExploreMarkets/, "Explore Markets rows kept");
    assert.match(dial, /explore-solomon-magnifier\.svg/, "Solomon magnifying-glass center");
    assert.match(dial, /Fuller gauge = hotter market/);
    assert.doesNotMatch(dial, /-mt-5|FREE SCAN/, "plaque disconnected, FREE SCAN gone");
    assert.match(dial, /FREE WALLET HEALTH CHECK/);
    assert.match(dial, /X-ray any wallet — free/);
    assert.match(dial, /\/banners\/xray-dragon\.svg/, "skeleton-dragon art integrated in button");
    assert.match(dial, /astrolabe-bg-arcs/, "engraved background arcs around dial");
    const svg = read("../../../public/explore-solomon-magnifier.svg");
    const b64 = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/)?.[1] ?? "";
    assert.equal(createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex"), "9a0fa2aecbe5c6a19f3dea1cb2add17e6204b298c8652c368e70b445927cea99", "center art bytes pinned");
    assert.doesNotMatch(svg, /<script|href="http/, "wrapper inert");
  });

  it("Market Heat Design 1: flames hot, frost cold, mood scales with real pct", () => {
    assert.equal(marketHeatMood(null).mood, "unknown");
    assert.equal(marketHeatMood(93).mood, "hot");
    assert.equal(marketHeatMood(60).mood, "hot");
    assert.equal(marketHeatMood(50).mood, "mid");
    assert.equal(marketHeatMood(40).mood, "cold");
    assert.equal(marketHeatMood(13).mood, "cold");
    assert.ok(marketHeatMood(93).intensity > marketHeatMood(60).intensity, "hotter market, taller flames");
    assert.ok(marketHeatMood(13).intensity > marketHeatMood(40).intensity, "colder market, deeper frost");
    assert.equal(marketHeatMood(Number.NaN).mood, "unknown");
    const dial = read("../../components/vela/explore-astrolabe.tsx");
    const css = read("../../styles.css");
    assert.match(dial, /Fuller gauge = hotter market/);
    assert.doesNotMatch(dial, /Further from Solomon/);
    assert.match(dial, /marketHeatMood\(pct\)/);
    assert.match(dial, /heat-flames/, "engraved flames when hot");
    assert.match(dial, /heat-frost/, "frost ferns when cold");
    assert.match(dial, /data-heat-mood/, "mood is inspectable, decoration follows data");
    assert.doesNotMatch(dial, /93%|14 of 15/, "still numbers never hardcoded");
    assert.match(css, /@keyframes heat-flame-flicker/);
    assert.match(css, /prefers-reduced-motion: reduce\) \{[\s\S]*?\.heat-flames[\s\S]*?animation: none/);
  });
});
