// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Other-ecosystem coin detail stats (Joe, 2026-12-30): HOLDERS dashes
 * forever on BNB/ETH/BTC/GRAM/USDC/USDT, so that box becomes
 * TRANSACTIONS 24H from the exact target-id feed row; POOL LIQUIDITY is
 * the one GeckoTerminal pool proven for the pinned identity, never a
 * symbol match, never summed, dash when unread or spoof-shaped. Stat
 * boxes explain themselves in plain words. Solana Holders is unchanged.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coinDetailStatExplain, coinDetailStats } from "./coin-detail.ts";
import { parseGeckoPools } from "./market-coins.ts";
import { BIG_NATIVE_STAT_SOURCES, enrichBigNativeCoins, parseGeckoTokenStats } from "./market-native-stats.ts";
import { parseOtherCoinStats } from "./other-coin-stats.ts";
import type { MarketCoin } from "./market-coins.ts";

const WETH = BIG_NATIVE_STAT_SOURCES["eth.eth"]!.address;
const USDT_ETH = "0xdAC17F958D2ee523a2206206994597C13D831ec7";

/** tokens/multi?include=top_pools for WETH; pool side configurable. */
function geckoPayload(poolOver: Record<string, unknown> = {}, sides: "base" | "quote" | "neither" | "both" = "base") {
  const base = sides === "base" || sides === "both" ? `eth_${WETH.toLowerCase()}` : `eth_${USDT_ETH.toLowerCase()}`;
  const quote = sides === "quote" || sides === "both" ? `eth_${WETH.toLowerCase()}` : `eth_${USDT_ETH.toLowerCase()}`;
  return {
    data: [{
      id: `eth_${WETH.toLowerCase()}`, type: "token",
      attributes: { address: WETH, symbol: "WETH", volume_usd: { h24: "812345678" } },
      relationships: { top_pools: { data: [{ id: "eth_0xpool1", type: "pool" }] } },
    }],
    included: [{
      id: "eth_0xpool1", type: "pool",
      attributes: {
        address: "0xpool1", name: "WETH / USDT 0.05%", reserve_in_usd: "90000000",
        volume_usd: { h1: "21000000", h24: "500000000" },
        price_change_percentage: { h1: "0.42", h24: "-2.31" },
        transactions: { h24: { buys: 12000, sells: 9000 } },
        ...poolOver,
      },
      relationships: {
        base_token: { data: { id: sides === "neither" ? "eth_0xother" : base } },
        quote_token: { data: { id: sides === "neither" ? "eth_0xother2" : quote } },
      },
    }, {
      id: `eth_${USDT_ETH.toLowerCase()}`, type: "token",
      attributes: { address: USDT_ETH, symbol: "USDT" },
    }],
  };
}

