// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expandedTonJettons, telegramTonMarketCoins } from "./ton-market.ts";
import { clearTelegramTonMarketCache, loadTelegramTonMarket, type TelegramTonMarketDeps } from "./ton-market.server.ts";
import { searchTelegramMarket, showSolHomeRow, solHomeQuote, SOL_HOME_MINT, SOL_HOME_ROW_ACTION, telegramMarketAction, telegramMarketUrl } from "./market.ts";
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
    assert.deepEqual(ok.coins.map((c) => c.symbol), ["TON", "NOT"]);
    assert.deepEqual(ok.sources, ["geckoterminal"]);

    clearTelegramTonMarketCache();
    mode = "fallback";
    const fallback = await loadTelegramTonMarket("trending", deps);
    assert.deepEqual(fallback.coins.map((c) => c.symbol), ["TON"]);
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
});
