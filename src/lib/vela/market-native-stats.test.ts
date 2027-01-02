// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big-four Market price/MC/Vol (Joe, 2026-12-22): ETH/BNB rows showed an
 * hour-cached catalog price beside fresh MC, change dashed. Vol/change come
 * from the pinned wrapped contract's GeckoTerminal token stats; a proven
 * fresh CoinGecko quote (same budgeted call as MC) supplies price + true
 * global MC and change only as fallback. A wrapped FDV/mcap must never pose
 * as the native coin, and malformed/stale/budget-denied answers fall back
 * to the catalog price / dash, never fake numbers.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BIG_NATIVE_STAT_SOURCES,
  enrichBigNativeCoins,
  parseCoinGeckoNativeQuotes,
  parseGeckoPinnedPoolStats,
  parseGeckoTokenStats,
  type BigNativeStats,
} from "./market-native-stats.ts";
import { loadBigNativeStats, clearBigNativeStatsCache, marketMcBudgetOps } from "./market-native-stats.server.ts";
import type { MarketCoin } from "./market-coins.ts";
import { DEDUST_POOL } from "./mainnet-core.ts";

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

// CoinGecko coins/markets shape (simple/price stopped returning
// usd_24h_change, 2027-01-02). `over` patches the ethereum row;
// last_updated_at overrides are epoch seconds, converted to ISO.
const cgRow = (id: string, current_price: number, market_cap: number, over: Record<string, unknown> = {}) => ({
  id, current_price, market_cap, total_volume: 15_000_000_000,
  price_change_percentage_24h: -2.3, last_updated: new Date(NOW - 60_000).toISOString(), ...over,
});
const cgPayload = (over: Record<string, unknown> = {}) => {
  const { last_updated_at, ...rest } = over;
  const ethOver = { ...rest, ...(typeof last_updated_at === "number" && Number.isFinite(last_updated_at) ? { last_updated: new Date(last_updated_at * 1000).toISOString() } : last_updated_at !== undefined ? { last_updated: last_updated_at } : {}) };
  return [
    cgRow("ethereum", 1469.56, 177_000_000_000, ethOver),
    cgRow("binancecoin", 442.25, 60_000_000_000),
    cgRow("bitcoin", 90_000, 1_790_000_000_000),
    cgRow("the-open-network", 0.72, 3_700_000_000),
  ];
};

describe("gecko token stats (vol/change)", () => {
  it("reads aggregate 24h volume and proven base-side 1h/24h change + 1h volume", () => {
    const s = parseGeckoTokenStats(geckoPayload(), WETH);
    assert.equal(s.volume24hUsd, 812_345_678);
    assert.equal(s.volume1hUsd, 21_000_000);
    assert.equal(s.change1hPct, 0.42);
    assert.equal(s.change24hPct, -2.31);
  });

  it("GRAM pinned pool literal matches DEDUST_POOL", () => {
    assert.equal(BIG_NATIVE_STAT_SOURCES["ton.gram"]!.pinnedPoolAddress, DEDUST_POOL);
  });

  it("GRAM pinned pool payload: exact pool/base/quote only", () => {
    const src = BIG_NATIVE_STAT_SOURCES["ton.gram"]!;
    const pin = { poolAddress: src.pinnedPoolAddress!, baseAddress: src.pinnedPoolBaseAddress!, quoteAddress: src.pinnedPoolQuoteAddress! };
    const payload = (pool: string, base: string, quote: string) => ({
      data: [{ id: `ton_${pool}`, attributes: { address: pool, name: "USDT / GRAM", reserve_in_usd: "1234567", volume_usd: { h1: "100", h24: "5000" }, transactions: { h24: { buys: 30, sells: 12 } } }, relationships: { base_token: { data: { id: "ton_base" } }, quote_token: { data: { id: "ton_quote" } } } }],
      included: [{ id: "ton_base", attributes: { address: base } }, { id: "ton_quote", attributes: { address: quote } }],
    });
    const s = parseGeckoPinnedPoolStats(payload(pin.poolAddress, pin.baseAddress, pin.quoteAddress), pin);
    assert.deepEqual([s.volume24hUsd, s.poolLiquidityUsd, s.txns24h, s.poolAddress], [5000, 1234567, 42, pin.poolAddress]);
    assert.deepEqual(parseGeckoPinnedPoolStats(payload("EQwrong", pin.baseAddress, pin.quoteAddress), pin).volume24hUsd, null);
    assert.deepEqual(parseGeckoPinnedPoolStats(payload(pin.poolAddress, "EQcopycat", pin.quoteAddress), pin).volume24hUsd, null);
    assert.deepEqual(parseGeckoPinnedPoolStats(payload(pin.poolAddress, pin.baseAddress, "EQcopycat"), pin).volume24hUsd, null);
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
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null });
    const s = parseGeckoTokenStats(geckoPayload({ volume_usd: { h24: "-5" } }, { volume_usd: { h1: "junk", h24: "1e30" }, price_change_percentage: { h1: "99999", h24: null } }), WETH);
    assert.equal(s.volume24hUsd, null);
    assert.equal(s.volume1hUsd, null);
    assert.equal(s.change1hPct, null);
    assert.equal(s.change24hPct, null);
    assert.deepEqual(parseGeckoTokenStats(null, WETH),
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null });
    assert.deepEqual(parseGeckoTokenStats({ data: "junk" }, WETH),
      { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null });
  });
});

