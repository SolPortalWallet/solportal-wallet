// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearSolSparkCache, loadNativeEvmSparkline, loadSparklinesDetailed, NATIVE_EVM_SPARK_SOURCES, type SolSparkDeps, type SolSparkStore } from "./sparklines.server.ts";
import type { GeckoPoolRef, SparkPoint } from "./sparklines.ts";

const SOL = "So11111111111111111111111111111111111111112";
const H = 3_600_000;
const NOW = 2000 * H;
const candles = (hours = 24, end = NOW) => ({
  data: { attributes: { ohlcv_list: Array.from({ length: hours }, (_, i) => [(end - (hours - i) * H) / 1000, 1, 1, 1, 1 + i / 100, 5]) } },
});
const poolsBody = (mint: string, pool = "SpoofTop") => ({
  data: [{ attributes: { address: mint }, relationships: { top_pools: { data: [{ id: `solana_${pool}` }] } } }],
  included: [{
    id: `solana_${pool}`, type: "pool", attributes: { address: pool },
    relationships: { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: "solana_Other" } } },
  }],
});
const deps = (get: SolSparkDeps["get"], extra: Partial<SolSparkDeps> = {}): SolSparkDeps => ({
  get, now: () => NOW, store: null, reserve: async () => 0, sleep: async () => {}, ...extra,
});
/** In-memory shared store double, including the proven-pool leg. */
function memStore() {
  const series = new Map<string, SparkPoint[]>();
  const pools = new Map<string, GeckoPoolRef[]>();
  const store: SolSparkStore = {
    get: async (m) => Object.fromEntries(m.filter((x) => series.has(x)).map((x) => [x, series.get(x)!])),
    set: async (m, p) => void series.set(m, p),
    getPools: async (m) => Object.fromEntries(m.filter((x) => pools.has(x)).map((x) => [x, pools.get(x)!])),
    setPools: async (m, r) => void pools.set(m, r),
  };
  return { store, series, pools };
}

