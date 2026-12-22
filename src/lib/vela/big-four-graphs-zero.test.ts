// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big-four Home graphs flat at zero balance (Joe Practice screenshot
 * 2026-12-22 12:48 EST: ETH/BNB/BTC/GRAM priced + change, graph a flat
 * line while SOL/USDC/BONK drew). Two delivery gaps vs the Solana rows:
 * EVM pool-side proof was case-sensitive (a checksummed token address
 * against a lowercase relationship id proved neither side and blanked
 * forever as a remembered miss), and native EVM series never used the
 * shared Redis store, so every cold instance re-spent two shared-budget
 * calls per coin and lost to cache-warm Solana rows. Real series or an
 * honest dash; budget keys/limits unchanged.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearSolSparkCache, loadNativeEvmSparkline, NATIVE_EVM_SPARK_SOURCES, type SolSparkDeps } from "./sparklines.server.ts";
import { parseGeckoTopPools } from "./sparklines.ts";

const H = 3_600_000;
const NOW = 2000 * H;
const WETH = NATIVE_EVM_SPARK_SOURCES["native-eth"].address; // checksummed pin
const candles = (hours = 24) => ({
  data: { attributes: { ohlcv_list: Array.from({ length: hours }, (_, i) => [(NOW - (hours - i) * H) / 1000, 1, 1, 1, 1400 + i, 5]) } },
});
// GeckoTerminal shape: token attributes may carry the checksummed address
// while relationship ids are lowercase (and vice versa). Identity is the
// pinned contract either way; the side must still prove.
const poolsBodyMixedCase = () => ({
  data: [{ attributes: { address: WETH }, relationships: { top_pools: { data: [{ id: "eth_0xpoolA" }] } } }],
  included: [{
    id: "eth_0xpoolA", type: "pool", attributes: { address: "0xpoolA" },
    relationships: {
      base_token: { data: { id: `eth_${WETH.toLowerCase()}` } },
      quote_token: { data: { id: "eth_0xusdc" } },
    },
  }],
});
const deps = (get: SolSparkDeps["get"], extra: Partial<SolSparkDeps> = {}): SolSparkDeps => ({
  get, now: () => NOW, store: null, reserve: async () => 0, sleep: async () => {}, ...extra,
});
const hourly = Array.from({ length: 24 }, (_, i) => ({ t: NOW - (24 - i) * H, p: 1400 + i }));

describe("big-four graphs at zero balance", () => {
  beforeEach(() => clearSolSparkCache());

  it("ETH draws when Gecko mixes checksummed token address with lowercase relationship id", async () => {
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      return { status: 200, body: url.includes("tokens/multi") ? poolsBodyMixedCase() : candles() };
    });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.equal(r.retryMs, 0);
    assert.ok(r.points.length >= 12, `expected a real series, got ${r.points.length} points`);
    assert.ok(urls[1]!.endsWith("base"), "WETH is the base side of its proven pool");
  });

  it("a warm shared store serves the native series with zero upstream spends", async () => {
    let upstream = 0;
    const d = deps(async () => { upstream += 1; return { status: 200, body: poolsBodyMixedCase() }; }, {
      store: { get: async (ids): Promise<Record<string, typeof hourly>> => (ids.includes("native-eth") ? { "native-eth": hourly } : {}), set: async () => {} },
    });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.deepEqual(r.points, hourly);
    assert.equal(upstream, 0, "cache-warm native rows must not spend the shared chart budget");
  });

  it("a fetched native series is written to the shared store for the next cold instance", async () => {
    const written: Array<[string, number]> = [];
    const d = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBodyMixedCase() : candles() }), {
      store: { get: async () => ({}), set: async (id, points) => { written.push([id, points.length]); } },
    });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.ok(r.points.length >= 12);
    assert.deepEqual(written, [["native-eth", r.points.length]]);
  });

  it("sparse/malformed stored series never pose as data: upstream is asked, blank stays a dash", async () => {
    let upstream = 0;
    const d = deps(async (url) => {
      upstream += 1;
      return { status: 200, body: url.includes("tokens/multi") ? poolsBodyMixedCase() : candles(3) };
    }, {
      store: { get: async () => ({ "native-eth": [{ t: NOW - H, p: 1400 }, { t: NOW, p: Number.NaN }] }), set: async () => {} },
    });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.deepEqual(r, { points: [], retryMs: 0 });
    assert.ok(upstream > 0, "junk in the store must not suppress the real fetch");
  });

  it("Solana side proof stays case-sensitive: a case-flipped base58 mint proves neither side", () => {
    const mint = "So11111111111111111111111111111111111111112";
    const flipped = mint.toLowerCase();
    const body = {
      data: [{ attributes: { address: mint }, relationships: { top_pools: { data: [{ id: "solana_PoolA" }] } } }],
      included: [{
        id: "solana_PoolA", type: "pool", attributes: { address: "PoolA" },
        relationships: { base_token: { data: { id: `solana_${flipped}` } }, quote_token: { data: { id: "solana_UsdcMint" } } },
      }],
    };
    assert.deepEqual(parseGeckoTopPools(body), {}, "base58 identity is case-sensitive; only 0x EVM addresses fold");
  });

  it("zero rows still request graphs on Practice and mainnet, budget keys unchanged", () => {
    const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    for (const id of ["native-eth", "native-bnb", "native-btc", "native-gram"]) {
      assert.ok(home.includes(`"${id}"`), `Practice Home requests ${id} regardless of balance`);
      assert.ok(mainnet.includes(`"${id}"`), `mainnet Home requests ${id} regardless of balance`);
    }
    const server = readFileSync(new URL("./sparklines.server.ts", import.meta.url), "utf8");
    assert.ok(server.includes('{ key: "gecko:ton-spark", limit: 24, windowMs: 60_000 }'), "shared minute budget unchanged");
    assert.ok(server.includes('{ key: "gecko:ton-spark:day", limit: 12_000'), "shared day budget unchanged");
    assert.ok(server.includes("limit: 18, windowMs: 60_000"), "per-IP miss allowance unchanged");
  });
});
