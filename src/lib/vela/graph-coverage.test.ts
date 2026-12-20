// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearSolSparkCache, loadSparklinesDetailed, type SolSparkDeps } from "./sparklines.server.ts";
import { createHoldingsCache, HOLDINGS_CACHE_MS } from "./holdings-cache.ts";
import { createSparkStore } from "./spark-store.ts";
import { getRateStore } from "../rate-store.ts";

const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const H = 3_600_000;
const NOW = 2000 * H;
const poolsBody = (mints: string[]) => ({
  data: mints.map((m, i) => ({ attributes: { address: m }, relationships: { top_pools: { data: [{ id: `solana_Pool${i}` }] } } })),
  included: mints.map((m, i) => ({
    id: `solana_Pool${i}`,
    type: "pool",
    attributes: { address: `Pool${i}` },
    relationships: { base_token: { data: { id: `solana_${m}` } }, quote_token: { data: { id: "solana_Other" } } },
  })),
});
/** One mint, several top pools; `quotePools` put the mint on the quote side. */
const multiPoolsBody = (mint: string, pools: string[], quotePools: string[] = []) => ({
  data: [{ attributes: { address: mint }, relationships: { top_pools: { data: pools.map((p) => ({ id: `solana_${p}` })) } } }],
  included: pools.map((p) => ({
    id: `solana_${p}`,
    type: "pool",
    attributes: { address: p },
    relationships: quotePools.includes(p)
      ? { base_token: { data: { id: "solana_Other" } }, quote_token: { data: { id: `solana_${mint}` } } }
      : { base_token: { data: { id: `solana_${mint}` } }, quote_token: { data: { id: "solana_Other" } } },
  })),
});
const candles = (hours = 24) => ({
  data: { attributes: { ohlcv_list: Array.from({ length: hours }, (_, i) => [(NOW - (hours - i) * H) / 1000, 1, 1, 1, 1 + i / 100, 5]) } },
});
const deps = (get: SolSparkDeps["get"], extra: Partial<SolSparkDeps> = {}): SolSparkDeps => ({
  get,
  now: () => NOW,
  store: null,
  reserve: async () => 0,
  sleep: async () => {},
  ...extra,
});

