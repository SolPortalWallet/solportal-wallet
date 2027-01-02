// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe, 2027-01-02 live Practice test: BNB Chain Market every Vol dashed,
 * BNB detail pool stats dashed, ETH price differed Home vs Market, gold
 * card art escaped its card after scroll/nav. Root causes proved live:
 * the GeckoTerminal stats leg fails intermittently in prod, the dashed
 * feed was then cached 45s with a 60s stats backoff, and the client
 * fetched once and never retried — waiting could never resolve a dash.
 * ETH Market fell back to the hour-cached catalog price unlabelled
 * beside Home's fresh Portal-mint price. soETH is the depegged legacy
 * Sollet wrapped mint (exact mint below), a different asset from both
 * native ETH and Ether (Portal), priced by its own market.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { enrichBigNativeCoins, parseGeckoTokenStats, type BigNativeStats } from "./market-native-stats.ts";
import { feedCacheTtlMs, marketStatsRetryDelayMs } from "./market-stats-retry.ts";
import { legacyBridgeLabel } from "./token-picker.ts";
import type { MarketCoin } from "./market-coins.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

function coin(partial: Partial<MarketCoin>): MarketCoin {
  return {
    id: "bsc:native:BNB", network: "bsc", address: null, symbol: "BNB", name: "BNB",
    image: null, decimals: 18, verified: true, priceUsd: 445.38,
    change1hPct: null, change24hPct: null, volume1hUsd: null, volume24hUsd: null,
    marketCapUsd: null, txns1h: null, txns24h: null,
    xchainTarget: "bsc.bnb", native: true, rank: 500, ...partial,
  };
}

const stats = (partial: Partial<BigNativeStats>): BigNativeStats => ({
  volume1hUsd: null, volume24hUsd: null, change1hPct: null, change24hPct: null,
  txns24h: null, poolLiquidityUsd: null, poolName: null, poolAddress: null, ...partial,
});

describe("BNB dashes: a transient stats failure must not stick", () => {
  it("dashed big-native enrichment caches only briefly, populated feed keeps full TTL", () => {
    assert.equal(feedCacheTtlMs([coin({})]), 5_000);
    assert.equal(feedCacheTtlMs([coin({ volume24hUsd: 250_401_387 })]), 45_000);
    // Solana-only / non-enriched rows never shorten the feed cache.
    assert.equal(feedCacheTtlMs([coin({ network: "sol", xchainTarget: null, native: false })]), 45_000);
    assert.equal(feedCacheTtlMs([]), 45_000);
  });

  it("client retry is bounded and only for dashed enriched rows", () => {
    assert.equal(marketStatsRetryDelayMs([coin({})], 0), 6_000);
    assert.equal(marketStatsRetryDelayMs([coin({})], 1), 14_000);
    assert.equal(marketStatsRetryDelayMs([coin({})], 2), null);
    assert.equal(marketStatsRetryDelayMs([coin({ volume24hUsd: 1 })], 0), null);
    assert.equal(marketStatsRetryDelayMs([coin({ network: "sol", xchainTarget: null })], 0), null);
  });

  it("exact-contract aggregate Vol replaces a single pool row's Vol (one definition per list)", () => {
    const usdt = coin({
      id: "bsc:0x55d398326f99059ff775485246999027b3197955", symbol: "USDT", name: "Tether USD",
      address: "0x55d398326f99059fF775485246999027B3197955", native: false,
      xchainTarget: "bsc.usdt", priceUsd: 0.999276, volume24hUsd: 190_692_658,
    });
    const [out] = enrichBigNativeCoins([usdt], { "bsc.usdt": stats({ volume24hUsd: 6_380_274_451 }) }, {});
    assert.equal(out!.volume24hUsd, 6_380_274_451);
    // No stats answer: the pool row's own Vol stands, never a fake zero.
    const [kept] = enrichBigNativeCoins([usdt], {}, {});
    assert.equal(kept!.volume24hUsd, 190_692_658);
  });
});

