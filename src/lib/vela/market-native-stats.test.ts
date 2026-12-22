// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big-four Market MC/Vol (Joe, 2026-12-22): ETH/BNB rows showed price with
 * "MC — · Vol —". Vol/change come from the pinned wrapped contract's
 * GeckoTerminal token stats; MC is true global market cap from CoinGecko
 * only. A wrapped FDV/mcap must never pose as the native coin's MC, and
 * malformed/stale/budget-denied answers stay dash, never fake numbers.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BIG_NATIVE_STAT_SOURCES,
  enrichBigNativeCoins,
  parseCoinGeckoMarketCaps,
  parseGeckoTokenStats,
  type BigNativeStats,
} from "./market-native-stats.ts";
import { loadBigNativeStats, clearBigNativeStatsCache } from "./market-native-stats.server.ts";
import type { MarketCoin } from "./market-coins.ts";

const WETH = BIG_NATIVE_STAT_SOURCES["eth.eth"]!.address;
const NOW = 1_800_000_000_000;

function coin(partial: Partial<MarketCoin>): MarketCoin {
  return {
    id: "eth:native:ETH", network: "eth", address: null, symbol: "ETH", name: "Ethereum",
    image: null, decimals: 18, verified: true, priceUsd: 1469.56,
    change1hPct: null, change24hPct: null, volume1hUsd: null, volume24hUsd: null,
    marketCapUsd: null, txns1h: null, txns24h: null,
    xchainTarget: "eth.eth", native: true, rank: 500, ...partial,
  };
}

/** GeckoTerminal tokens/multi?include=top_pools shape for WETH, WETH as base side. */
function geckoPayload(over: Record<string, unknown> = {}, poolOver: Record<string, unknown> = {}) {
  return {
    data: [{
      id: `eth_${WETH.toLowerCase()}`, type: "token",
      attributes: { address: WETH, symbol: "WETH", price_usd: "1469.56", fdv_usd: "3000000000", market_cap_usd: "3000000000", volume_usd: { h24: "812345678" }, ...over },
      relationships: { top_pools: { data: [{ id: "eth_0xpool", type: "pool" }] } },
    }],
    included: [{
      id: "eth_0xpool", type: "pool",
      attributes: {
        address: "0xpool", reserve_in_usd: "90000000",
        volume_usd: { h1: "21000000", h24: "500000000" },
        price_change_percentage: { h1: "0.42", h24: "-2.31" },
        ...poolOver,
      },
      relationships: {
        base_token: { data: { id: `eth_${WETH.toLowerCase()}`, type: "token" } },
        quote_token: { data: { id: "eth_0xusdt", type: "token" } },
      },
    }, {
      id: "eth_0xusdt", type: "token",
      attributes: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT" },
    }],
  };
}

const cgPayload = (over: Record<string, unknown> = {}) => ({
  ethereum: { usd: 1469.56, usd_market_cap: 177_000_000_000, usd_24h_vol: 15_000_000_000, usd_24h_change: -2.3, last_updated_at: NOW / 1000 - 60, ...over },
  binancecoin: { usd: 442.25, usd_market_cap: 60_000_000_000, last_updated_at: NOW / 1000 - 60 },
  bitcoin: { usd: 90_000, usd_market_cap: 1_790_000_000_000, last_updated_at: NOW / 1000 - 60 },
  "the-open-network": { usd: 0.72, usd_market_cap: 3_700_000_000, last_updated_at: NOW / 1000 - 60 },
});

describe("gecko token stats (vol/change)", () => {
  it("reads aggregate 24h volume and proven base-side 1h/24h change + 1h volume", () => {
    const s = parseGeckoTokenStats(geckoPayload(), WETH);
    assert.equal(s.volume24hUsd, 812_345_678);
    assert.equal(s.volume1hUsd, 21_000_000);
    assert.equal(s.change1hPct, 0.42);
    assert.equal(s.change24hPct, -2.31);
  });

  it("never reads the wrapped token's own fdv/market_cap as native MC", () => {
    const s = parseGeckoTokenStats(geckoPayload(), WETH) as BigNativeStats & Record<string, unknown>;
    assert.equal(s.marketCapUsd ?? null, null);
  });

  it("quote-side-only top pool: volume still counts, change dashes (other coin's move)", () => {
    const p = geckoPayload();
    const pool = (p.included[0] as any);
    pool.relationships = {
      base_token: { data: { id: "eth_0xusdt", type: "token" } },
      quote_token: { data: { id: `eth_${WETH.toLowerCase()}`, type: "token" } },
    };
    pool.attributes.price_change_percentage = { h1: "0.01", h24: "0.02" }; // USDT's move
    const s = parseGeckoTokenStats(p, WETH);
    assert.equal(s.volume24hUsd, 812_345_678);
    assert.equal(s.change1hPct, null);
    assert.equal(s.change24hPct, null);
    assert.equal(s.volume1hUsd, null);
  });

  it("wrong identity, malformed, negative and absurd values dash per-field", () => {
    assert.deepEqual(parseGeckoTokenStats(geckoPayload(), "0x0000000000000000000000000000000000000001"),
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null });
    const s = parseGeckoTokenStats(geckoPayload({ volume_usd: { h24: "-5" } }, { volume_usd: { h1: "junk", h24: "1e30" }, price_change_percentage: { h1: "99999", h24: null } }), WETH);
    assert.equal(s.volume24hUsd, null);
    assert.equal(s.volume1hUsd, null);
    assert.equal(s.change1hPct, null);
    assert.equal(s.change24hPct, null);
    assert.deepEqual(parseGeckoTokenStats(null, WETH),
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null });
    assert.deepEqual(parseGeckoTokenStats({ data: "junk" }, WETH),
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null });
  });
});