describe("solana graph delivery", () => {
  beforeEach(() => clearSolSparkCache());

  it("a 429 blank is transient with retryMs, never a cached miss, and stops upstream calls", async () => {
    let calls = 0;
    const d = deps(async (url) => {
      calls += 1;
      return url.includes("tokens/multi") ? { status: 200, body: poolsBody([USDT, JUP]) } : { status: 429, body: null, retryAfter: "30" };
    });
    const first = await loadSparklinesDetailed([USDT, JUP], d);
    assert.deepEqual(first.sparks, {});
    assert.equal(first.retryMs, 30_000);
    const after = calls;
    const second = await loadSparklinesDetailed([USDT, JUP], d); // cooldown: no new upstream call
    assert.equal(calls, after);
    assert.ok(second.retryMs > 0);
  });

  it("dense real candles draw and write through; a cold instance reads the shared store with no upstream", async () => {
    const saved = new Map<string, Array<{ t: number; p: number }>>();
    const store = { get: async (m: string[]) => Object.fromEntries(m.filter((x) => saved.has(x)).map((x) => [x, saved.get(x)!])), set: async (m: string, p: Array<{ t: number; p: number }>) => void saved.set(m, p) };
    const d = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody([USDT]) : candles() }), { store });
    const r = await loadSparklinesDetailed([USDT], d);
    assert.equal(r.retryMs, 0);
    assert.ok(r.sparks[USDT]!.length >= 12);
    clearSolSparkCache();
    let calls = 0;
    const cold = await loadSparklinesDetailed([USDT], deps(async () => { calls += 1; return { status: 500, body: null }; }, { store }));
    assert.equal(calls, 0);
    assert.deepEqual(cold.sparks[USDT], r.sparks[USDT]);
  });

  it("sparse real 200 and unproven pool stay blank with no retry; budget denial retries", async () => {
    const sparse = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody([JUP]) : candles(4) }));
    assert.deepEqual(await loadSparklinesDetailed([JUP], sparse), { sparks: {}, retryMs: 0 }); // discovery finds no candidate either
    clearSolSparkCache();
    const denied = await loadSparklinesDetailed([JUP], deps(async () => ({ status: 200, body: poolsBody([JUP]) }), { reserve: async () => 12_000 }));
    assert.equal(denied.retryMs, 12_000);
  });

  it("pool cascade: a sparse top pool falls through to the next proven pool, own side each time", async () => {
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      if (url.includes("tokens/multi")) return { status: 200, body: multiPoolsBody(JUP, ["SparsePool", "DensePool"], ["DensePool"]) };
      return { status: 200, body: url.includes("/pools/SparsePool/") ? candles(4) : candles() };
    });
    const r = await loadSparklinesDetailed([JUP], d);
    assert.equal(r.retryMs, 0);
    assert.ok(r.sparks[JUP]!.length >= 12);
    assert.deepEqual(urls.map((u) => u.split("/networks/solana/")[1]), [
      `tokens/multi/${JUP}?include=top_pools`,
      "pools/SparsePool/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=base",
      "pools/DensePool/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=quote",
    ]);
  });

  it("pool cascade: all pools sparse is one remembered miss, not a retry", async () => {
    let calls = 0;
    const d = deps(async (url) => {
      calls += 1;
      return { status: 200, body: url.includes("tokens/multi") ? multiPoolsBody(JUP, ["SparseA", "SparseB"]) : candles(4) };
    });
    assert.deepEqual(await loadSparklinesDetailed([JUP], d), { sparks: {}, retryMs: 0 });
    assert.equal(calls, 5); // lookup + both pools + two discovery pages, no candidate
    assert.deepEqual(await loadSparklinesDetailed([JUP], d), { sparks: {}, retryMs: 0 });
    assert.equal(calls, 5); // remembered miss: no new upstream call
  });

  it("discovery fallback: single spoof top pool sparse, real pool found on discovery page 2", async () => {
    const urls: string[] = [];
    const discovery = (pools: Array<[string, string, string]>) => ({
      data: pools.map(([id, reserve, volume]) => ({
        id: `solana_${id}`, type: "pool",
        attributes: { address: id, reserve_in_usd: reserve, volume_usd: { h24: volume } },
        relationships: { base_token: { data: { id: "solana_Other" } }, quote_token: { data: { id: `solana_${JUP}` } } },
      })),
      included: [],
    });
    const d = deps(async (url) => {
      urls.push(url);
      if (url.includes("tokens/multi")) return { status: 200, body: multiPoolsBody(JUP, ["SpoofTop"]) };
      if (url.includes(`/tokens/${JUP}/pools?page=1`)) return { status: 200, body: discovery([["SpoofA", "4194699581", "934874"]]) };
      if (url.includes(`/tokens/${JUP}/pools?page=2`)) return { status: 200, body: discovery([["RealPool", "15060502", "35027054"]]) };
      return { status: 200, body: url.includes("/pools/RealPool/") ? candles() : candles(4) };
    });
    const r = await loadSparklinesDetailed([JUP], d);
    assert.equal(r.retryMs, 0);
    assert.ok(r.sparks[JUP]!.length >= 12);
    assert.ok(urls.some((u) => u.includes("/pools/RealPool/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=quote")));
    assert.ok(!urls.some((u) => u.includes("/pools/SpoofA/"))); // screened out, never burned
  });

  it("discovery fallback: transient discovery failure stays retryMs, never a remembered miss", async () => {
    const d = deps(async (url) => {
      if (url.includes("tokens/multi")) return { status: 200, body: multiPoolsBody(JUP, ["SpoofTop"]) };
      if (url.includes(`/tokens/${JUP}/pools`)) return { status: 429, body: null, retryAfter: "30" };
      return { status: 200, body: candles(4) };
    });
    const r = await loadSparklinesDetailed([JUP], d);
    assert.deepEqual(r.sparks, {});
    assert.equal(r.retryMs, 30_000);
  });

  it("pool cascade: a 429 on the first pool stops the cascade and stays transient", async () => {
    const urls: string[] = [];
    const d = deps(async (url) => {
      urls.push(url);
      if (url.includes("tokens/multi")) return { status: 200, body: multiPoolsBody(JUP, ["FirstPool", "SecondPool"]) };
      return { status: 429, body: null, retryAfter: "30" };
    });
    const r = await loadSparklinesDetailed([JUP], d);
    assert.deepEqual(r.sparks, {});
    assert.equal(r.retryMs, 30_000);
    assert.equal(urls.filter((u) => u.includes("/pools/")).length, 1); // second pool never burned
  });

  it("pool cascade: budget denial mid-cascade stays transient, never a remembered miss", async () => {
    let reserves = 0;
    const urls: string[] = [];
    const d = deps(
      async (url) => {
        urls.push(url);
        return { status: 200, body: url.includes("tokens/multi") ? multiPoolsBody(JUP, ["SparsePool", "DensePool"]) : candles(4) };
      },
      { reserve: async () => (++reserves <= 2 ? 0 : 12_000) }, // lookup + first pool allowed, second denied
    );
    const r = await loadSparklinesDetailed([JUP], d);
    assert.deepEqual(r.sparks, {});
    assert.equal(r.retryMs, 12_000);
    assert.equal(urls.filter((u) => u.includes("/pools/")).length, 1);
  });

  it("pool cascade: a hard-refused pool falls through, and the winning pool is promoted for next refresh", async () => {
    let clock = NOW;
    const urls: string[] = [];
    const d = deps(
      async (url) => {
        urls.push(url);
        if (url.includes("tokens/multi")) return { status: 200, body: multiPoolsBody(JUP, ["GonePool", "DensePool"]) };
        if (url.includes("/pools/GonePool/")) return { status: 404, body: null };
        return { status: 200, body: { data: { attributes: { ohlcv_list: Array.from({ length: 24 }, (_, i) => [(clock - (24 - i) * H) / 1000, 1, 1, 1, 1 + i / 100, 5]) } } } };
      },
      { now: () => clock },
    );
    assert.ok((await loadSparklinesDetailed([JUP], d)).sparks[JUP]!.length >= 12);
    clock += 61 * 60_000; // series TTL passed, promoted pool refs still warm
    urls.length = 0;
    assert.ok((await loadSparklinesDetailed([JUP], d)).sparks[JUP]!.length >= 12);
    assert.equal(urls.length, 1); // no lookup, no re-burn on the refused pool
    assert.ok(urls[0]!.includes("/pools/DensePool/"));
  });

  it("per-IP misses: one IP cannot take the shared minute, hits free, other IP keeps headroom", async () => {
    // Real rate store (no reserve double): 1 pool lookup + OHLCV per mint.
    let calls = 0;
    const mints = Array.from({ length: 20 }, (_, i) => `Mint${i}`);
    const d: SolSparkDeps = {
      get: async (url) => { calls += 1; return { status: 200, body: url.includes("tokens/multi") ? poolsBody(decodeURIComponent(url.split("tokens/multi/")[1]!.split("?")[0]!).split(",")) : candles() }; },
      now: () => NOW, store: null, sleep: async () => {},
    };
    const first = await loadSparklinesDetailed(mints, d, "203.0.113.7");
    assert.equal(calls, 18); // TON's exact per-IP minute, pool lookup included
    assert.equal(Object.keys(first.sparks).length, 17);
    assert.ok(first.retryMs > 0); // the rest are paced, not blanked for good
    const blocked = await loadSparklinesDetailed(["Mint99"], d, "203.0.113.7");
    assert.equal(calls, 18); assert.deepEqual(blocked.sparks, {}); assert.ok(blocked.retryMs > 0);
    const warm = await loadSparklinesDetailed([Object.keys(first.sparks)[0]!], d, "203.0.113.7");
    assert.equal(calls, 18); assert.equal(Object.keys(warm.sparks).length, 1); assert.equal(warm.retryMs, 0); // hit free at the cap
    const other = await loadSparklinesDetailed(["Mint99"], d, "203.0.113.8");
    assert.equal(Object.keys(other.sparks).length, 1); // shared 24/minute still had headroom
    assert.equal(calls, 20);
  });

  it("shared keys: TON-spent per-IP, per-IP day and shared minute all block Solana misses", async () => {
    let calls = 0;
    const d: SolSparkDeps = {
      get: async (url) => { calls += 1; return { status: 200, body: url.includes("tokens/multi") ? poolsBody([USDT]) : candles() }; },
      now: () => NOW, store: null, sleep: async () => {},
    };
    // Exactly what a TON minute of misses leaves behind: no second allowance here.
    await getRateStore().consume(NOW, [{ key: "gecko:ton-spark:ip:203.0.113.7", limit: 18, windowMs: 60_000, n: 18 }]);
    assert.ok((await loadSparklinesDetailed([USDT], d, "203.0.113.7")).retryMs > 0);
    assert.equal(calls, 0);
    clearSolSparkCache();
    await getRateStore().consume(NOW, [{ key: "gecko:ton-spark:day:ip:203.0.113.7", limit: 600, windowMs: 24 * 60 * 60_000, n: 600 }]);
    assert.ok((await loadSparklinesDetailed([USDT], d, "203.0.113.7")).retryMs > 0); // fresh minute, day still spent
    assert.equal(calls, 0);
    // A shared-store hit is free even with the day spent.
    const pts = [{ t: NOW - H, p: 1 }, { t: NOW, p: 2 }];
    const store = { get: async () => ({ [USDT]: pts }), set: async () => {} };
    assert.deepEqual((await loadSparklinesDetailed([USDT], { ...d, store }, "203.0.113.7")).sparks[USDT], pts);
    assert.equal(calls, 0);
    clearSolSparkCache();
    await getRateStore().consume(NOW, [{ key: "gecko:ton-spark", limit: 24, windowMs: 60_000, n: 24 }]);
    assert.ok((await loadSparklinesDetailed([USDT], d, "203.0.113.9")).retryMs > 0); // shared ceiling binds a fresh IP
    assert.equal(calls, 0);
  });

  it("route passes the normalized client IP, not a caller-supplied one", () => {
    const route = readFileSync(new URL("../../routes/api/sparklines.ts", import.meta.url), "utf8");
    assert.match(route, /loadSparklinesDetailed\(mints, undefined, clientIp\(request\)\)/);
  });

  it("client re-asks only transient blanks, then draws them", async () => {
    let clock = 0;
    const timers: Array<{ at: number; fn: () => void }> = [];
    const calls: string[][] = [];
    const store = createSparkStore({
      now: () => clock,
      schedule: (fn, ms) => void timers.push({ at: clock + ms, fn }),
      batchDelayMs: 10,
      fetchBatch: async (mints): Promise<{ sparks: Record<string, Array<{ t: number; p: number }>>; retryMs: number }> => {
        calls.push(mints);
        return calls.length === 1
          ? { sparks: { [USDT]: [{ t: 1, p: 1 }, { t: 2, p: 1 }] }, retryMs: 30_000 }
          : { sparks: { [JUP]: [{ t: 1, p: 2 }, { t: 2, p: 3 }] }, retryMs: 0 };
      },
    });
    store.request(USDT);
    store.request(JUP);
    const advance = async (ms: number) => {
      clock += ms;
      for (let i = 0; i < 6; i += 1) {
        await new Promise((r) => setImmediate(r));
        timers.filter((t) => t.at <= clock).splice(0).forEach((t) => { timers.splice(timers.indexOf(t), 1); t.fn(); });
      }
    };
    await advance(10);
    assert.equal(store.get(JUP).status, "loading"); // not a settled miss
    await advance(30_000);
    assert.deepEqual(calls[1], [JUP]);
    assert.equal(store.get(JUP).status, "ready");
  });
});

describe("shared holdings snapshot", () => {
  it("same address reuses, other address never does, failures are not cached, force re-reads", async () => {
    let clock = 0;
    let reads = 0;
    const cache = createHoldingsCache<{ n: number }>(() => clock);
    const read = async () => ({ n: ++reads });
    assert.deepEqual(await cache.load("A", read), { n: 1 });
    assert.deepEqual(await cache.load("A", read), { n: 1 });
    assert.equal(cache.fresh("B"), null);
    assert.deepEqual(await cache.load("A", read, true), { n: 2 });
    clock += HOLDINGS_CACHE_MS;
    assert.equal(cache.fresh("A"), null);
    await assert.rejects(() => cache.load("C", async () => { throw new Error("rpc"); }));
    assert.equal(cache.fresh("C"), null);
    assert.deepEqual(await cache.load("C", read), { n: 3 });
  });
});