describe("coingecko quotes (fresh price + true global MC only)", () => {
  const prices = { "eth.eth": 1469.56, "bsc.bnb": 442.25, "btc.btc": 90_000, "ton.gram": 0.72 };

  it("accepts real global quotes for the big four", () => {
    const quotes = parseCoinGeckoNativeQuotes(cgPayload(), prices, NOW);
    assert.deepEqual(quotes["eth.eth"], { priceUsd: 1469.56, marketCapUsd: 177_000_000_000, change24hPct: -2.3 });
    assert.equal(quotes["bsc.bnb"]!.marketCapUsd, 60_000_000_000);
    assert.equal(quotes["btc.btc"]!.marketCapUsd, 1_790_000_000_000);
    assert.equal(quotes["ton.gram"]!.marketCapUsd, 3_700_000_000);
  });

  it("wrapped-mcap pose is rejected by the implied-supply guard", () => {
    // WETH's ~$3B wrapped cap at ETH's price implies ~2M ETH — not ETH's supply.
    const quotes = parseCoinGeckoNativeQuotes(cgPayload({ market_cap: 3_000_000_000 }), prices, NOW);
    assert.equal(quotes["eth.eth"], null);
    // WBTC-scale cap posing as BTC, WBNB-scale posing as BNB.
    const quotes2 = parseCoinGeckoNativeQuotes([
      cgRow("bitcoin", 90_000, 12_000_000_000),
      cgRow("binancecoin", 442.25, 2_000_000_000),
    ], prices, NOW);
    assert.equal(quotes2["btc.btc"], null);
    assert.equal(quotes2["bsc.bnb"], null);
  });

  it("stale, future, price-mismatched, missing-price and malformed quotes dash", () => {
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ last_updated_at: NOW / 1000 - 7200 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ last_updated_at: NOW / 1000 + 7200 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ current_price: 15 }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload(), { ...prices, "eth.eth": null }, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ market_cap: "junk" }), prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(null, prices, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ market_cap: -1 }), prices, NOW)["eth.eth"], null);
  });

  it("NaN/Infinity never parse as a quote, price, timestamp, volume or change", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ market_cap: bad }), prices, NOW)["eth.eth"], null);
      assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ current_price: bad }), prices, NOW)["eth.eth"], null);
      assert.equal(parseCoinGeckoNativeQuotes(cgPayload({ last_updated_at: bad }), prices, NOW)["eth.eth"], null);
      const s = parseGeckoTokenStats(
        geckoPayload({ volume_usd: { h24: bad } }, { volume_usd: { h1: bad }, price_change_percentage: { h1: bad, h24: bad } }),
        WETH,
      );
      assert.deepEqual(s, { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null, priceUsd: 1469.56 });
    }
  });

  it("GRAM wrapped-scale pose dashes; ton.ton alias reads the same GRAM quote", () => {
    const pose = [cgRow("the-open-network", 0.72, 200_000_000)];
    assert.equal(parseCoinGeckoNativeQuotes(pose, { ...prices, "ton.ton": 0.72 }, NOW)["ton.gram"], null);
    const quotes = parseCoinGeckoNativeQuotes(cgPayload(), { ...prices, "ton.ton": 0.72 }, NOW);
    assert.equal(quotes["ton.ton"]!.marketCapUsd, 3_700_000_000);
    assert.deepEqual(quotes["ton.ton"], quotes["ton.gram"]);
  });
});

