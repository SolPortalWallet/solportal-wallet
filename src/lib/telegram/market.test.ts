// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  JETTON_READ_ONLY_COPY,
  USDT_SHEET_COPY,
  jettonSheetCopy,
  TELEGRAM_MARKET_DEFAULT,
  searchTelegramMarket,
  sortTelegramMarket,
  telegramMarketAction,
  telegramMarketCoins,
  telegramMarketStatus,
  telegramMarketUrl,
  TON_HOME_MARKET_LIMIT,
  tonHomeMarketRows,
} from "./market.ts";
import { moreRouteAllowed, telegramVisibility, tonWalletState, visibleTab } from "./mode.ts";
import { ALL_NETWORK, ALL_NETWORK_PARTS, PINNED_NETWORKS } from "@/lib/vela/market-networks";
import type { MarketCoin } from "@/lib/vela/market-coins";

function coin(over: Partial<MarketCoin>): MarketCoin {
  return {
    id: "ton:x", network: "ton", address: "EQx", symbol: "X", name: "X token", image: null, decimals: 9,
    verified: false, priceUsd: 1, change1hPct: null, change24hPct: 2, volume1hUsd: null, volume24hUsd: 10,
    marketCapUsd: null, txns1h: null, txns24h: 5, xchainTarget: "ton.x", native: false, rank: 1, ...over,
  };
}
const ton = coin({ id: "ton:native:TON", address: null, symbol: "TON", name: "Toncoin", native: true, rank: 500, txns24h: null });
const usdtTon = coin({ id: "ton:equsdt", address: "EQusdt", symbol: "USDT", name: "Tether" });
const mixed = [
  usdtTon, ton,
  coin({ network: "eth", address: "0x1", symbol: "USDT" }),
  coin({ network: "bsc", address: "0x2" }), coin({ network: "base", address: "0x3" }),
  coin({ network: "btc", address: null, native: true, symbol: "BTC" }),
  coin({ network: "abstract", address: "0x4" }),
  coin({ network: "sol", address: "Mint1", symbol: "SOLX" }),
  coin({ address: null, symbol: "GHOST" }),
  coin({ id: "ton:dup", address: "equsdt", symbol: "FAKE" }),
];

