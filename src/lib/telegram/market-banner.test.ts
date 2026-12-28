// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { forgetProvenTonBalances, provenTonBalances, rememberProvenTonBalances, telegramMarketAction, tonMarketBannerCoin, tonMarketYourGramText, tradableJettonIdForCoin } from "./market.ts";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import type { MarketCoin } from "@/lib/vela/market-coins";

function coin(over: Partial<MarketCoin>): MarketCoin {
  return {
    id: "ton:x", network: "ton", address: "EQx", symbol: "X", name: "X token", image: null, decimals: 9,
    verified: false, priceUsd: 1, change1hPct: null, change24hPct: 2, volume1hUsd: null, volume24hUsd: 10,
    marketCapUsd: null, txns1h: null, txns24h: 5, xchainTarget: null, native: false, rank: 1, ...over,
  };
}
/** One real feed row for a pin, priced from its exact pinned pool. */
const pin = (i: number, change24hPct: number | null, over: Partial<MarketCoin> = {}) => {
  const e = TRADABLE_JETTONS[i]!;
  return coin({ id: `ton:${e.id}`, address: e.master, symbol: e.symbol, name: e.name, poolAddress: e.pool, change24hPct, ...over });
};
const fresh = { stale: false, unavailable: false };

describe("telegram market banner", () => {
  it("picks the largest 24h gain among priced pins, never a loser under the bull", () => {
    assert.equal(tonMarketBannerCoin([pin(1, 3), pin(2, 12.5), pin(3, -4)], fresh, "")?.symbol, TRADABLE_JETTONS[2]!.symbol);
    // Joe's phone 2026-12-13: a bigger loser never headlines the bull.
    assert.equal(tonMarketBannerCoin([pin(1, 3), pin(2, -18), pin(3, 4)], fresh, "")?.symbol, TRADABLE_JETTONS[3]!.symbol);
    assert.equal(tonMarketBannerCoin([pin(2, -2.4), pin(3, 1.9)], fresh, "")?.symbol, TRADABLE_JETTONS[3]!.symbol);
    // No gainer, no slide: all red, flat, and a gain that prints +0.0%
    // all leave the carousel to start at Jetton Check.
    assert.equal(tonMarketBannerCoin([pin(1, -0.1), pin(2, -18), pin(3, -4)], fresh, ""), null);
    assert.equal(tonMarketBannerCoin([pin(2, 0), pin(1, 0)], fresh, ""), null);
    assert.equal(tonMarketBannerCoin([pin(1, 0.04), pin(2, -1)], fresh, ""), null);
    assert.equal(tonMarketBannerCoin([pin(1, 0.05)], fresh, "")?.symbol, TRADABLE_JETTONS[1]!.symbol, "prints +0.1%, a real shown gain");
    // Identity and numbers are the row's own: table name, pinned-pool price.
    const best = tonMarketBannerCoin([pin(1, 9, { name: "Renamed", priceUsd: 0.002 })], fresh, "")!;
    assert.equal(best.name, TRADABLE_JETTONS[1]!.name);
    assert.equal(best.priceUsd, 0.002);
    assert.equal(tradableJettonIdForCoin(best), TRADABLE_JETTONS[1]!.id);
    assert.equal(telegramMarketAction(best), "read-only", "the row's own coin-screen tap");
  });

  it("ties keep pinned-table order whatever order the feed arrived in", () => {
    const feed = [pin(4, -9), pin(2, 7), pin(3, 7)];
    assert.equal(tonMarketBannerCoin(feed, fresh, "")?.symbol, TRADABLE_JETTONS[2]!.symbol);
    assert.equal(tonMarketBannerCoin([...feed].reverse(), fresh, "")?.symbol, TRADABLE_JETTONS[2]!.symbol);
  });

  it("copycats, unpinned, wrong-pool, GRAM and broken numbers can never be the banner", () => {
    const copycat = coin({ address: "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j", symbol: "NOT", change24hPct: 999 });
    const native = coin({ address: null, symbol: "GRAM", native: true, change24hPct: 500 });
    const wrongPool = pin(3, 400, { poolAddress: TRADABLE_JETTONS[2]!.pool });
    const sol = coin({ network: "sol", address: "Mint1", symbol: "SOLX", change24hPct: 300 });
    assert.equal(tonMarketBannerCoin([copycat, native, wrongPool, sol, pin(1, 2)], fresh, "")?.symbol, TRADABLE_JETTONS[1]!.symbol);
    for (const bad of [
      pin(1, null), pin(1, Number.NaN), pin(1, Number.POSITIVE_INFINITY),
      pin(1, 5, { priceUsd: null }), pin(1, 5, { priceUsd: 0 }), pin(1, 5, { priceUsd: -1 }),
    ]) assert.equal(tonMarketBannerCoin([bad], fresh, ""), null);
    assert.equal(tonMarketBannerCoin([], fresh, ""), null);
  });

  it("searching, stale, unavailable and no feed get no banner", () => {
    const feed = [pin(1, 9)];
    assert.equal(tonMarketBannerCoin(feed, fresh, "fish"), null);
    assert.equal(tonMarketBannerCoin(feed, fresh, "  fish  "), null);
    assert.ok(tonMarketBannerCoin(feed, fresh, "   "), "blank search is not a search");
    assert.equal(tonMarketBannerCoin(feed, { stale: true }, ""), null);
    assert.equal(tonMarketBannerCoin(feed, { unavailable: true }, ""), null);
    assert.equal(tonMarketBannerCoin(feed, null, ""), null);
  });

  it("UI: TON tab only, existing art and feed, row tap, no sponsor, no LIVE, no new read", () => {
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    const banner = ui.slice(ui.indexOf("function TonMarketBanner"), ui.indexOf("export function TelegramMarketView"));
    assert.match(banner, /\/banners\/market\.webp/);
    assert.match(banner, /TOP GAINER · 24H/);
    assert.doesNotMatch(banner, /TOP MOVER/);
    assert.match(banner, /TON MARKET/);
    assert.match(banner, /telegramPriceText\(coin\.priceUsd\)/);
    assert.match(banner, /telegramCoinLogo\(coin\)/);
    assert.match(banner, /truncate/);
    assert.doesNotMatch(banner, /Sponsored|LIVE|fetch\(|localStorage|sessionStorage|setInterval|setTimeout/);
    // Wired once, TON only, from the loaded feed, and the tap is open() itself.
    assert.match(ui, /network === "ton" \? tonMarketBannerCoin\(feed\?\.coins \?\? \[\], feed, query\) : null/);
    assert.match(ui, /<TonMarketBanner coin=\{banner\} onOpen=\{\(\) => open\(banner\)\} balance=\{tonMarketBalanceText\(banner, proven\)\} \/>/);
    assert.equal(ui.match(/<TonMarketBanner /g)?.length, 1, "not on Home, not on Solana");
    // No gainer means no slide, not a blank one: the conditional spread
    // is first and Jetton Check is the next slide, so it leads.
    assert.match(ui, /\.\.\.\(banner \? \[\{ id: "top-gainer"[\s\S]*?\] : \[\]\),\s*\{ id: "jetton-check"/);
    assert.match(ui, /network === "ton" \? <TonMarketDivider \/> : null/);
    // The picker itself reads nothing: no fetch, storage or timer in its body.
    const lib = readFileSync(new URL("./market.ts", import.meta.url), "utf8");
    const picker = lib.slice(lib.indexOf("export function tonMarketBannerCoin"), lib.indexOf("TON_HOME_MARKET_LIMIT"));
    assert.doesNotMatch(picker, /fetch\(|localStorage|sessionStorage|setInterval|setTimeout|Date\.now/);
  });

  it("YOUR GRAM chip: proven actual amount only, never the price or a fake zero", () => {
    forgetProvenTonBalances();
    // Market-first: Home proved nothing, so no chip at all.
    assert.equal(tonMarketYourGramText(provenTonBalances("A", true)?.gramBalance), null);
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: "12.3400" });
    assert.equal(tonMarketYourGramText(provenTonBalances("A", true)?.gramBalance), "12.34");
    // Another wallet never sees it; a lock clears it for good.
    assert.equal(tonMarketYourGramText(provenTonBalances("B", true)?.gramBalance), null);
    assert.equal(tonMarketYourGramText(provenTonBalances("A", false)?.gramBalance), null);
    assert.equal(tonMarketYourGramText(provenTonBalances("A", true)?.gramBalance), null);
    // A proven zero is real and shows 0; unknown and junk hide the chip.
    rememberProvenTonBalances({ wallet: "A", unlocked: true, gramBalance: "0" });
    assert.equal(tonMarketYourGramText(provenTonBalances("A", true)?.gramBalance), "0");
    forgetProvenTonBalances();
    for (const bad of [null, undefined, "", "junk", "-1", "1e3", "$0.7783", "1.1234567890", "1234567890123", " 1", "1."])
      assert.equal(tonMarketYourGramText(bad), null, String(bad));
    // Exact digits, string only: commas in, padding zeros out, no float rounding.
    assert.equal(tonMarketYourGramText("0.000000001"), "0.000000001");
    assert.equal(tonMarketYourGramText("1800538.191782789"), "1,800,538.191782789");
    assert.equal(tonMarketYourGramText("0007.500"), "7.5");
    assert.equal(tonMarketYourGramText("0.000"), "0");
  });

  it("UI: no generic clock, bold compact header, swipeable real slides, search below the divider", () => {
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(ui, /IconTile art="activity"|BarChart3|GRAM plus every coin/);
    assert.match(ui, /data-testid="ton-market-header"/);
    assert.match(ui, /font-black tracking-\[0\.08em\][^>]*>MARKET</);
    assert.match(ui, /TON COINS · CHARTS · BUY\/SELL/);
    assert.match(ui, /tonMarketYourGramText\(proven\?\.gramBalance\)/);
    assert.match(ui, />YOUR GRAM</);
    assert.doesNotMatch(ui, /tonMarketGramCoin/);
    assert.match(ui, /data-testid="ton-market-gram-chip"/);
    // Header finished with the chip shown or hidden: engraved Market art under a dark overlay, never the
    // cut-off portal arches that left stray vertical lines on iPhone, and
    // the chip still renders only for a proven amount (no fake 0).
    const header = ui.slice(ui.indexOf('data-testid="ton-market-header"'), ui.indexOf('network === "sol" ?'));
    assert.match(header, /\/banners\/market\.webp[\s\S]*linear-gradient\(90deg,rgba\(10,8,5,0\.97\)/);
    assert.doesNotMatch(header, /rounded-t-full|-top-6/);
    assert.match(header, /yourGram !== null \? \(/);
    // Carousel: manual snap swipe, dots, reduced motion, no auto-advance/storage/tracking.
    const carousel = ui.slice(ui.indexOf("function TonMarketCarousel"), ui.indexOf("function TonMarketDivider"));
    assert.match(carousel, /snap-x snap-mandatory/);
    assert.match(carousel, /prefers-reduced-motion: reduce/);
    assert.doesNotMatch(carousel, /setInterval|setTimeout|localStorage|sessionStorage|fetch\(/);
    // Real slides and destinations only; SOL slide unlocked-only, back to Market.
    assert.match(ui, /jetton-check-card\.svg" kicker="JETTON CHECK" title="Check before you buy".*assign\("\/jetton-check"\)/);
    assert.match(ui, /ton-xray-card\.svg" kicker="TON X-RAY"/);
    assert.match(ui, /net\.unlocked \? \[\{ id: "sol-to-gram"/);
    assert.match(ui, /openXchain\(destinationForTarget\("ton\.ton"\), "market"\)/);
    assert.doesNotMatch(ui.slice(ui.indexOf("ton-market-carousel") - 200, ui.indexOf("TonMarketDivider />")), /Sponsored|audited|risk-free/);
    // Joe, 2026-12-13: header, banners/dots, TON MARKET divider, then
    // the search pill, then the list. Carousel and divider no longer
    // hide while typing or loading, so the pill under them never
    // disappears or jumps; the Top gainer slide alone drops out at the
    // same height (picker above). TON tab only; Solana keeps its pill
    // under its tabs, and it is the same one input either way.
    // Telegram twin (Joe-approved 2026-12-27): the Solomon MARKET banner
    // sits above the carousel on the TON tab; carousel, divider, search
    // and list keep their order below it.
    assert.match(ui, /network === "ton" \? \(\s*<>\s*<div className="px-5 pt-3"><TelegramTwinBanner title="MARKET"/);
    assert.equal(ui.match(/<TonMarketCarousel /g)?.length, 1);
    const view = ui.slice(ui.indexOf('data-testid={`telegram-market-${network}`}'), ui.indexOf("function JettonSheet"));
    const order = ['data-testid="ton-market-header"', '<TelegramTwinBanner title="MARKET"', "<TonMarketCarousel", "<TonMarketDivider />", 'network === "ton" ? searchBar', 'aria-label={network === "ton" ? "TON tokens"'];
    for (let i = 1; i < order.length; i++)
      assert.ok(view.indexOf(order[i - 1]!) >= 0 && view.indexOf(order[i - 1]!) < view.indexOf(order[i]!), `${order[i - 1]} before ${order[i]}`);
    assert.doesNotMatch(view, /!query\.trim\(\)[^\n]*(TonMarketCarousel|TonMarketDivider)/);
    assert.match(view, /network === "sol" \? searchBar : null/);
    assert.equal(ui.match(/placeholder=\{network === "ton" \? "Search coins, or paste a contract"/g)?.length, 1, "one Market search input, contract paste intact");
    assert.match(ui, /aria-label="Clear search"[^\n]*onClick=\{\(\) => setQuery\(""\)\}/);
  });
});