describe("enrichment scope", () => {
  const stats = { "eth.eth": { volume1hUsd: 1, volume24hUsd: 2, change1hPct: 0.1, change24hPct: -0.2, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null } };
  const quotes = { "eth.eth": { priceUsd: 1471.25, marketCapUsd: 177_000_000_000, change24hPct: -2.3 } };

  it("fresh quote price replaces catalog price, fills nulls; Solana and pool rows untouched", () => {
    const sol = coin({ id: "sol:x", network: "sol", symbol: "SOL", xchainTarget: null, native: false });
    const poolRow = coin({ id: "eth:0xpool", native: false, volume24hUsd: 99, marketCapUsd: 88 });
    const [eth, solOut, poolOut] = enrichBigNativeCoins([coin({}), sol, poolRow], stats, quotes);
    assert.equal(eth!.priceUsd, 1471.25); // fresh CoinGecko, not catalog 1469.56
    assert.equal(eth!.marketCapUsd, 177_000_000_000);
    assert.equal(eth!.volume24hUsd, 2);
    assert.equal(eth!.change24hPct, -0.2); // GeckoTerminal change beats the CoinGecko fallback
    assert.equal(solOut, sol);
    assert.equal(poolOut, poolRow);
  });

  it("unknown stats keep the dash", () => {
    const [eth] = enrichBigNativeCoins([coin({})], {}, {});
    assert.equal(eth!.marketCapUsd, null);
    assert.equal(eth!.volume24hUsd, null);
  });

  it("L3: same exact address on the wrong network enriches nothing", () => {
    // Identity is network + contract: a BSC row carrying LINK's Ethereum
    // contract string and eth.link target is a different coin.
    const link = BIG_NATIVE_STAT_SOURCES["eth.link"]!;
    const row = (network: string): MarketCoin => coin({
      id: `${network}:${link.address}`, network, address: link.address, symbol: "LINK",
      name: "Chainlink", priceUsd: 20, xchainTarget: "eth.link", native: false,
    });
    const linkStats = { "eth.link": { volume1hUsd: 1, volume24hUsd: 2, change1hPct: 0.1, change24hPct: -0.2, txns24h: 3, poolLiquidityUsd: 4, poolName: null, poolAddress: null, tokenMarketCapUsd: 14_000_000_000 } };
    const [wrongNetwork, rightNetwork] = enrichBigNativeCoins([row("bsc"), row("eth")], linkStats, {});
    assert.equal(wrongNetwork!.volume24hUsd, null);
    assert.equal(wrongNetwork!.marketCapUsd, null);
    assert.equal(rightNetwork!.volume24hUsd, 2);
    assert.equal(rightNetwork!.marketCapUsd, 14_000_000_000);
  });
});

