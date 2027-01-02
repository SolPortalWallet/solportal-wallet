// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * MC / volume dashes (Joe, 2027-01-02 06:51 EST, ECOSYSTEM > BNB
 * Trending): price and most MCs rendered, Vol and 24h change dashed
 * on every row, TWT MC dashed too. Root causes proved live:
 * - GeckoTerminal stats were one tokens/multi call PER coin in a
 *   parallel burst (6 BSC / 8 ETH), attempts=1, per-instance cache;
 *   keyless GT on shared egress empties often, so whole networks (or
 *   single coins) dashed Vol/change. Batch per network: one call.
 * - CoinGecko simple/price stopped returning usd_24h_change (field
 *   absent live despite include_24h_change=true), so the change
 *   fallback was dead. coins/markets still carries
 *   price_change_percentage_24h in the same one budgeted call.
 * - TWT's real ~$92M cap sat under the $100M floor and its supply
 *   guard used total supply (1B) instead of circulating (~417M).
 * Honest dashes stay: missing/zero volume dashes, a real 0% change
 * is not missing, copycat/missing tokens enrich nothing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BIG_NATIVE_STAT_SOURCES,
  enrichBigNativeCoins,
  parseCoinGeckoNativeQuotes,
  parseGeckoTokenStats,
} from "./market-native-stats.ts";
import { loadBigNativeStats, clearBigNativeStatsCache } from "./market-native-stats.server.ts";
import { formatCompactUsd } from "./format.ts";
import type { MarketCoin } from "./market-coins.ts";

const NOW = 1_800_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** CoinGecko coins/markets row shape (live-verified 2027-01-02). */
const cgRow = (id: string, price: number, cap: number, change: number | null, at = NOW - 60_000) => ({
  id, symbol: id, name: id, current_price: price, market_cap: cap,
  total_volume: 123_456_789, price_change_percentage_24h: change, last_updated: iso(at),
});