describe("big-native pool liquidity + txns from the already-fetched GeckoTerminal payload", () => {
  it("proven base-side top pool fills liquidity, txns, pool name/address", () => {
    const s = parseGeckoTokenStats(geckoPayload(), WETH);
    assert.equal(s.poolLiquidityUsd, 90_000_000);
    assert.equal(s.txns24h, 21_000);
    assert.equal(s.poolAddress, "0xpool1");
    assert.equal(s.poolName, "WETH / USDT 0.05%");
  });

  it("proven quote-side top pool still counts (reserve/txns are the pool's, either side)", () => {
    const s = parseGeckoTokenStats(geckoPayload(), WETH);
    assert.equal(s.poolLiquidityUsd, 90_000_000);
    const q = parseGeckoTokenStats(geckoPayload({}, "quote"), WETH);
    assert.equal(q.poolLiquidityUsd, 90_000_000);
    assert.equal(q.txns24h, 21_000);
    assert.equal(q.change24hPct, null, "quote-side change stays dashed");
  });

  it("wrong pool: pinned contract on neither side, or impossibly both, dashes liquidity+txns", () => {
    for (const sides of ["neither", "both"] as const) {
      const s = parseGeckoTokenStats(geckoPayload({}, sides), WETH);
      assert.equal(s.poolLiquidityUsd, null, sides);
      assert.equal(s.txns24h, null, sides);
      assert.equal(s.poolAddress, null, sides);
    }
  });

  it("copycat token row never counts: wrong contract identity dashes everything pool-shaped", () => {
    const s = parseGeckoTokenStats(geckoPayload(), "0x0000000000000000000000000000000000000001");
    assert.equal(s.poolLiquidityUsd, null);
    assert.equal(s.txns24h, null);
  });

  it("zero/missing/spoof-shaped reserve dashes; zero txns dash, never 0", () => {
    assert.equal(parseGeckoTokenStats(geckoPayload({ reserve_in_usd: "0" }), WETH).poolLiquidityUsd, null);
    assert.equal(parseGeckoTokenStats(geckoPayload({ reserve_in_usd: null }), WETH).poolLiquidityUsd, null);
    // Spoof shape: billions claimed, near-zero real volume (the SOL/USDC trap).
    const spoof = parseGeckoTokenStats(
      geckoPayload({ reserve_in_usd: "5000000000", volume_usd: { h1: "10", h24: "1000" } }), WETH);
    assert.equal(spoof.poolLiquidityUsd, null);
    assert.equal(parseGeckoTokenStats(geckoPayload({ transactions: { h24: { buys: 0, sells: 0 } } }), WETH).txns24h, null);
    assert.equal(parseGeckoTokenStats(geckoPayload({ transactions: null }), WETH).txns24h, null);
    assert.equal(parseGeckoTokenStats(geckoPayload({ transactions: { h24: { buys: 5 } } }), WETH).txns24h, null,
      "half a count is not a count");
  });

  it("enrich carries txns/liquidity/pool onto the exact native row only", () => {
    const eth: MarketCoin = {
      id: "eth:native:ETH", network: "eth", address: null, symbol: "ETH", name: "Ethereum",
      image: null, decimals: 18, verified: true, priceUsd: 1500, change1hPct: null,
      change24hPct: null, volume1hUsd: null, volume24hUsd: null, marketCapUsd: null,
      txns1h: null, txns24h: null, xchainTarget: "eth.eth", native: true, rank: 500,
    };
    const stats = { "eth.eth": parseGeckoTokenStats(geckoPayload(), WETH) };
    const [out] = enrichBigNativeCoins([eth], stats, {});
    assert.equal(out!.txns24h, 21_000);
    assert.equal(out!.liquidityUsd, 90_000_000);
    assert.equal(out!.poolAddress, "0xpool1");
    assert.equal(out!.poolName, "WETH / USDT 0.05%");
  });
});

describe("feed pool rows carry GeckoTerminal reserve for the exact pinned contract", () => {
  const payload = (reserve: unknown, vol24 = "400000000") => ({
    data: [{
      attributes: {
        address: "0xpoolusdt", name: "USDT / WETH 0.01%",
        base_token_price_usd: "1", market_cap_usd: "120000000000",
        reserve_in_usd: reserve,
        price_change_percentage: { h1: "0", h24: "0.01" },
        volume_usd: { h1: "1000000", h24: vol24 },
        transactions: { h24: { buys: 3000, sells: 2500 } },
      },
      relationships: { base_token: { data: { id: `eth_${USDT_ETH.toLowerCase()}` } } },
    }],
    included: [{ type: "token", id: `eth_${USDT_ETH.toLowerCase()}`,
      attributes: { address: USDT_ETH, symbol: "USDT", name: "Tether USD", decimals: 6 } }],
  });

  it("exact USDT contract row: liquidity + pool identity + txns", () => {
    const [row] = parseGeckoPools(payload("60000000"), "eth");
    assert.equal(row!.liquidityUsd, 60_000_000);
    assert.equal(row!.poolAddress, "0xpoolusdt");
    assert.equal(row!.poolName, "USDT / WETH 0.01%");
    assert.equal(row!.txns24h, 5_500);
  });

  it("spoof-shaped or zero reserve dashes liquidity, txns stay real", () => {
    assert.equal(parseGeckoPools(payload("5000000000", "1000"), "eth")[0]!.liquidityUsd, null);
    assert.equal(parseGeckoPools(payload("0"), "eth")[0]!.liquidityUsd, null);
    assert.equal(parseGeckoPools(payload(null), "eth")[0]!.liquidityUsd, null);
  });
});