describe("price freshness (catalog lag vs proven CoinGecko quote)", () => {
  it("baseline: catalog-lagged ETH price loses to fresh quote; dashed change falls back", () => {
    // Joe's screenshot shape: ETH $1,463.55 catalog, change —, fresh MC.
    const eth = coin({ priceUsd: 1463.55, volume24hUsd: 496_000_000 });
    const payload = [cgRow("ethereum", 1469.56, 178_000_000_000)];
    const quotes = parseCoinGeckoNativeQuotes(payload, { "eth.eth": eth.priceUsd }, NOW);
    const gtDashed = { "eth.eth": { volume1hUsd: null, volume24hUsd: 496_000_000, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null } };
    const [out] = enrichBigNativeCoins([eth], gtDashed, quotes);
    assert.equal(out!.priceUsd, 1469.56);
    assert.equal(out!.change24hPct, -2.3);
    assert.equal(out!.marketCapUsd, 178_000_000_000);
  });

  it("BNB/BTC/GRAM fresh prices replace catalog lag the same way", () => {
    const rows = [
      coin({ id: "bsc:native:BNB", network: "bsc", symbol: "BNB", name: "BNB", priceUsd: 440.2, xchainTarget: "bsc.bnb" }),
      coin({ id: "btc:native:BTC", network: "btc", symbol: "BTC", name: "Bitcoin", priceUsd: 45_067, xchainTarget: "btc.btc" }),
      coin({ id: "ton:native:GRAM", network: "ton", symbol: "GRAM", name: "Gram", priceUsd: 0.71, xchainTarget: "ton.gram" }),
    ];
    const payload = [
      cgRow("binancecoin", 442.25, 58_000_000_000, { price_change_percentage_24h: 0.8 }),
      cgRow("bitcoin", 45_341, 910_000_000_000, { price_change_percentage_24h: 0.06 }),
      cgRow("the-open-network", 0.72, 3_700_000_000, { price_change_percentage_24h: -1.1 }),
    ];
    const quotes = parseCoinGeckoNativeQuotes(payload,
      { "bsc.bnb": 440.2, "btc.btc": 45_067, "ton.gram": 0.71 }, NOW);
    const out = enrichBigNativeCoins(rows, {}, quotes);
    assert.deepEqual(out.map((c) => c.priceUsd), [442.25, 45_341, 0.72]);
    assert.deepEqual(out.map((c) => c.change24hPct), [0.8, 0.06, -1.1]);
  });

  it("change fallback only when GeckoTerminal dashes; the row's own change wins over both", () => {
    const quotes = { "eth.eth": { priceUsd: 1471.25, marketCapUsd: 177_000_000_000, change24hPct: -2.3 } };
    const gt = { "eth.eth": { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: -2.31, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null } };
    assert.equal(enrichBigNativeCoins([coin({})], gt, quotes)[0]!.change24hPct, -2.31);
    assert.equal(enrichBigNativeCoins([coin({ change24hPct: 5 })], gt, quotes)[0]!.change24hPct, 5);
    const gtDashed = { "eth.eth": { volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null, txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null } };
    assert.equal(enrichBigNativeCoins([coin({})], gtDashed, quotes)[0]!.change24hPct, -2.3);
  });

  it("stale or future CoinGecko price is rejected; catalog price and dash stay", () => {
    const eth = coin({ priceUsd: 1463.55 });
    for (const at of [NOW / 1000 - 3601, NOW / 1000 + 301]) {
      const quotes = parseCoinGeckoNativeQuotes(cgPayload({ last_updated_at: at }), { "eth.eth": 1463.55 }, NOW);
      assert.equal(quotes["eth.eth"], null);
      const [out] = enrichBigNativeCoins([eth], {}, quotes);
      // Catalog price stands, now labelled delayed (Joe, 2027-01-02:
      // it posed live beside Home's fresh price); change still dashes.
      assert.equal(out!.priceUsd, 1463.55);
      assert.equal(out!.priceDelayed, true);
      assert.equal(out!.change24hPct, null);
    }
    // Exactly at the #442 serve-time bound still counts as fresh.
    const edge = parseCoinGeckoNativeQuotes(cgPayload({ last_updated_at: NOW / 1000 - 3600 }), { "eth.eth": 1463.55 }, NOW);
    assert.equal(edge["eth.eth"]!.priceUsd, 1469.56);
  });

  it("cross-check and implied-supply guard trips reject the whole quote", () => {
    const eth = coin({ priceUsd: 1463.55 });
    // CoinGecko price 2x / 0.5x the catalog row: not proven the same coin.
    for (const current_price of [2927.1, 731.78]) {
      const quotes = parseCoinGeckoNativeQuotes(cgPayload({ current_price }), { "eth.eth": 1463.55 }, NOW);
      assert.equal(quotes["eth.eth"], null);
      const [out] = enrichBigNativeCoins([eth], {}, quotes);
      assert.equal(out!.priceUsd, 1463.55); // catalog stands, labelled delayed
      assert.equal(out!.priceDelayed, true);
    }
    // Fresh price but wrapped-scale cap: implied supply trips, price not taken.
    const pose = parseCoinGeckoNativeQuotes(cgPayload({ market_cap: 3_000_000_000 }), { "eth.eth": 1463.55 }, NOW);
    assert.equal(pose["eth.eth"], null);
    assert.equal(enrichBigNativeCoins([eth], {}, pose)[0]!.priceUsd, 1463.55);
    // No catalog price = no cross-check = no quote, never a price from nothing.
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload(), { "eth.eth": null }, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes(cgPayload(), {}, NOW)["eth.eth"], null);
  });

  it("malformed fields: bad price/cap/timestamp kill the quote, bad change nulls only itself", () => {
    for (const over of [
      { current_price: "junk" }, { current_price: 0 }, { current_price: -5 }, { current_price: Number.NaN },
      { market_cap: "junk" }, { last_updated_at: "junk" }, { last_updated_at: null },
    ]) {
      assert.equal(parseCoinGeckoNativeQuotes(cgPayload(over), { "eth.eth": 1463.55 }, NOW)["eth.eth"], null, JSON.stringify(over));
    }
    for (const badChange of ["junk", Number.NaN, 99_999, null]) {
      const q = parseCoinGeckoNativeQuotes(cgPayload({ price_change_percentage_24h: badChange }), { "eth.eth": 1463.55 }, NOW)["eth.eth"];
      assert.equal(q!.priceUsd, 1469.56); // proven price/MC stand
      assert.equal(q!.change24hPct, null); // change dashes, never invented
    }
    assert.equal(parseCoinGeckoNativeQuotes(null, { "eth.eth": 1463.55 }, NOW)["eth.eth"], null);
    assert.equal(parseCoinGeckoNativeQuotes([{ id: "ethereum" }], { "eth.eth": 1463.55 }, NOW)["eth.eth"], null);
  });

  it("no proven quote and no stats: catalog price stands, labelled delayed", () => {
    const eth = coin({ priceUsd: 1463.55 });
    for (const quotes of [{ "eth.eth": null }, {}]) {
      const [out] = enrichBigNativeCoins([eth], {}, quotes);
      assert.equal(out!.priceUsd, 1463.55);
      assert.equal(out!.priceDelayed, true);
      assert.equal(out!.volume24hUsd, null);
    }
  });
});