describe("ETH price: fresh legs first, catalog fallback labelled delayed", () => {
  const eth = () => coin({
    id: "eth:native:ETH", network: "eth", symbol: "ETH", name: "Ethereum",
    xchainTarget: "eth.eth", priceUsd: 1511.72,
  });

  it("GeckoTerminal exact-contract price fills when the CoinGecko quote is missing", () => {
    const [out] = enrichBigNativeCoins([eth()], { "eth.eth": stats({ volume24hUsd: 1, priceUsd: 1499.99 }) }, {});
    assert.equal(out!.priceUsd, 1499.99);
    assert.equal(out!.priceDelayed ?? false, false);
  });

  it("a wild GeckoTerminal price is refused; catalog stands labelled delayed", () => {
    const [out] = enrichBigNativeCoins([eth()], { "eth.eth": stats({ volume24hUsd: 1, priceUsd: 15 }) }, {});
    assert.equal(out!.priceUsd, 1511.72);
    assert.equal(out!.priceDelayed, true);
  });

  it("no fresh leg at all: catalog price is labelled delayed, never poses live", () => {
    const [out] = enrichBigNativeCoins([eth()], {}, {});
    assert.equal(out!.priceUsd, 1511.72);
    assert.equal(out!.priceDelayed, true);
  });

  it("proven CoinGecko quote still wins and is not delayed", () => {
    const [out] = enrichBigNativeCoins([eth()], { "eth.eth": stats({ priceUsd: 1499.99 }) },
      { "eth.eth": { priceUsd: 1500.5, marketCapUsd: 180_000_000_000, change24hPct: -2 } });
    assert.equal(out!.priceUsd, 1500.5);
    assert.equal(out!.priceDelayed ?? false, false);
  });

  it("copycat contract enriches nothing, delayed label included", () => {
    const copycat = coin({
      network: "bsc", symbol: "USDT", native: false, xchainTarget: "bsc.usdt",
      address: "0x000000000000000000000000000000000000dEaD", priceUsd: 1,
    });
    const [out] = enrichBigNativeCoins([copycat], { "bsc.usdt": stats({ volume24hUsd: 5, priceUsd: 1 }) }, {});
    assert.equal(out, copycat);
  });

  it("parser reads the exact token's price_usd, junk dashes", () => {
    const addr = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
    const payload = (price: unknown) => ({
      data: [{ id: "bsc_x", attributes: { address: addr, price_usd: price, volume_usd: { h24: "250401387" } }, relationships: { top_pools: { data: [] } } }],
      included: [],
    });
    assert.equal(parseGeckoTokenStats(payload("445.38"), addr).priceUsd, 445.38);
    assert.equal(parseGeckoTokenStats(payload("junk"), addr).priceUsd ?? null, null);
    assert.equal(parseGeckoTokenStats(payload("-5"), addr).priceUsd ?? null, null);
    // A different token's price never prices this contract.
    assert.equal(parseGeckoTokenStats(payload("445.38"), "0x55d398326f99059fF775485246999027B3197955").priceUsd ?? null, null);
  });
});

describe("soETH is a legacy Sollet bridge mint, labelled by exact mint", () => {
  it("exact soETH mint gets the legacy label; Portal ETH and lookalikes do not", () => {
    assert.match(legacyBridgeLabel("2FPyTwcZLUg1MDrwsyoP4D6s1tM7hAkHYRjkNb5w6Pxk") ?? "", /Sollet/);
    assert.equal(legacyBridgeLabel("7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"), null);
    assert.equal(legacyBridgeLabel("2FPyTwcZLUg1MDrwsyoP4D6s1tM7hAkHYRjkNb5w6Pxk2"), null);
    assert.equal(legacyBridgeLabel(null), null);
  });
});

describe("gold card art containment hardening", () => {
  const balance = read("../../components/vela/balance-card.tsx");
  const more = read("../../components/vela/more-view.tsx");

  it("art wrappers carry a compositor clip-path matching the card radius", () => {
    assert.match(balance, /data-card-art[^>]*\[clip-path:inset\(0_round_28px\)\]/);
    assert.match(more, /data-profile-card-art[^>]*\[clip-path:inset\(0_round_1\.25rem\)\]/);
  });

  it("no backdrop-blur inside the clipped card surfaces (clip-escape trigger)", () => {
    assert.equal(/className="[^"]*backdrop-blur/.test(balance), false);
    const profile = more.slice(more.indexOf("function ProfileCard"));
    assert.equal(profile.includes("backdrop-blur-sm"), false);
  });
});