describe("other-coin detail stats: Transactions 24h replaces Holders, Solana unchanged", () => {
  it("other coin: fourth box is Transactions 24h from feed txns, zero dashes", () => {
    const stats = coinDetailStats({
      kind: "other", marketCapUsd: 60_600_000_000, poolLiquidityUsd: 90_000_000,
      volume24hUsd: 1_460_000_000, holderCount: 999, txns24h: 21_000,
    });
    assert.deepEqual(stats.map((s) => s.label),
      ["Market cap", "Pool liquidity", "Volume 24h", "Transactions 24h"]);
    assert.deepEqual(stats.map((s) => s.value), [60_600_000_000, 90_000_000, 1_460_000_000, 21_000]);
    const zero = coinDetailStats({
      kind: "other", marketCapUsd: null, poolLiquidityUsd: null,
      volume24hUsd: null, holderCount: null, txns24h: 0,
    });
    assert.deepEqual(zero.map((s) => s.value), [null, null, null, null]);
  });

  it("solana coin: Holders box and value logic unchanged", () => {
    const stats = coinDetailStats({
      kind: "solana", marketCapUsd: 10, poolLiquidityUsd: 20,
      volume24hUsd: 30, holderCount: 40, txns24h: 50,
    });
    assert.deepEqual(stats.map((s) => s.label), ["Market cap", "Pool liquidity", "Volume 24h", "Holders"]);
    assert.deepEqual(stats.map((s) => s.value), [10, 20, 30, 40]);
  });

  it("exact target-id only: copycat symbol row never fills txns/liquidity/pool", () => {
    const body = { coins: [
      { xchainTarget: "bsc.fake", symbol: "BNB", txns24h: 111, liquidityUsd: 222, poolName: "FAKE", poolAddress: "0xfake" },
      { xchainTarget: "bsc.bnb", symbol: "BNB", txns24h: 0, liquidityUsd: null, poolName: null, poolAddress: null },
    ]};
    const s = parseOtherCoinStats(body, "bsc.bnb");
    assert.equal(s.txns24h, null, "zero txns dash");
    assert.equal(s.liquidityUsd, null);
    assert.equal(s.poolName, null);
    const real = parseOtherCoinStats({ coins: [
      { xchainTarget: "bsc.bnb", symbol: "BNB", txns24h: 777, liquidityUsd: 888, poolName: "WBNB / USDT", poolAddress: "0xpool" },
    ]}, "bsc.bnb");
    assert.equal(real.txns24h, 777);
    assert.equal(real.poolName, "WBNB / USDT");
    assert.equal(real.poolAddress, "0xpool");
  });
});

describe("stat explain sheets: plain source, meaning, dash meaning", () => {
  const bnb = { kind: "other" as const, symbol: "BNB", networkName: "BNB Chain", targetId: "bsc.bnb",
    poolName: "WBNB / USDT 0.01%", poolAddress: "0xpool" };

  it("pool liquidity names the one GeckoTerminal pool, not all liquidity", () => {
    const x = coinDetailStatExplain("pool-liquidity", bnb);
    assert.match(x.title, /Pool liquidity/);
    assert.match(x.source, /GeckoTerminal/);
    assert.match(x.source, /WBNB \/ USDT/);
    assert.match(x.meaning, /one pool/i);
    assert.match(x.dash, /dash/i);
  });

  it("transactions 24h says buys plus sells in that pool, dash is unread not zero", () => {
    const x = coinDetailStatExplain("transactions-24h", bnb);
    assert.match(x.meaning, /buys/i);
    assert.match(x.dash, /never (a )?zero|not zero/i);
  });

  it("market cap and volume name their sources honestly for big natives", () => {
    assert.match(coinDetailStatExplain("market-cap", bnb).source, /CoinGecko/);
    assert.match(coinDetailStatExplain("volume-24h", bnb).source, /GeckoTerminal/);
  });

  it("holders explain exists for the shared Solana component", () => {
    const x = coinDetailStatExplain("holders",
      { kind: "solana", symbol: "SOL", networkName: "Solana", targetId: null, poolName: null, poolAddress: null });
    assert.match(x.title, /Holders/);
    assert.match(x.source, /Token Check/);
  });
});