describe("coingecko market caps (true global MC only)", () => {
  const prices = { "eth.eth": 1469.56, "bsc.bnb": 442.25, "btc.btc": 90_000, "ton.gram": 0.72 };

  it("accepts real global caps for the big four", () => {
    const caps = parseCoinGeckoMarketCaps(cgPayload(), prices, NOW);
    assert.equal(caps["eth.eth"], 177_000_000_000);
    assert.equal(caps["bsc.bnb"], 60_000_000_000);
    assert.equal(caps["btc.btc"], 1_790_000_000_000);
    assert.equal(caps["ton.gram"], 3_700_000_000);
  });

  it("wrapped-mcap pose is rejected by the implied-supply guard", () => {
    // WETH's ~$3B wrapped cap at ETH's price implies ~2M ETH — not ETH's supply.
    const caps = parseCoinGeckoMarketCaps(cgPayload({ usd_market_cap: 3_000_000_000 }), prices, NOW);
    assert.equal(caps["eth.eth"], null);
    // WBTC-scale cap posing as BTC, WBNB-scale posing as BNB.
    const caps2 = parseCoinGeckoMarketCaps({
      bitcoin: { usd: 90_000, usd_market_cap: 12_000_000_000, last_updated_at: NOW / 1000 - 60 },
      binancecoin: { usd: 442.25, usd_market_cap: 2_000_000_000, last_updated_at: NOW / 1000 - 60 },
    }, prices, NOW);
    assert.equal(caps2["btc.btc"], null);
    assert.equal(caps2["bsc.bnb"], null);
  });

  it("stale, future, price-mismatched, missing-price and malformed caps dash", () => {
    assert.equal(parseCoinGeckoMarketCaps(cgPayload({ last_updated_at: NOW / 1000 - 7200 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(cgPayload({ last_updated_at: NOW / 1000 + 7200 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(cgPayload({ usd: 15 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(cgPayload(), { ...prices, "eth.eth": null }, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(cgPayload({ usd_market_cap: "junk" }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(null, prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoMarketCaps(cgPayload({ usd_market_cap: -1 }), prices, NOW)["eth.eth"], null);
  });
});

describe("enrichment scope", () => {
  const stats = { "eth.eth": { volume1hUsd: 1, volume24hUsd: 2, change1hPct: 0.1, change24hPct: -0.2 } };
  const caps = { "eth.eth": 177_000_000_000 };

  it("fills only null fields on big native rows; Solana and pool rows untouched", () => {
    const sol = coin({ id: "sol:x", network: "sol", symbol: "SOL", xchainTarget: null, native: false });
    const poolRow = coin({ id: "eth:0xpool", native: false, volume24hUsd: 99, marketCapUsd: 88 });
    const [eth, solOut, poolOut] = enrichBigNativeCoins([coin({}), sol, poolRow], stats, caps);
    assert.equal(eth!.marketCapUsd, 177_000_000_000);
    assert.equal(eth!.volume24hUsd, 2);
    assert.equal(eth!.change24hPct, -0.2);
    assert.equal(solOut, sol);
    assert.equal(poolOut, poolRow);
  });

  it("unknown stats keep the dash", () => {
    const [eth] = enrichBigNativeCoins([coin({})], {}, {});
    assert.equal(eth!.marketCapUsd, null);
    assert.equal(eth!.volume24hUsd, null);
  });
});

describe("server loader (budget, cache, stale bounds)", () => {
  const prices = { "eth.eth": 1469.56 };

  it("budget-denied CoinGecko dashes MC but keyless Gecko vol/change survive", async () => {
    clearBigNativeStatsCache();
    const out = await loadBigNativeStats(["eth.eth"], prices, {
      now: () => NOW,
      fetchJson: async (url) => (url.includes("geckoterminal") ? geckoPayload() : cgPayload()),
      spendCoinGecko: async () => false,
      spendGecko: async () => true,
    });
    assert.equal(out.caps["eth.eth"], null);
    assert.equal(out.stats["eth.eth"]!.volume24hUsd, 812_345_678);
  });

  it("budget-denied GeckoTerminal dashes vol/change; MC still lands", async () => {
    clearBigNativeStatsCache();
    const out = await loadBigNativeStats(["eth.eth"], prices, {
      now: () => NOW,
      fetchJson: async (url) => (url.includes("geckoterminal") ? geckoPayload() : cgPayload()),
      spendCoinGecko: async () => true,
      spendGecko: async () => false,
    });
    assert.equal(out.stats["eth.eth"]!.volume24hUsd, null);
    assert.equal(out.caps["eth.eth"], 177_000_000_000);
  });

  it("caches within TTL and serves bounded stale on failure, then dashes", async () => {
    clearBigNativeStatsCache();
    let calls = 0;
    let fail = false;
    const deps = (at: number) => ({
      now: () => at,
      fetchJson: async (url: string) => {
        calls += 1;
        if (fail) throw new Error("down");
        return url.includes("geckoterminal") ? geckoPayload() : cgPayload();
      },
      spendCoinGecko: async () => true,
      spendGecko: async () => true,
    });
    const first = await loadBigNativeStats(["eth.eth"], prices, deps(NOW));
    assert.equal(first.caps["eth.eth"], 177_000_000_000);
    const afterFirst = calls;
    await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 60_000));
    assert.equal(calls, afterFirst); // cached, no new upstream spend
    fail = true;
    const stale = await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 20 * 60_000));
    assert.equal(stale.caps["eth.eth"], 177_000_000_000); // bounded stale-on-failure
    const dashed = await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 3 * 60 * 60_000));
    assert.equal(dashed.caps["eth.eth"], null); // past the bound: dash, never ancient
    assert.equal(dashed.stats["eth.eth"]!.volume24hUsd, null);
  });
});
