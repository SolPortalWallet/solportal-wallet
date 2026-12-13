// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expandedTonJettons, telegramNativeTon, telegramTonMarketCoins, TON_USDT_MASTER } from "./ton-market.ts";
import { clearTelegramTonMarketCache, loadTelegramTonMarket, type TelegramTonMarketDeps } from "./ton-market.server.ts";
import { loadSolHomeQuote, searchTelegramMarket, showSolHomeRow, solHomeQuote, SOL_HOME_LOGO, SOL_HOME_MINT, SOL_HOME_ROW_ACTION, telegramCoinLogo, telegramMarketAction, telegramMarketCoins, telegramMarketUrl, telegramPriceText, TON_NATIVE_LOGO } from "./market.ts";
import { filterSwappable, type MarketCoin } from "@/lib/vela/market-coins";
import { indexInstaswap } from "@/lib/vela/instaswap-match";
import type { MarketCoinFeed } from "@/lib/vela/market-feed.server";

type Pool = { address: string; symbol?: string; price?: string; reserve?: string; volume?: string; change?: string; name?: string };

function page(pools: Pool[]) {
  return {
    data: pools.map((pool, i) => ({
      attributes: {
        base_token_price_usd: pool.price ?? "1.5",
        reserve_in_usd: pool.reserve ?? "50000",
        market_cap_usd: "100000",
        price_change_percentage: { h1: "1", h24: pool.change ?? "-2.5" },
        volume_usd: { h1: "500", h24: pool.volume ?? "9000" },
        transactions: { h1: { buys: 3, sells: 1 }, h24: { buys: 9, sells: 2 } },
      },
      relationships: { base_token: { data: { id: `ton_${i}_${pool.address}` } } },
    })),
    included: pools.map((pool, i) => ({
      type: "token",
      id: `ton_${i}_${pool.address}`,
      attributes: { address: pool.address, symbol: pool.symbol ?? "JET", name: pool.name ?? "Jetton", decimals: 9, image_url: "https://img.example/j.png" },
    })),
  };
}

const native: MarketCoin = {
  id: "ton:native:TON", network: "ton", address: null, symbol: "TON", name: "Toncoin", image: null, decimals: 9,
  verified: true, priceUsd: 0.74, change1hPct: null, change24hPct: null, volume1hUsd: null, volume24hUsd: null,
  marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: "ton.ton", native: true, rank: 500,
};

function sharedFeed(coins: MarketCoin[]): MarketCoinFeed {
  return { network: "ton", tab: "trending", coins, networks: [], updatedAt: 1, stale: false, unavailable: !coins.length, sources: coins.length ? ["geckoterminal"] : [] };
}