describe("server loader (budget, cache, stale bounds)", () => {
  const prices = { "eth.eth": 1469.56 };

  it("budget-denied CoinGecko dashes quote (catalog price stays) but Gecko vol/change survive", async () => {
    clearBigNativeStatsCache();
    const out = await loadBigNativeStats(["eth.eth"], prices, {
      now: () => NOW,
      fetchJson: async (url) => (url.includes("geckoterminal") ? geckoPayload() : cgPayload()),
      spendCoinGecko: async () => false,
      spendGecko: async () => true,
    });
    assert.equal(out.quotes["eth.eth"], null);
    assert.equal(out.stats["eth.eth"]!.volume24hUsd, 812_345_678);
  });


  it("price/MC/change ride one budgeted call: extra fields, zero extra spends", async () => {
    clearBigNativeStatsCache();
    let cgSpends = 0;
    const cgUrls: string[] = [];
    const deps = {
      now: () => NOW,
      fetchJson: async (url: string) => {
        if (url.includes("geckoterminal")) return geckoPayload();
        cgUrls.push(url);
        return cgPayload();
      },
      spendCoinGecko: async () => { cgSpends += 1; return true; },
      spendGecko: async () => true,
    };
    const out = await loadBigNativeStats(["eth.eth"], { "eth.eth": 1463.55 }, deps);
    assert.equal(cgSpends, 1);
    assert.equal(cgUrls.length, 1);
    assert.ok(cgUrls[0]!.includes("/coins/markets?"), cgUrls[0]);
    assert.ok(cgUrls[0]!.includes("vs_currency=usd"), cgUrls[0]);
    assert.ok(cgUrls[0]!.includes("price_change_percentage=24h"), cgUrls[0]);
    assert.ok(cgUrls[0]!.includes("trust-wallet-token"), cgUrls[0]);
    assert.deepEqual(out.quotes["eth.eth"],
      { priceUsd: 1469.56, marketCapUsd: 177_000_000_000, change24hPct: -2.3 });
    await loadBigNativeStats(["eth.eth"], { "eth.eth": 1463.55 }, deps);
    assert.equal(cgSpends, 1); // cached within TTL: still no extra spend
    assert.equal(cgUrls.length, 1);
  });

  it("budget-denied GeckoTerminal dashes vol/change; quote still lands", async () => {
    clearBigNativeStatsCache();
    const out = await loadBigNativeStats(["eth.eth"], prices, {
      now: () => NOW,
      fetchJson: async (url) => (url.includes("geckoterminal") ? geckoPayload() : cgPayload()),
      spendCoinGecko: async () => true,
      spendGecko: async () => false,
    });
    assert.equal(out.stats["eth.eth"]!.volume24hUsd, null);
    assert.equal(out.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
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
    assert.equal(first.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
    const afterFirst = calls;
    await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 60_000));
    assert.equal(calls, afterFirst); // cached, no new upstream spend
    fail = true;
    const stale = await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 20 * 60_000));
    assert.equal(stale.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000); // bounded stale-on-failure
    const dashed = await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 3 * 60 * 60_000));
    assert.equal(dashed.quotes["eth.eth"]?.marketCapUsd ?? null, null); // past the bound: dash, never ancient
    assert.equal(dashed.stats["eth.eth"]!.volume24hUsd, null);
  });

  it("M1: failing CoinGecko cannot burn the shared budget — bounded spends over 3h of builds", async () => {
    clearBigNativeStatsCache();
    let cgSpends = 0;
    let cgCalls = 0;
    // One feed build a minute for 3 hours while CoinGecko is down. The old
    // 60s fail-retry spent ~181 shared-budget units here (~968/day, starving
    // Token Check/Radar); the fix must keep this to a small bounded cadence.
    for (let minute = 0; minute <= 180; minute += 1) {
      const out = await loadBigNativeStats(["eth.eth"], prices, {
        now: () => NOW + minute * 60_000,
        fetchJson: async (url: string) => {
          if (url.includes("geckoterminal")) return geckoPayload();
          cgCalls += 1;
          throw new Error("coingecko down");
        },
        spendCoinGecko: async () => { cgSpends += 1; return true; },
        spendGecko: async () => true,
      });
      assert.equal(out.quotes["eth.eth"], null);
    }
    assert.ok(cgSpends <= 12, `expected <=12 CoinGecko spends in 3h of failures, got ${cgSpends}`);
    assert.equal(cgCalls, cgSpends); // every spend is one call, no hidden extra attempts
  });

  it("M1: CoinGecko spends carry a day sub-ceiling under the shared CoinGecko budget", () => {
    const ops = marketMcBudgetOps("demo");
    const day = ops.find((op) => op.key === "cg:marketmc:day");
    assert.ok(day, "cg:marketmc:day sub-ceiling missing");
    assert.ok(day.limit <= 200, `day sub-ceiling ${day.limit} too high to protect Token Check/Radar`);
    assert.equal(day.windowMs, 24 * 60 * 60_000);
    assert.ok(ops.some((op) => op.key === "upstream:day:coingecko")); // still spends the shared budget
    assert.ok(ops.some((op) => op.key === "upstream:hour:coingecko"));
  });

  it("single-flight: concurrent builds share one CoinGecko spend and call", async () => {
    clearBigNativeStatsCache();
    let cgSpends = 0;
    let cgCalls = 0;
    let release!: (v: unknown) => void;
    const gate = new Promise<unknown>((resolve) => { release = resolve; });
    const deps = {
      now: () => NOW,
      fetchJson: async (url: string) => {
        if (url.includes("geckoterminal")) return geckoPayload();
        cgCalls += 1;
        return gate;
      },
      spendCoinGecko: async () => { cgSpends += 1; return true; },
      spendGecko: async () => true,
    };
    const builds = Array.from({ length: 5 }, () => loadBigNativeStats(["eth.eth"], prices, deps));
    release(cgPayload());
    const outs = await Promise.all(builds);
    assert.equal(cgSpends, 1);
    assert.equal(cgCalls, 1);
    for (const out of outs) assert.equal(out.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
  });

  it("L4: a build joining a failing CoinGecko refresh gets bounded stale, not a dash", async () => {
    clearBigNativeStatsCache();
    const ok = {
      now: () => NOW,
      fetchJson: async (url: string) => (url.includes("geckoterminal") ? geckoPayload() : cgPayload()),
      spendCoinGecko: async () => true,
      spendGecko: async () => true,
    };
    assert.equal((await loadBigNativeStats(["eth.eth"], prices, ok)).quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
    let reject!: (e: Error) => void;
    const gate = new Promise<unknown>((_resolve, rej) => { reject = rej; });
    const failing = {
      now: () => NOW + 20 * 60_000,
      fetchJson: async (url: string) => (url.includes("geckoterminal") ? geckoPayload() : gate),
      spendCoinGecko: async () => true,
      spendGecko: async () => true,
    };
    const owner = loadBigNativeStats(["eth.eth"], prices, failing);
    const joiner = loadBigNativeStats(["eth.eth"], prices, failing);
    reject(new Error("down"));
    const [ownerOut, joinerOut] = await Promise.all([owner, joiner]);
    assert.equal(ownerOut.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
    assert.equal(joinerOut.quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
  });

  it("L1: total displayed quote age stays within 60m, fetch lag included", async () => {
    clearBigNativeStatsCache();
    // CoinGecko timestamp already 55m old at fetch: accepted then, but a
    // stale-serve 10m later would display a 65m-old price/MC — must dash.
    const oldPayload = cgPayload({ last_updated_at: NOW / 1000 - 55 * 60 });
    let fail = false;
    const deps = (at: number) => ({
      now: () => at,
      fetchJson: async (url: string) => {
        if (url.includes("geckoterminal")) return geckoPayload();
        if (fail) throw new Error("down");
        return oldPayload;
      },
      spendCoinGecko: async () => true,
      spendGecko: async () => true,
    });
    assert.equal((await loadBigNativeStats(["eth.eth"], prices, deps(NOW))).quotes["eth.eth"]?.marketCapUsd ?? null, 177_000_000_000);
    fail = true;
    const later = await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 10 * 60_000));
    assert.equal(later.quotes["eth.eth"]?.marketCapUsd ?? null, null);
  });

  it("#590 Medium: Gecko 429 spends once and calls once — no retry inside one budget spend", async () => {
    clearBigNativeStatsCache();
    // Real default fetch path (no injected fetchJson): stub global fetch
    // so attempts inside defaultFetchJson are what gets counted. A 429
    // storm must not turn one shared-budget spend into 3 upstream calls.
    const realFetch = globalThis.fetch;
    let geckoSpends = 0;
    let geckoCalls = 0;
    let cgSpends = 0;
    let cgCalls = 0;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("geckoterminal")) geckoCalls += 1;
      else cgCalls += 1;
      return new Response("rate limited", { status: 429 });
    }) as typeof fetch;
    const deps = (at: number) => ({
      now: () => at,
      config: { plan: "demo" as const, baseUrl: "https://cg.test/api/v3", headers: {} },
      spendGecko: async () => { geckoSpends += 1; return true; },
      spendCoinGecko: async () => { cgSpends += 1; return true; },
    });
    try {
      const out = await loadBigNativeStats(["eth.eth"], prices, deps(NOW));
      assert.equal(geckoSpends, 1);
      assert.equal(geckoCalls, 1, "one Gecko budget spend = one upstream call, even on 429");
      assert.equal(cgSpends, 1);
      assert.equal(cgCalls, 1);
      assert.equal(out.stats["eth.eth"]!.volume24hUsd, null); // honest dash, never invented
      assert.equal(out.quotes["eth.eth"], null);
      // Fail-retry preserved: inside 60s no new spend or call on either leg.
      await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 30_000));
      assert.deepEqual([geckoSpends, geckoCalls, cgSpends, cgCalls], [1, 1, 1, 1]);
      // Past the Gecko 60s fail-retry exactly one more spend + one call;
      // CoinGecko still rides its 20m backoff.
      await loadBigNativeStats(["eth.eth"], prices, deps(NOW + 61_000));
      assert.deepEqual([geckoSpends, geckoCalls, cgSpends, cgCalls], [2, 2, 1, 1]);
    } finally {
      globalThis.fetch = realFetch;
      clearBigNativeStatsCache();
    }
  });

  it("L2: enrichment is time-boxed — a hung upstream dashes instead of blocking the feed", async () => {
    clearBigNativeStatsCache();
    const hung = new Promise<unknown>(() => {});
    const out = await Promise.race([
      loadBigNativeStats(["eth.eth"], prices, {
        now: () => NOW,
        deadlineMs: 25,
        fetchJson: async () => hung,
        spendCoinGecko: async () => true,
        spendGecko: async () => true,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000)),
    ]);
    assert.notEqual(out, null, "loadBigNativeStats blocked past its deadline");
    assert.equal(out!.quotes["eth.eth"]?.marketCapUsd ?? null, null);
    assert.equal(out!.stats["eth.eth"]!.volume24hUsd, null);
    clearBigNativeStatsCache();
  });
});
