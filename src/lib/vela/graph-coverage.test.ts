// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clearSolSparkCache, loadSparklinesDetailed, type SolSparkDeps } from "./sparklines.server.ts";
import { createHoldingsCache, HOLDINGS_CACHE_MS } from "./holdings-cache.ts";
import { createSparkStore } from "./spark-store.ts";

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
    assert.deepEqual(await loadSparklinesDetailed([JUP], sparse), { sparks: {}, retryMs: 0 });
    clearSolSparkCache();
    const denied = await loadSparklinesDetailed([JUP], deps(async () => ({ status: 200, body: poolsBody([JUP]) }), { reserve: async () => 12_000 }));
    assert.equal(denied.retryMs, 12_000);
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