describe("coingecko coins/markets quotes (change fallback lives again)", () => {
  it("TWT real cap ~$92M renders: floor and circulating-supply guard admit it", () => {
    const quotes = parseCoinGeckoNativeQuotes(
      [cgRow("trust-wallet-token", 0.220201, 91_746_562, -5.32807)],
      { "bsc.twt": 0.2199 }, NOW,
    );
    assert.deepEqual(quotes["bsc.twt"], { priceUsd: 0.220201, marketCapUsd: 91_746_562, change24hPct: -5.32807 });
  });

  it("ETH/BNB change fallback fills from markets row; GT change still wins", () => {
    const quotes = parseCoinGeckoNativeQuotes(
      [cgRow("ethereum", 1530.51, 187_271_278_828, -5.09935), cgRow("binancecoin", 449.5, 59_112_318_948, -2.89309)],
      { "eth.eth": 1530.12, "bsc.bnb": 449.46 }, NOW,
    );
    assert.equal(quotes["eth.eth"]!.change24hPct, -5.09935);
    assert.equal(quotes["bsc.bnb"]!.change24hPct, -2.89309);
    const coin: MarketCoin = {
      id: "bsc:native:BNB", network: "bsc", address: null, symbol: "BNB", name: "BNB",
      image: null, decimals: 18, verified: true, priceUsd: 449.46,
      change1hPct: null, change24hPct: null, volume1hUsd: null, volume24hUsd: 242_956_114,
      marketCapUsd: null, txns1h: null, txns24h: null, xchainTarget: "bsc.bnb", native: true, rank: 500,
    };
    // Quote-side top pool: GT vol present, GT change dashed -> CG change fills.
    const gt = { "bsc.bnb": { volume1hUsd: null, volume24hUsd: 242_956_114, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null } };
    const [out] = enrichBigNativeCoins([coin], gt, quotes);
    assert.equal(out!.change24hPct, -2.89309);
    assert.equal(out!.marketCapUsd, 59_112_318_948);
    assert.equal(out!.volume24hUsd, 242_956_114); // DEX volume, never CG total_volume
  });

  it("missing change stays dash; real 0% change is kept, not missing", () => {
    const missing = parseCoinGeckoNativeQuotes([cgRow("ethereum", 1530.51, 187_271_278_828, null)], { "eth.eth": 1530.12 }, NOW);
    assert.equal(missing["eth.eth"]!.change24hPct, null);
    assert.equal(missing["eth.eth"]!.marketCapUsd, 187_271_278_828);
    const zero = parseCoinGeckoNativeQuotes([cgRow("tether", 0.999244, 169_125_865_026, 0)], { "bsc.usdt": 0.999285 }, NOW);
    assert.equal(zero["bsc.usdt"]!.change24hPct, 0);
  });

  it("duplicate id rows are ambiguous and dash; stale/junk rows dash", () => {
    const dup = parseCoinGeckoNativeQuotes(
      [cgRow("ethereum", 1530.51, 187_271_278_828, -5), cgRow("ethereum", 1530.51, 187_271_278_828, -5)],
      { "eth.eth": 1530.12 }, NOW,
    );
    assert.equal(dup["eth.eth"], null);
    const stale = parseCoinGeckoNativeQuotes([cgRow("ethereum", 1530.51, 187_271_278_828, -5, NOW - 2 * 60 * 60_000)], { "eth.eth": 1530.12 }, NOW);
    assert.equal(stale["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes({ ethereum: { usd: 1 } }, { "eth.eth": 1 }, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(null, { "eth.eth": 1 }, NOW)["eth.eth"], null);
    // Junk-scale cap still dashes under the lowered floor + supply guard.
    const junk = parseCoinGeckoNativeQuotes([cgRow("trust-wallet-token", 0.22, 1_000_000, -5)], { "bsc.twt": 0.22 }, NOW);
    assert.equal(junk["bsc.twt"], null);
  });

  it("TWT GT token cap passes the circulating-supply guard; copycat gets nothing", () => {
    const twt = BIG_NATIVE_STAT_SOURCES["bsc.twt"]!;
    const payload = {
      data: [{
        id: `bsc_${twt.address}`, type: "token",
        attributes: { address: twt.address, symbol: "TWT", price_usd: "0.2204145341", market_cap_usd: "91835693.5959402", fdv_usd: "220414534", volume_usd: { h24: "90473.6926170719" } },
        relationships: { top_pools: { data: [] } },
      }],
      included: [],
    };
    const s = parseGeckoTokenStats(payload, twt.address, { supplyMin: twt.supplyMin, supplyMax: twt.supplyMax });
    assert.equal(s.tokenMarketCapUsd, 91835693.5959402);
    assert.equal(s.volume24hUsd, 90473.6926170719);
    const copycat = parseGeckoTokenStats(payload, "0x0000000000000000000000000000000000000bad", { supplyMin: twt.supplyMin, supplyMax: twt.supplyMax });
    assert.equal(copycat.tokenMarketCapUsd ?? null, null);
    assert.equal(copycat.volume24hUsd, null);
  });

  it("zero volume dashes (missing, not $0); formatting boundaries B/M/K", () => {
    const twt = BIG_NATIVE_STAT_SOURCES["bsc.twt"]!;
    const payload = {
      data: [{ id: "x", type: "token", attributes: { address: twt.address, price_usd: "0.22", volume_usd: { h24: "0" } }, relationships: { top_pools: { data: [] } } }],
      included: [],
    };
    assert.equal(parseGeckoTokenStats(payload, twt.address).volume24hUsd, null);
    assert.equal(formatCompactUsd(59_112_318_948), "$59.1B");
    assert.equal(formatCompactUsd(91_746_562), "$91.7M");
    assert.equal(formatCompactUsd(90_473.69), "$90.5K");
    assert.equal(formatCompactUsd(969_965_073), "$970M");
  });
});

describe("batched geckoterminal stats (one call per network)", () => {
  const BSC_TARGETS = ["bsc.bnb", "bsc.usdc", "bsc.usdt", "bsc.aster", "bsc.cake", "bsc.twt"];
  const prices = { "bsc.bnb": 449.46, "bsc.usdc": 1, "bsc.usdt": 1, "bsc.aster": 0.383, "bsc.cake": 1.41, "bsc.twt": 0.2199 };

  function batchPayload(omit?: string) {
    const data = BSC_TARGETS
      .filter((t) => t !== omit)
      .map((t, i) => {
        const src = BIG_NATIVE_STAT_SOURCES[t]!;
        return {
          id: `bsc_${src.address.toLowerCase()}`, type: "token",
          attributes: { address: src.address.toLowerCase(), symbol: t, price_usd: "1", market_cap_usd: "1000000000", volume_usd: { h24: String(1_000_000 * (i + 1)) } },
          relationships: { top_pools: { data: [{ id: `bsc_pool${i}`, type: "pool" }] } },
        };
      });
    const included = data.flatMap((tok, i) => [
      {
        id: `bsc_pool${i}`, type: "pool",
        attributes: { address: `0xpool${i}`, reserve_in_usd: "5000000", volume_usd: { h1: "1000", h24: "100000" }, price_change_percentage: { h1: "0.1", h24: "-1.5" }, transactions: { h24: { buys: 10, sells: 5 } } },
        relationships: { base_token: { data: { id: tok.id, type: "token" } }, quote_token: { data: { id: "bsc_0xquote", type: "token" } } },
      },
      { id: "bsc_0xquote", type: "token", attributes: { address: "0x0000000000000000000000000000000000000bad", symbol: "Q" } },
    ]);
    return { data, included };
  }

  it("six BSC coins ride ONE gecko call and ONE budget spend; every vol/change fills", async () => {
    clearBigNativeStatsCache();
    const geckoUrls: string[] = [];
    let geckoSpends = 0;
    const out = await loadBigNativeStats(BSC_TARGETS, prices, {
      now: () => NOW,
      fetchJson: async (url: string) => {
        if (url.includes("geckoterminal")) { geckoUrls.push(url); return batchPayload(); }
        return [cgRow("binancecoin", 449.5, 59_112_318_948, -2.89), cgRow("trust-wallet-token", 0.220201, 91_746_562, -5.33)];
      },
      spendGecko: async () => { geckoSpends += 1; return true; },
      spendCoinGecko: async () => true,
    });
    assert.equal(geckoUrls.length, 1, geckoUrls.join("\n"));
    assert.equal(geckoSpends, 1);
    for (const t of BSC_TARGETS) {
      assert.ok(geckoUrls[0]!.toLowerCase().includes(BIG_NATIVE_STAT_SOURCES[t]!.address.toLowerCase()), `${t} address in batch url`);
      assert.ok(out.stats[t]!.volume24hUsd !== null && out.stats[t]!.volume24hUsd! > 0, `${t} vol`);
      assert.equal(out.stats[t]!.change24hPct, -1.5, `${t} change`);
    }
    assert.equal(out.quotes["bsc.twt"]!.marketCapUsd, 91_746_562);
  });

  it("a token missing from the batch dashes only itself; the rest still fill", async () => {
    clearBigNativeStatsCache();
    const out = await loadBigNativeStats(BSC_TARGETS, prices, {
      now: () => NOW,
      fetchJson: async (url: string) => (url.includes("geckoterminal") ? batchPayload("bsc.usdc") : []),
      spendGecko: async () => true,
      spendCoinGecko: async () => true,
    });
    assert.equal(out.stats["bsc.usdc"]!.volume24hUsd, null);
    assert.equal(out.stats["bsc.usdc"]!.change24hPct, null);
    assert.ok(out.stats["bsc.bnb"]!.volume24hUsd !== null);
    assert.ok(out.stats["bsc.twt"]!.volume24hUsd !== null);
  });

  it("ETH and BSC targets batch per network (two calls, not fourteen)", async () => {
    clearBigNativeStatsCache();
    const geckoUrls: string[] = [];
    await loadBigNativeStats([...BSC_TARGETS, "eth.eth", "eth.link"], { ...prices, "eth.eth": 1530, "eth.link": 7.09 }, {
      now: () => NOW,
      fetchJson: async (url: string) => {
        if (url.includes("geckoterminal")) { geckoUrls.push(url); return batchPayload(); }
        return [];
      },
      spendGecko: async () => true,
      spendCoinGecko: async () => true,
    });
    assert.equal(geckoUrls.length, 2, geckoUrls.join("\n"));
    assert.ok(geckoUrls.some((u) => u.includes("/networks/bsc/")));
    assert.ok(geckoUrls.some((u) => u.includes("/networks/eth/")));
  });
});
