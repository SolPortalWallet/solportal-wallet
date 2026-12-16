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
  pinnedHoldingText,
  telegramCoinLogo,
  TON_USDT_LOGO,
  TON_VOLYA_LOGO,
  TON_NATIVE_LOGO,
  tradableJettonIdForCoin,
  unpinnedJettonCheckAddress,
} from "./market.ts";
import { MARKET_JETTONS, TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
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
const TON_SYMBOLS = ["GRAM", "USDT", "NOT", "DOGS", "FISH", "UTYA", "DUREV", "Mittens", "Yoda", "MAJOR", "STORM", "PX", "VOLYA"];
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

  it("TON tab is GRAM plus the twelve tradable pins ONLY; copycats and dead ends dropped", () => {
    const rows = telegramMarketCoins(mixed, "ton");
    assert.deepEqual(rows.map((c) => c.symbol), TON_SYMBOLS);
    assert.equal(rows[0]!.native, true); assert.equal(rows[0]!.address, null);
    assert.deepEqual(rows.slice(1).map((c) => c.address), MARKET_JETTONS.map((e) => e.master));
    assert.ok(!rows.some((c) => c.address === "EQusdt"), "copycat USDT is not a row at all");
    assert.ok(rows.every((c) => c.network === "ton" && c.xchainTarget === null));
    // Every token row trades by identity; GRAM gets its own coin screen, never a dead end.
    assert.ok(rows.slice(1).every((c) => tradableJettonIdForCoin(c) !== null));
    assert.equal(telegramMarketAction(rows[0]!), "ton-gram");
  });

  it("Solana list is Solana only and only opens in Telegram, under Assets", () => {
    assert.deepEqual(telegramMarketCoins(mixed, "sol").map((c) => c.address), ["Mint1"]);
    assert.equal(moreRouteAllowed("solana-market", true), true);
    assert.equal(moreRouteAllowed("solana-market", false), false);
    assert.equal(telegramVisibility(true).homeBanners, false);
  });

  it("unpinned copy is plain; native GRAM opens its coin screen; Solana opens the in-app swap", () => {
    assert.equal(telegramMarketAction(usdtTon), "read-only");
    assert.match(JETTON_READ_ONLY_COPY, /isn't in SolPortal's tradable list/);
    assert.equal(jettonSheetCopy(coin({ address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", symbol: "USDT" })), USDT_SHEET_COPY);
    assert.match(USDT_SHEET_COPY, /send USDT from this row on Home when you hold it/);
    assert.match(USDT_SHEET_COPY, /SOL → USDT/);
    assert.equal(jettonSheetCopy(usdtTon), JETTON_READ_ONLY_COPY); // copycat symbol, wrong contract
    assert.doesNotMatch(JETTON_READ_ONLY_COPY, /doesn't hold or swap TON tokens/);
    assert.equal(telegramMarketAction(ton), "ton-gram");
    assert.equal(telegramMarketAction(coin({ network: "sol", address: "Mint1" })), "solana-swap");
    assert.equal(telegramMarketAction(coin({ network: "eth", address: "0x1" })), "none");
  });

  it("locked and private-key wallets still read public prices; native tap opens the prices-only GRAM screen", () => {
    for (const kind of ["ok", "locked", "no-phrase"] as const) {
      assert.ok(tonWalletState(kind));
      assert.equal(telegramMarketCoins(mixed, "ton").length, 13);
      assert.equal(telegramMarketAction(ton), "ton-gram");
    }
  });

  it("search is local and contract-exact; sort keeps native TON pinned", () => {
    const rows = telegramMarketCoins(mixed, "ton");
    assert.deepEqual(searchTelegramMarket(rows, "tether").map((c) => c.address), [TRADABLE_JETTONS[0]!.master]);
    assert.deepEqual(searchTelegramMarket(rows, "EQusdt"), []);
    assert.deepEqual(searchTelegramMarket(rows, "fish").map((c) => c.symbol), ["FISH"]);
    // TON ignores sorts: one honest order, unpinned handed in is dropped.
    for (const sort of ["popularity", "volume", "change"] as const)
      assert.deepEqual(sortTelegramMarket([...rows].reverse().concat(usdtTon), "ton", sort, "24h").map((c) => c.symbol), TON_SYMBOLS, sort);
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

  it("Home market: GRAM + all twelve tradable, exactly thirteen rows; search filters them only", () => {
    const many = [
      ...mixed,
      ...Array.from({ length: 12 }, (_, i) => coin({ id: `ton:eq${i}`, address: `EQ${i}`, symbol: `T${i}`, name: `Token ${i}`, rank: i + 2 })),
      coin({ id: "ton:eqdeep", address: "EQdeep", symbol: "DEEP", name: "Deep token", rank: 99 }),
    ];
    const home = tonHomeMarketRows(many, "");
    assert.equal(TON_HOME_MARKET_LIMIT, 13);
    assert.deepEqual(home.map((c) => c.symbol), TON_SYMBOLS);
    assert.ok(home.every((c) => c.network === "ton" && c.xchainTarget === null));
    assert.deepEqual(tonHomeMarketRows(many, "deep"), [], "unpinned feed coin is not a Home row");
    assert.deepEqual(tonHomeMarketRows(many, "BTC"), []);
    assert.deepEqual(tonHomeMarketRows(many, "yoda").map((c) => c.symbol), ["Yoda"]);
    assert.deepEqual(tonHomeMarketRows([], "").map((c) => c.symbol), TON_SYMBOLS, "empty feed still lists GRAM + pins, blank");
  });

  it("pasted unpinned contract gets Jetton Check only; pinned, zero and junk get none", () => {
    const copycat = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";
    assert.equal(unpinnedJettonCheckAddress(copycat), copycat);
    assert.equal(unpinnedJettonCheckAddress(`  ${copycat}  `), copycat);
    assert.ok(unpinnedJettonCheckAddress("0:" + "01".repeat(32))?.length === 48, "raw form friendly-ised");
    for (const e of TRADABLE_JETTONS) assert.equal(unpinnedJettonCheckAddress(e.master), null, e.id);
    for (const bad of ["EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQusdt", "fish", "", copycat.slice(0, 47) + "x", "0:zz"])
      assert.equal(unpinnedJettonCheckAddress(bad), null, bad);
    // The UI wires it as a check button, and TON has no tabs or sorts.
    const ui = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(ui, /Check this contract/);
    assert.match(ui, /network === "sol" \? \(/);
    assert.doesNotMatch(ui, /USDT, NOT and DOGS trade/);
  });

  it("TON front page: gold primary actions; Solana tools and Recovery only in More", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const banners = readFileSync(new URL("../../components/vela/explore-banners.tsx", import.meta.url), "utf8");
    // Three primary actions and the one verified-Telegram Trade entry use
    // the local gold button; the plain jetton boxes are gone.
    assert.equal(home.match(/<TonPrimaryButton[ >]/g)?.length, 4);
    assert.doesNotMatch(home, /-show|TRADABLE_JETTONS\.map|loadPinnedHolding/);
    assert.match(home, /verifiedLaunch \? \([\s\S]*?data-testid="ton-trade-entry"/);
    assert.match(home, /#e0b86a/);
    // Gold label/focus live in the one engraved class the buttons wear.
    assert.match(home, /engravedGoldButton/);
    const ui = readFileSync(new URL("../../components/vela/ui.tsx", import.meta.url), "utf8");
    assert.match(ui, /engravedGoldButton =[\s\S]*?text-black[\s\S]*?focus-visible:outline-2/);
    // USDT Send lives in its Market sheet, handed over by Home only.
    const market = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(market, /data-testid="ton-usdt-send-entry"/);
    assert.match(home, /onSendUsdt=\{usdtWallet === null \|\| \(usdtWallet && BigInt\(usdtWallet\.units\) > 0n\)/);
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
  it("pinned jettons are ordinary Market rows: real feed data or blank, never invented, copycats inherit nothing", () => {
    const [usdt, not, dogs] = TRADABLE_JETTONS;
    const feedNot = coin({ id: "ton:not", address: not!.master, symbol: "FAKE", name: "Renamed", decimals: 2, image: "https://img.example/not.png", priceUsd: 0.002, change24hPct: -3, poolAddress: not!.pool, verified: true, txns24h: 1 });
    const copycat = coin({ id: "ton:copy", address: "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j", symbol: "NOT", name: "Notcoin", image: "https://img.example/copy.png", priceUsd: 9, volume24hUsd: 999_999, txns24h: 999_999 });
    const rows = telegramMarketCoins([copycat, feedNot, ton], "ton");
    assert.deepEqual(rows.map((c) => c.symbol), TON_SYMBOLS);
    const notRow = rows[2]!;
    // Identity from the table, market data from that exact master's feed row.
    assert.equal(notRow.name, "Notcoin"); assert.equal(notRow.decimals, 9); assert.equal(notRow.verified, false);
    assert.equal(notRow.priceUsd, 0.002); assert.equal(notRow.change24hPct, -3);
    assert.equal(notRow.poolAddress, not!.pool);
    // The same master priced from any other pool is a dash, never a wrong-pool price.
    assert.equal(telegramMarketCoins([{ ...feedNot, poolAddress: dogs!.pool }], "ton")[2]?.priceUsd, null); assert.equal(telegramCoinLogo(notRow), "https://img.example/not.png");
    // No feed row: blank price/graph/picture, local Tether logo by identity only.
    const dogsRow = rows[3]!;
    assert.deepEqual([dogsRow.priceUsd, dogsRow.change24hPct, dogsRow.poolAddress, telegramCoinLogo(dogsRow)], [null, null, null, null]);
    assert.equal(telegramCoinLogo(rows[1]!), TON_USDT_LOGO);
    assert.equal(telegramCoinLogo(coin({ symbol: "USDT", address: copycat.address, image: null })), null);
    // VOLYA's team-supplied mark is earned by exact pinned master only:
    // a hostile or missing feed picture cannot replace it, a copycat or
    // the same address on another network earns nothing, and a dash row
    // still shows the mark with no invented price.
    const volya = MARKET_JETTONS.find((e) => e.id === "volya")!;
    assert.equal(TON_VOLYA_LOGO, "/tokens/volya.webp");
    assert.equal(telegramCoinLogo(coin({ symbol: "FAKE", address: volya.master, image: "https://evil.example/wrong.png" })), TON_VOLYA_LOGO);
    assert.equal(telegramCoinLogo(coin({ symbol: "VOLYA", address: volya.master, image: null })), TON_VOLYA_LOGO);
    assert.equal(telegramCoinLogo(coin({ symbol: "VOLYA", address: copycat.address, image: null })), null);
    assert.equal(telegramCoinLogo(coin({ network: "sol", symbol: "VOLYA", address: volya.master, image: null })), null);
    assert.equal(telegramCoinLogo(coin({ symbol: "VOLYA", address: volya.master, native: true, image: null })), TON_NATIVE_LOGO);
    const volyaDash = telegramMarketCoins([], "ton").find((c) => c.symbol === "VOLYA")!;
    assert.deepEqual([volyaDash.priceUsd, volyaDash.image, telegramCoinLogo(volyaDash)], [null, null, TON_VOLYA_LOGO]);
    // The copycat is not a row at all and earns no Trade, holding or logo.
    assert.ok(!rows.some((c) => c.address === copycat.address));
    assert.equal(tradableJettonIdForCoin(copycat), null);
    assert.equal(pinnedHoldingText(copycat, { not: "1000000000" }), null);
    // A broken feed price is blank, pool and all; an empty feed still lists
    // GRAM + the twelve tradable coins with no numbers; Solana gains nothing.
    const broken = telegramMarketCoins([coin({ address: usdt!.master, priceUsd: 0, poolAddress: usdt!.pool })], "ton")[1]!;
    assert.deepEqual([broken.priceUsd, broken.poolAddress], [null, null]);
    assert.deepEqual(telegramMarketCoins([], "ton").map((c) => [c.symbol, c.priceUsd]), TON_SYMBOLS.map((x) => [x, null]));
    assert.deepEqual(telegramMarketCoins([], "sol"), []);
    // No sort buries them, and Home's preview always carries them.
    for (const sort of ["popularity", "volume", "change"] as const)
      assert.deepEqual(sortTelegramMarket(rows, "ton", sort, "24h").map((c) => c.symbol), TON_SYMBOLS, sort);
    assert.deepEqual(tonHomeMarketRows([copycat, ton], "").map((c) => c.symbol), TON_SYMBOLS);
    // A native-spoof row naming a pinned master is not tradable.
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: not!.master, native: true }), null);
  });

  it("holdings: proven non-zero only, table decimals; zero and unknown draw nothing", () => {
    const rows = telegramMarketCoins([], "ton");
    assert.equal(pinnedHoldingText(rows[1]!, { usdt: "12500000" }), "You hold 12.5 USDT");
    assert.equal(pinnedHoldingText(rows[2]!, { not: "3000000000000" }), "You hold 3000 NOT");
    assert.equal(pinnedHoldingText(rows[3]!, { dogs: "1" }), "You hold 0.000000001 DOGS");
    assert.equal(pinnedHoldingText(rows[4]!, { fish: "8000000000000000000" }), "You hold 8000000000 FISH");
    assert.equal(pinnedHoldingText(rows[0]!, { usdt: "1" }), null, "native carries no jetton holding");
    for (const h of [undefined, {}, { not: "0" }, { not: "junk" }, { not: "-5" }] as const)
      assert.equal(pinnedHoldingText(rows[2]!, h), null, JSON.stringify(h));
  });
});
