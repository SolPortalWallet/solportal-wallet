// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_NETWORK, DEFAULT_MARKET_NETWORK, PINNED_NETWORKS, marketFeedMatches } from "./market-networks.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("Solana-first web Market", () => {
  it("opens Solana, a pinned network, with All networks still available", () => {
    assert.equal(DEFAULT_MARKET_NETWORK, "sol");
    assert.notEqual(DEFAULT_MARKET_NETWORK, ALL_NETWORK);
    assert.equal(PINNED_NETWORKS.find((network) => network.id === DEFAULT_MARKET_NETWORK)?.name, "Solana");
    assert.ok(PINNED_NETWORKS.some((network) => network.id === ALL_NETWORK), "All stays one tap away");
    for (const id of ["eth", "bsc", "btc", "ton"]) {
      assert.ok(PINNED_NETWORKS.some((network) => network.id === id), `${id} stays in the picker`);
    }
    assert.ok(!PINNED_NETWORKS.some((network) => network.id === "base"), "Base removed (Joe, 2026-12-22)");
  });

  it("a feed renders only under its exact network and tab", () => {
    assert.equal(marketFeedMatches({ network: "sol", tab: "trending" }, "sol", "trending"), true);
    assert.equal(marketFeedMatches({ network: "all", tab: "trending" }, "all", "trending"), true);
    // The switch cases: old rows must never wear the new network or tab name.
    assert.equal(marketFeedMatches({ network: "sol", tab: "trending" }, "all", "trending"), false);
    assert.equal(marketFeedMatches({ network: "all", tab: "trending" }, "sol", "trending"), false);
    assert.equal(marketFeedMatches({ network: "eth", tab: "trending" }, "sol", "trending"), false);
    assert.equal(marketFeedMatches({ network: "sol", tab: "trending" }, "sol", "top"), false);
    assert.equal(marketFeedMatches({ network: "sol", tab: "surge" }, "sol", "trending"), false);
    assert.equal(marketFeedMatches({ network: "SOL", tab: "trending" }, "sol", "trending"), false);
    assert.equal(marketFeedMatches(null, "sol", "trending"), false);
  });

  it("wiring: no stored network is read or written, so a saved All/other cannot win", () => {
    const view = read("../../components/vela/market-view.tsx");
    const board = read("../../components/vela/market-board.tsx");
    assert.match(view, /useState\(DEFAULT_MARKET_NETWORK\)/, "MarketView opens on the named default");
    assert.doesNotMatch(view, /useState\(ALL_NETWORK\)/);
    assert.doesNotMatch(board, /solportal\.market-network/, "the old storage key is never consulted");
    assert.doesNotMatch(board, /localStorage/, "switching is session-only");
    // Rows, empty and unavailable all come from the identity-matched feed.
    assert.match(board, /const currentFeed = marketFeedMatches\(feed, network, feedTab\) \? feed : null/);
    assert.match(board, /sortMarketCoins\(currentFeed\?\.coins \?\? \[\], sort, range\)/);
    assert.match(board, /!marketFeedMatches\(body, network, feedTab\)/, "a mismatched body is refused, not relabelled");
    assert.doesNotMatch(board, /feed\?\.coins|feed\?\.unavailable/, "no unguarded feed rows or state");
    // The old key stays in the domain-migration inventory: ignored is not erased.
    assert.match(read("./domain-migration.ts"), /"solportal\.market-network"/);
  });

  it("Telegram keeps its own GRAM/TON-first Market", () => {
    const telegram = read("../../components/vela/telegram-market.tsx");
    assert.doesNotMatch(telegram, /DEFAULT_MARKET_NETWORK|market-board|MarketBoard/);
    const app = read("../../components/vela/app.tsx");
    assert.match(app, /telegram \? <TelegramMarketView[^>]*\/> : <MarketView \/>/);
  });
});