describe("telegram expanded TON market", () => {
  it("keeps jettons Instaswap cannot swap, while the web filter still drops them", () => {
    const jettons = expandedTonJettons([page([
      { address: "EQusdt", symbol: "USDT" },
      { address: "EQnot", symbol: "NOT" },
      { address: "EQdogs", symbol: "DOGS" },
    ])]);
    assert.deepEqual(jettons.map((c) => c.symbol), ["USDT", "NOT", "DOGS"]);
    const index = indexInstaswap([
      { network: "ton", networkName: "TON", symbol: "USDT", name: "Tether", id: "ton.usdt", contract: "equsdt", native: false, usdPrice: 1, decimals: 6 },
    ]);
    // Web/dApp behavior pinned: only the Instaswap-swappable contract survives.
    assert.deepEqual(filterSwappable(jettons, index).map((c) => c.symbol), ["USDT"]);
    assert.equal(telegramMarketUrl("ton", "top"), "/api/telegram-ton-market?tab=top");
    assert.equal(telegramMarketUrl("sol", "top"), "/api/market-coins?network=sol&tab=top");
  });

  it("quality floor, sanity bounds, one row per contract from the most liquid pool", () => {
    const jettons = expandedTonJettons([
      page([
        { address: "EQa", symbol: "A", price: "1", reserve: "5000" },
        { address: "EQdust", symbol: "DUST", reserve: "999" },
        { address: "EQdead", symbol: "DEAD", volume: "99" },
        { address: "EQzero", symbol: "ZERO", price: "0" },
        { address: "EQwild", symbol: "WILD", change: "99999" },
      ]),
      page([{ address: "EQa", symbol: "A", price: "2", reserve: "90000" }, { address: "EQb", symbol: "B" }]),
    ]);
    assert.deepEqual(jettons.map((c) => c.symbol), ["A", "B"]);
    assert.equal(jettons[0]?.priceUsd, 2); // most liquid pool wins, earlier rank kept
    assert.equal(jettons[0]?.rank, 0);
    assert.ok(jettons.every((c) => c.network === "ton" && c.address && !c.verified && c.xchainTarget === null && !c.native));
    assert.ok(jettons.every((c) => telegramMarketAction(c) === "read-only"));
  });

  it("native TON first with its target stripped; a TON-symbol jetton never takes the slot; search covers the expanded list", () => {
    const jettons = expandedTonJettons([page([
      { address: "EQfake", symbol: "TON", name: "Not toncoin" },
      ...Array.from({ length: 25 }, (_, i) => ({ address: `EQ${i}`, symbol: `J${i}`, name: `Jetton ${i}` })),
      { address: "EQdeep", symbol: "DEEP", name: "Deep jetton" },
    ])]);
    const rows = telegramTonMarketCoins(native, jettons);
    assert.equal(rows[0]?.native, true);
    assert.equal(rows[0]?.xchainTarget, null);
    assert.equal(rows[1]?.address, "EQfake");
    assert.deepEqual(searchTelegramMarket(rows, "deep").map((c) => c.symbol), ["DEEP"]);
    assert.deepEqual(searchTelegramMarket(rows, "EQdeep").map((c) => c.symbol), ["DEEP"]);
  });

  it("server: expanded list, shared fallback, stale last good, then honest unavailable", async () => {
    clearTelegramTonMarketCache();
    let mode: "ok" | "fallback" | "down" = "ok";
    const deps: TelegramTonMarketDeps = {
      firstPage: async () => (mode === "ok" ? page([{ address: "EQnot", symbol: "NOT" }]) : null),
      secondPage: async () => null,
      shared: async () => sharedFeed(mode === "down" ? [] : [native]),
    };
    const ok = await loadTelegramTonMarket("trending", deps);
    assert.deepEqual(ok.coins.map((c) => c.symbol), ["GRAM", "NOT"]);
    assert.deepEqual(ok.sources, ["geckoterminal"]);

    clearTelegramTonMarketCache();
    const secondOnly = await loadTelegramTonMarket("trending", { firstPage: async () => null, secondPage: async () => page([{ address: "EQnot", symbol: "NOT" }]), shared: async () => sharedFeed([native]) });
    assert.equal(secondOnly.stale, true); // an old second page is never dressed as live
    clearTelegramTonMarketCache();
    mode = "fallback";
    const fallback = await loadTelegramTonMarket("trending", deps);
    assert.deepEqual(fallback.coins.map((c) => c.symbol), ["GRAM"]);
    assert.equal(fallback.coins[0]?.xchainTarget, null);

    // Same cache window still serves the good answer; a cold cache with everything down is unavailable.
    mode = "down";
    assert.equal((await loadTelegramTonMarket("trending", deps)).coins.length, 1);
    clearTelegramTonMarketCache();
    const down = await loadTelegramTonMarket("nonsense", deps);
    assert.equal(down.unavailable, true);
    assert.equal(down.tab, "trending"); // bad tab never reaches an upstream URL
    clearTelegramTonMarketCache();
  });

  it("SOL row: unlocked only, never in search, Assets tap, honest quote", () => {
    assert.equal(showSolHomeRow({ query: "", unlocked: true, solAddress: "Addr" }), true);
    assert.equal(showSolHomeRow({ query: "", unlocked: false, solAddress: "Addr" }), false); // locked / loading
    assert.equal(showSolHomeRow({ query: "", unlocked: true, solAddress: null }), false); // no wallet
    assert.equal(showSolHomeRow({ query: "not", unlocked: true, solAddress: "Addr" }), false); // TON search
    assert.equal(SOL_HOME_ROW_ACTION, "assets");
    const now = 1_000_000;
    assert.deepEqual(
      solHomeQuote({ at: now, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: -1.2 } } }, now),
      { priceUsd: 57.5, change24hPct: -1.2 },
    );
    assert.deepEqual(solHomeQuote({ at: now - 10 * 60_000, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
    assert.deepEqual(solHomeQuote({ prices: { [SOL_HOME_MINT]: { priceUsd: 0, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
    assert.deepEqual(solHomeQuote(null, now), { priceUsd: null, change24hPct: null });
    // Symbol-only answers are never read: the quote is keyed by mint.
    assert.deepEqual(solHomeQuote({ at: now, prices: { SOL: { priceUsd: 1, change24hPct: 1 } } }, now), { priceUsd: null, change24hPct: null });
  });

  const EQ = "EQChoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhodWi";
  const UQ = "UQChoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoYhn";
  const RAW = "0:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";

  it("EQ, UQ and raw forms of one contract are one row; same symbol, other contract stays", () => {
    const jettons = expandedTonJettons([
      page([{ address: EQ, symbol: "FISH", price: "0.0000000042", reserve: "5000" }, { address: "EQother", symbol: "FISH" }]),
      page([{ address: UQ, symbol: "FISH", price: "0.0000000051", reserve: "90000" }, { address: RAW, symbol: "FISH", reserve: "6000" }]),
    ]);
    assert.equal(jettons.length, 2);
    assert.equal(jettons[0]?.priceUsd, 0.0000000051); // most liquid pool
    assert.equal(jettons[0]?.rank, 0); // earlier source rank
    const listed = telegramMarketCoins(jettons, "ton");
    assert.equal(listed.length, 9); // native GRAM + the 8 pinned tradable rows only
    assert.ok(listed.every((c) => c.address !== EQ && c.address !== UQ && c.address !== RAW && c.address !== "EQother"));
    assert.equal(searchTelegramMarket(jettons, EQ)[0]?.address, UQ); // feed search itself still matches any encoding
    assert.equal(searchTelegramMarket(jettons, RAW).length, 1);
  });

  it("native is ton.ton exactly: GRAM is never renamed or shown, copycats get no logo", () => {
    const gram = { ...native, id: "ton:native:GRAM", symbol: "GRAM", name: "Gram", xchainTarget: "ton.gram" };
    assert.equal(telegramNativeTon([gram, native])?.symbol, "TON");
    assert.equal(telegramNativeTon([gram]), null);
    assert.deepEqual(telegramTonMarketCoins(gram, []), []);
    assert.equal(telegramCoinLogo(native), TON_NATIVE_LOGO);
    assert.equal(telegramCoinLogo({ network: "ton", native: false, image: null }), null);
    assert.equal(telegramCoinLogo({ network: "ton", native: false, image: "https://img.example/f.png" }), "https://img.example/f.png");
    assert.equal(SOL_HOME_LOGO, "/networks/sol.svg");
  });

  it("one native TON: zero-address pool row dropped by contract, staking and copycats stay, official USD₮ reads USDT", () => {
    // Live Top feed 2026-12-11: TON/Toncoin at the zero address beside the native
    // row, Tether USD₮ at the official master, tsTON at its own master.
    const jettons = expandedTonJettons([page([
      { address: TON_USDT_MASTER, symbol: "USD₮", name: "Tether USD", price: "0.999" },
      { address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", symbol: "TON", name: "Toncoin", price: "0.758" },
      { address: `0:${"0".repeat(64)}`, symbol: "TON", name: "Toncoin", price: "0.758" },
      { address: "EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav", symbol: "tsTON", name: "Tonstakers TON" },
      { address: "EQfake", symbol: "TON", name: "Not toncoin" },
      { address: "EQfakeusdt", symbol: "USD₮", name: "Not Tether" },
    ])]);
    assert.deepEqual(jettons.map((c) => c.symbol), ["USDT", "TSTON", "TON", "USD₮"]);
    const rows = telegramTonMarketCoins(native, jettons);
    assert.equal(rows.filter((c) => c.native).length, 1);
    assert.equal(rows[0]?.native, true);
    assert.ok(rows.every((c) => c.xchainTarget === null));
    // A fallback source gets the same contract rules, never symbol rules.
    const fallback = telegramTonMarketCoins(native, [
      { ...jettons[0]!, symbol: "USD₮", xchainTarget: "ton.usdt" },
      { ...jettons[2]!, address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c" },
    ]);
    assert.deepEqual(fallback.map((c) => c.symbol), ["GRAM", "USDT"]);
    assert.ok(fallback.every((c) => c.xchainTarget === null));
  });

  it("tiny positive prices never render as zero", () => {
    assert.equal(telegramPriceText(0.76), "$0.76");
    assert.ok(!/^\$0\.0+$/.test(telegramPriceText(0.0000000042)));
    assert.match(telegramPriceText(0.0000000042), /42/);
    assert.equal(telegramPriceText(1e-12), "< $0.000000001");
    assert.equal(telegramPriceText(0), "$0.00");
    assert.equal(telegramPriceText(null), "—");
  });

  it("SOL quote: batch, then single fallback, then one delayed retry; stale never shown", async () => {
    const now = 1_000_000;
    const good = { at: now, prices: { [SOL_HOME_MINT]: { priceUsd: 57.5, change24hPct: -1.2 } } };
    const run = (answers: unknown[]) => {
      const urls: string[] = []; let sleeps = 0;
      return loadSolHomeQuote({ get: async (u) => { urls.push(u); return answers[urls.length - 1] ?? null; },
        sleep: async () => { sleeps += 1; }, now: () => now }).then((q) => ({ q, urls, sleeps }));
    };
    let r = await run([good]); assert.equal(r.q.priceUsd, 57.5); assert.equal(r.urls.length, 1);
    r = await run([null, { mint: SOL_HOME_MINT, priceUsd: 58, at: now }]);
    assert.deepEqual(r.q, { priceUsd: 58, change24hPct: null }); assert.match(r.urls[1]!, /\/api\/price\?/);
    r = await run([null, { mint: "Other", priceUsd: 9, at: now }, good]);
    assert.equal(r.q.priceUsd, 57.5); assert.equal(r.sleeps, 1); assert.equal(r.urls.length, 3);
    r = await run([{ at: now - 999999, prices: good.prices }, { mint: SOL_HOME_MINT, priceUsd: 58, at: now - 999999 }, null]);
    assert.deepEqual(r.q, { priceUsd: null, change24hPct: null });
  });
});