describe("telegram market", () => {
  it("defaults to TON, is a Telegram tab, and never asks the feed for all networks", () => {
    assert.equal(TELEGRAM_MARKET_DEFAULT, "ton");
    assert.deepEqual([...telegramVisibility(true).tabs], ["home", "market", "more"]);
    assert.equal(visibleTab("market", true), "market");
    assert.equal(visibleTab("explore", true), "home");
    assert.equal(telegramMarketUrl("ton", "trending"), "/api/telegram-ton-market?tab=trending");
    assert.equal(telegramMarketUrl("sol", "trending"), "/api/market-coins?network=sol&tab=trending");
    assert.ok(!telegramMarketUrl("sol", "top").includes("all"));
  });

  it("TON tab keeps only TON by network + contract, native first, cross-chain targets stripped", () => {
    const rows = telegramMarketCoins(mixed, "ton");
    assert.deepEqual(rows.map((c) => c.symbol), ["TON", "USDT"]);
    assert.ok(rows.every((c) => c.network === "ton" && c.xchainTarget === null));
  });

  it("Solana list is Solana only and only opens in Telegram, under Assets", () => {
    assert.deepEqual(telegramMarketCoins(mixed, "sol").map((c) => c.address), ["Mint1"]);
    assert.equal(moreRouteAllowed("solana-market", true), true);
    assert.equal(moreRouteAllowed("solana-market", false), false);
    assert.equal(telegramVisibility(true).homeBanners, false);
  });

  it("jettons are read-only with plain copy; native TON goes Home; Solana opens the in-app swap", () => {
    assert.equal(telegramMarketAction(usdtTon), "read-only");
    assert.match(JETTON_READ_ONLY_COPY, /Prices only for this token/);
    assert.equal(jettonSheetCopy(coin({ address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", symbol: "USDT" })), USDT_SHEET_COPY);
    assert.match(USDT_SHEET_COPY, /balance and sending are on Home/);
    assert.match(USDT_SHEET_COPY, /SOL → USDT/);
    assert.equal(jettonSheetCopy(usdtTon), JETTON_READ_ONLY_COPY); // copycat symbol, wrong contract
    assert.doesNotMatch(JETTON_READ_ONLY_COPY, /doesn't hold or swap TON tokens/);
    assert.equal(telegramMarketAction(ton), "ton-home");
    assert.equal(telegramMarketAction(coin({ network: "sol", address: "Mint1" })), "solana-swap");
    assert.equal(telegramMarketAction(coin({ network: "eth", address: "0x1" })), "none");
  });

  it("locked and private-key wallets still read public prices; native tap lands on TON Home's own states", () => {
    for (const kind of ["ok", "locked", "no-phrase"] as const) {
      assert.ok(tonWalletState(kind));
      assert.equal(telegramMarketCoins(mixed, "ton").length, 2);
      assert.equal(telegramMarketAction(ton), "ton-home");
    }
  });

  it("search is local and contract-exact; sort keeps native TON pinned", () => {
    const rows = telegramMarketCoins(mixed, "ton");
    assert.deepEqual(searchTelegramMarket(rows, "tether").map((c) => c.symbol), ["USDT"]);
    assert.deepEqual(searchTelegramMarket(rows, "EQusdt").map((c) => c.symbol), ["USDT"]);
    assert.equal(sortTelegramMarket(rows, "ton", "volume", "24h")[0]!.symbol, "TON");
  });

  it("stale and unavailable feeds are said out loud, sources credited", () => {
    assert.match(telegramMarketStatus({ stale: true, sources: ["geckoterminal"] }), /out of date.*GeckoTerminal/);
    assert.match(telegramMarketStatus({ unavailable: true }), /unavailable/);
    assert.match(telegramMarketStatus(null), /unavailable/);
    assert.match(telegramMarketStatus({ sources: ["dexscreener"] }), /DexScreener/);
  });

  it("web Market unchanged: all tabs, pinned network order and All-networks default parts", () => {
    assert.deepEqual([...telegramVisibility(false).tabs], ["home", "market", "swap", "explore", "more"]);
    assert.equal(ALL_NETWORK, "all");
    assert.deepEqual(PINNED_NETWORKS.map((n) => n.id), ["all", "sol", "eth", "bsc", "base", "btc", "ton"]);
    assert.deepEqual([...ALL_NETWORK_PARTS], ["sol", "eth", "bsc", "base", "ton", "btc"]);
  });

  it("Home market: few TON rows, native first, search filters the whole loaded list", () => {
    const many = [
      ...mixed,
      ...Array.from({ length: 12 }, (_, i) => coin({ id: `ton:eq${i}`, address: `EQ${i}`, symbol: `T${i}`, name: `Token ${i}`, rank: i + 2 })),
      coin({ id: "ton:eqdeep", address: "EQdeep", symbol: "DEEP", name: "Deep token", rank: 99 }),
    ];
    const home = tonHomeMarketRows(many, "");
    assert.equal(home.length, TON_HOME_MARKET_LIMIT);
    assert.equal(home[0]!.symbol, "TON");
    assert.ok(home.every((c) => c.network === "ton" && c.xchainTarget === null));
    // Past the Home limit, still found by name and exact contract; other chains never.
    assert.deepEqual(tonHomeMarketRows(many, "deep").map((c) => c.symbol), ["DEEP"]);
    assert.deepEqual(tonHomeMarketRows(many, "EQdeep").map((c) => c.symbol), ["DEEP"]);
    assert.deepEqual(tonHomeMarketRows(many, "BTC"), []);
    assert.deepEqual(tonHomeMarketRows(many, "SOLX"), []);
    assert.ok(tonHomeMarketRows(many, "token").length <= 20);
  });

  it("TON front page: gold primary actions; Solana tools and Recovery only in More", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const banners = readFileSync(new URL("../../components/vela/explore-banners.tsx", import.meta.url), "utf8");
    // Three primary actions, compact USDT Send, the mapped NOT/DOGS Trade and the verified-Telegram Trade entry use the local gold button.
    assert.equal(home.match(/<TonPrimaryButton[ >]/g)?.length, 6);
    assert.match(home, /verifiedLaunch \? \([\s\S]*?data-testid="ton-trade-entry"/);
    assert.match(home, /#e0b86a/);
    assert.match(home, /text-black/);
    assert.match(home, /focus-visible:outline-2/);
    assert.match(home, /<TonPrimaryButton compact.*data-testid="ton-usdt-send-entry"/);
    // Neither card is advertised on TON Home.
    assert.doesNotMatch(home, /Tools for Solana|ton-assets-entry/);
    assert.doesNotMatch(banners, /Your keys stay on your phone|ton-safety-banner|TON_SAFETY_BANNER/);
    // Features and destinations stay, in More.
    const page = readFileSync(new URL("../../components/vela/telegram-assets.tsx", import.meta.url), "utf8");
    assert.match(page, /title="Tools for Solana"/);
    assert.match(page, /art="sol-to-ton"/);
    assert.match(page, /art="swap"/);
    const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
    assert.match(more, /title="Tools for Solana"[^>]*onClick=\{\(\) => setMore\("assets"\)\}/);
    assert.match(more, /title="Recovery & security"[\s\S]*?onClick=\{\(\) => setMore\("security"\)\}/);
  });
});
