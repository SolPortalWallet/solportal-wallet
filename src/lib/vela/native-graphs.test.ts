// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH/BNB/BTC/GRAM Home graphs (Joe, 2026-12-22): real 24h series or no line.
 * BNB reads WBNB's proven pools on BNB Chain through the same shared
 * GeckoTerminal budget/cooldown as Solana rows; GRAM reuses the pinned
 * DeDust pool route. Sparse/malformed/stale = blank, never a fake line.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clearSolSparkCache, loadNativeBnbSparkline, type SolSparkDeps } from "./sparklines.server.ts";
import { isNativeSparkId, NATIVE_SPARK_IDS } from "./sparklines.ts";
import { NATIVE_PRICE_SOURCES } from "./native-prices.ts";

const H = 3_600_000;
const NOW = 2000 * H;
const WBNB = NATIVE_PRICE_SOURCES.bnb.address;
const poolsBody = (side: "base" | "quote" = "quote") => ({
  data: [{ attributes: { address: WBNB.toLowerCase() }, relationships: { top_pools: { data: [{ id: "bsc_PoolA" }] } } }],
  included: [{
    id: "bsc_PoolA", type: "pool", attributes: { address: "PoolA" },
    relationships: side === "quote"
      ? { base_token: { data: { id: "bsc_0xusdt" } }, quote_token: { data: { id: `bsc_${WBNB.toLowerCase()}` } } }
      : { base_token: { data: { id: `bsc_${WBNB.toLowerCase()}` } }, quote_token: { data: { id: "bsc_0xusdt" } } },
  }],
});
const candles = (hours = 24) => ({
  data: { attributes: { ohlcv_list: Array.from({ length: hours }, (_, i) => [(NOW - (hours - i) * H) / 1000, 1, 1, 1, 440 + i, 5]) } },
});
const deps = (get: SolSparkDeps["get"], extra: Partial<SolSparkDeps> = {}): SolSparkDeps => ({
  get, now: () => NOW, store: null, reserve: async () => 0, sleep: async () => {}, ...extra,
});

describe("native BNB/GRAM graphs", () => {
  beforeEach(() => clearSolSparkCache());

  it("only the four exact native ids are accepted", () => {
    assert.deepEqual([...NATIVE_SPARK_IDS], ["native-eth", "native-bnb", "native-btc", "native-gram"]);
    assert.equal(isNativeSparkId("native-eth"), true);
    assert.equal(isNativeSparkId("native-btc"), true);
    assert.equal(isNativeSparkId("native-base"), false);
    assert.equal(isNativeSparkId("bsc.bnb"), false);
  });

  it("BNB draws WBNB's own side of its proven pool, then caches", async () => {
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      return { status: 200, body: url.includes("tokens/multi") ? poolsBody("quote") : candles() };
    });
    const r = await loadNativeBnbSparkline(d);
    assert.equal(r.retryMs, 0);
    assert.ok(r.points.length >= 12);
    assert.ok(urls[0]!.includes(`/networks/bsc/tokens/multi/${encodeURIComponent(WBNB)}?include=top_pools`));
    assert.ok(urls[1]!.includes("/networks/bsc/pools/PoolA/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=quote"));
    const again = await loadNativeBnbSparkline(d);
    assert.deepEqual(again.points, r.points);
    assert.equal(urls.length, 2); // cache hit: no new upstream call
  });

  it("sparse or malformed BNB candles stay blank with no retry; budget denial retries", async () => {
    const sparse = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody() : candles(4) }));
    assert.deepEqual(await loadNativeBnbSparkline(sparse), { points: [], retryMs: 0 });
    clearSolSparkCache();
    const junk = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody() : { data: { attributes: { ohlcv_list: [["x", 0, 0, 0, -1, 0]] } } } }));
    assert.deepEqual(await loadNativeBnbSparkline(junk), { points: [], retryMs: 0 });
    clearSolSparkCache();
    const denied = deps(async () => ({ status: 200, body: poolsBody() }), { reserve: async () => 12_000 });
    assert.deepEqual(await loadNativeBnbSparkline(denied), { points: [], retryMs: 12_000 });
  });

  it("an unproven pool side never draws the other coin", async () => {
    const body = poolsBody();
    (body.included[0]!.relationships as Record<string, unknown>).quote_token = { data: { id: "bsc_0xother" } };
    const d = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? body : candles() }));
    assert.deepEqual(await loadNativeBnbSparkline(d), { points: [], retryMs: 0 });
  });
});