describe("graphs still flat after #447: cold-instance budget burn", () => {
  beforeEach(() => clearSolSparkCache());

  it("discovery winner is persisted; a cold instance draws with ONE upstream call (no lookup/discovery cascade)", async () => {
    const { store, pools } = memStore();
    const discovery = (id: string, reserve: string, volume: string) => ({
      data: [{
        id: `solana_${id}`, type: "pool",
        attributes: { address: id, reserve_in_usd: reserve, volume_usd: { h24: volume } },
        relationships: { base_token: { data: { id: "solana_Other" } }, quote_token: { data: { id: `solana_${SOL}` } } },
      }],
      included: [],
    });
    const warm = deps(async (url) => {
      if (url.includes("tokens/multi")) return { status: 200, body: poolsBody(SOL) };
      if (url.includes(`/tokens/${SOL}/pools?page=1`)) return { status: 200, body: discovery("SpoofA", "4194699581", "934874") };
      if (url.includes(`/tokens/${SOL}/pools?page=2`)) return { status: 200, body: discovery("58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", "15060502", "35027054") };
      return { status: 200, body: url.includes("/pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2/") ? candles() : candles(4) };
    }, { store });
    const first = await loadSparklinesDetailed([SOL], warm);
    assert.ok(first.sparks[SOL]!.length >= 12);
    assert.equal(pools.get(SOL)?.[0]?.pool, "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", "promoted winner persisted first");
    assert.equal(pools.get(SOL)?.[0]?.side, "quote", "proven side persisted with it");

    // Cold instance: memory wiped, series aged out of the shared store too,
    // so only the persisted proven pool can save the cascade.
    clearSolSparkCache();
    const urls: string[] = [];
    const cold = deps(async (url) => { urls.push(url); return { status: 200, body: candles() }; }, {
      store: { ...store, get: async () => ({}) },
    });
    const second = await loadSparklinesDetailed([SOL], cold);
    assert.ok(second.sparks[SOL]!.length >= 12);
    assert.deepEqual(urls.map((u) => u.split("/networks/solana/")[1]), [
      "pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=quote",
    ]);
  });

  it("junk stored pool refs are rejected and the normal lookup runs", async () => {
    const { store, pools } = memStore();
    pools.set(SOL, [
      { pool: "", side: "base" },
      { pool: "bad pool!", side: "base" },
      { pool: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", side: "sideways" as never },
      { pool: "x".repeat(200), side: "quote" },
    ]);
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      return { status: 200, body: url.includes("tokens/multi") ? poolsBody(SOL, "TopPool") : candles() };
    }, { store });
    const r = await loadSparklinesDetailed([SOL], d);
    assert.ok(r.sparks[SOL]!.length >= 12);
    assert.ok(urls[0]!.includes("tokens/multi"), "junk never draws; lookup still happens");
    assert.ok(!urls.some((u) => u.includes("bad") || u.includes("58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2")));
  });

  it("bounded stale series: budget-denied refresh serves the last real series instead of flat, with retryMs", async () => {
    const { store, series } = memStore();
    // Real closes ending 3h ago, spanning 24h: inside the stale bound.
    const stale: SparkPoint[] = Array.from({ length: 25 }, (_, i) => ({ t: NOW - 27 * H + i * H, p: 50 + i / 10 }));
    series.set(SOL, stale);
    const d = deps(async () => ({ status: 200, body: poolsBody(SOL) }), { store, reserve: async () => 45_000 });
    const r = await loadSparklinesDetailed([SOL], d);
    assert.ok(r.sparks[SOL]!.length >= 12, "stale real series draws");
    assert.ok(r.sparks[SOL]!.every((p) => p.t >= NOW - 24 * H && p.t <= NOW - 3 * H), "only real in-window closes, nothing carried forward");
    assert.equal(r.retryMs, 45_000, "still worth re-asking for a fresh series");
  });

  it("stale bound: a series older than the named max age is never served", async () => {
    const { store, series } = memStore();
    const ancient: SparkPoint[] = Array.from({ length: 25 }, (_, i) => ({ t: NOW - 40 * H + i * H, p: 50 }));
    series.set(SOL, ancient);
    const d = deps(async () => ({ status: 200, body: poolsBody(SOL) }), { store, reserve: async () => 45_000 });
    const r = await loadSparklinesDetailed([SOL], d);
    assert.deepEqual(r.sparks, {});
    assert.equal(r.retryMs, 45_000);
  });

  it("settled miss stays a miss: all-sparse upstream does not resurrect the stale series", async () => {
    const { store, series } = memStore();
    series.set(SOL, Array.from({ length: 25 }, (_, i) => ({ t: NOW - 27 * H + i * H, p: 50 })));
    const d = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody(SOL) : candles(4) }), { store });
    const r = await loadSparklinesDetailed([SOL], d);
    assert.deepEqual(r.sparks, {});
    assert.equal(r.retryMs, 0);
  });

  it("settled miss clears the stored stale series so it cannot resurrect after the miss window", async () => {
    const { store, series } = memStore();
    series.set(SOL, Array.from({ length: 25 }, (_, i) => ({ t: NOW - 27 * H + i * H, p: 50 })));
    const sparse = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody(SOL) : candles(4) }), { store });
    assert.deepEqual((await loadSparklinesDetailed([SOL], sparse)).sparks, {});
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(series.get(SOL), [], "stored stale cleared on settled miss");
  });

  it("native dead stored pool self-heals with one fresh lookup instead of locking in a miss", async () => {
    const { store, pools } = memStore();
    const dead = "0x1111111111111111111111111111111111111111";
    const live = "0x2222222222222222222222222222222222222222";
    pools.set("native-eth", [{ pool: dead, side: "base" }]);
    const addr = NATIVE_EVM_SPARK_SOURCES["native-eth"].address;
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      if (url.includes("tokens/multi")) return { status: 200, body: {
        data: [{ attributes: { address: addr }, relationships: { top_pools: { data: [{ id: `eth_${live}` }] } } }],
        included: [{ id: `eth_${live}`, type: "pool", attributes: { address: live },
          relationships: { base_token: { data: { id: `eth_${addr}` } }, quote_token: { data: { id: "eth_Other" } } } }],
      } };
      return { status: 200, body: url.includes(`/pools/${live}/`) ? candles() : candles(4) };
    }, { store });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.ok(r.points.length >= 12);
    assert.equal(urls.filter((u) => u.includes("tokens/multi")).length, 1, "exactly one healing lookup");
    assert.equal(pools.get("native-eth")?.[0]?.pool, live, "healed winner persisted");
  });

  it("budget keys and limits are unchanged", () => {
    const server = readFileSync(new URL("./sparklines.server.ts", import.meta.url), "utf8");
    assert.ok(server.includes('{ key: "gecko:ton-spark", limit: 24, windowMs: 60_000 }'));
    assert.ok(server.includes('{ key: "gecko:ton-spark:day", limit: 12_000'));
    assert.ok(server.includes("limit: 18, windowMs: 60_000"));
    assert.ok(server.includes("limit: 600, windowMs: 24 * 60 * 60_000"));
  });
});
