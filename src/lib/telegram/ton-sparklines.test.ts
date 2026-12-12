// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cachedTonSparklines, clearTonSparkCache, loadTonSparklines, loadTonSparklinesDetailed, TON_SPARK_BATCH_SIZE, TON_SPARK_IP_MISS_PER_MIN, TON_SPARK_UPSTREAM_PER_MIN, validTonPools } from "./ton-sparklines.server.ts";
import { expandedTonJettons, nativeTonPoolAddress } from "./ton-market.ts";

const pool = (n: number) => `0:${n.toString(16).padStart(64, "0")}`;
const ohlcv = { data: { attributes: { ohlcv_list: [[2000, 1, 1, 1, 2, 5], [1000, 1, 1, 1, 1, 5]] } } };

describe("telegram TON sparklines", () => {
  it("valid pools only, exact pool OHLCV, cached, batch bounded", async () => {
    clearTonSparkCache();
    const urls: string[] = [];
    const deps = { get: async (u: string) => { urls.push(u); return { status: 200, body: ohlcv }; } };
    assert.deepEqual(validTonPools(["TON", pool(1), pool(1), "https://evil"]), [pool(1)]);
    // Checksum/tag checked (audit C-M3): a tampered friendly address is not a pool,
    // and the real string is kept as-is so warm cache keys do not move.
    const friendly = "EQDa4VOnTYlLvDJ0gZjNYm5PXfSmmtL6Vs6A_CZEtXCNICq_";
    assert.deepEqual(validTonPools([friendly, friendly.slice(0, 47) + "A", "E" + "A".repeat(47)]), [friendly]);
    const many = Array.from({ length: 60 }, (_, i) => pool(i + 1));
    const out = await loadTonSparklines(many, deps);
    assert.equal(Object.keys(out).length, TON_SPARK_BATCH_SIZE); // never 60 upstream calls
    assert.equal(urls.length, TON_SPARK_BATCH_SIZE);
    assert.match(urls[0]!, /networks\/ton\/pools\/.+\/ohlcv\/minute\?aggregate=15.+token=base/);
    assert.deepEqual(out[pool(1)]?.map((p) => p.p), [1, 2]);
    await loadTonSparklines([pool(1)], deps);
    assert.equal(urls.length, TON_SPARK_BATCH_SIZE); // cache
  });
  it("429 is a hard stop until cooldown; no candles means no series", async () => {
    clearTonSparkCache();
    let calls = 0; let now = 1000;
    const deps = { now: () => now, get: async () => { calls++; return calls === 1 ? { status: 429, body: null, retryAfter: "60" } : { status: 200, body: ohlcv }; } };
    assert.deepEqual(await loadTonSparklines([pool(1)], deps), {});
    assert.deepEqual(await loadTonSparklines([pool(2), pool(3)], deps), {});
    assert.equal(calls, 1);
    now += 61_000;
    assert.equal(Object.keys(await loadTonSparklines([pool(2)], deps)).length, 1);
  });
  it("row carries its most liquid pool; native pool by zero-address contract, not symbol", () => {
    const page = (rows: Array<[string, string, string, string]>) => ({
      data: rows.map(([_a, , reserve, p], i) => ({ id: `ton_${p}`, attributes: { address: p, base_token_price_usd: "1", reserve_in_usd: reserve, volume_usd: { h24: "9000" }, price_change_percentage: { h24: "1" } }, relationships: { base_token: { data: { id: `t${i}` } } } })),
      included: rows.map(([a, s], i) => ({ type: "token", id: `t${i}`, attributes: { address: a, symbol: s, name: s } })),
    });
    const pages = [page([[pool(9), "JET", "5000", pool(1)], [`0:${"0".repeat(64)}`, "TON", "8000", pool(3)], [pool(8), "TON", "99999", pool(4)]]), page([[pool(9), "JET", "90000", pool(2)]])];
    assert.equal(expandedTonJettons(pages).find((c) => c.symbol === "JET")?.poolAddress, pool(2));
    assert.equal(nativeTonPoolAddress(pages), pool(3)); // copycat's bigger pool never wins
  });
  it("transient failure is retryable, never a cached blank; real empty is a miss", async () => {
    clearTonSparkCache();
    let calls = 0;
    const flaky = { get: async () => { calls++; return calls === 1 ? { status: 500, body: null } : { status: 200, body: ohlcv }; } };
    const first = await loadTonSparklinesDetailed([pool(1)], flaky);
    assert.deepEqual(first.sparks, {}); assert.ok(first.retryMs > 0);
    assert.equal(Object.keys((await loadTonSparklinesDetailed([pool(1)], flaky)).sparks).length, 1); // retried at once, not 2m blank
    let empty = 0;
    const none = { get: async () => { empty++; return { status: 200, body: { data: { attributes: { ohlcv_list: [] } } } }; } };
    assert.equal((await loadTonSparklinesDetailed([pool(2)], none)).retryMs, 0);
    await loadTonSparklinesDetailed([pool(2)], none); assert.equal(empty, 1);
  });
  it("shared store serves a cold instance with no upstream; cache-only never fetches", async () => {
    clearTonSparkCache();
    const pts = [{ t: 1, p: 1 }, { t: 2, p: 2 }];
    const mem = new Map([[pool(1), pts]]);
    const store = { get: async (ps: string[]) => Object.fromEntries(ps.filter((x) => mem.has(x)).map((x) => [x, mem.get(x)!])), set: async (x: string, v: typeof pts) => { mem.set(x, v); } };
    let calls = 0;
    const deps = { store, get: async () => { calls++; return { status: 200, body: ohlcv }; } };
    assert.deepEqual((await loadTonSparklinesDetailed([pool(1)], deps)).sparks[pool(1)], pts);
    assert.equal(calls, 0); // warm in Redis = instant, no GeckoTerminal
    assert.deepEqual(Object.keys(await cachedTonSparklines([pool(1), pool(2)], { store })), [pool(1)]); // feed carries warm only
    await loadTonSparklinesDetailed([pool(2)], deps);
    assert.equal(calls, 1); assert.ok(mem.has(pool(2))); // written through for the next instance
  });
  it("upstream budget stays under the free limit and says when to retry", async () => {
    clearTonSparkCache();
    let calls = 0; let now = 1_000_000;
    const deps = { now: () => now, get: async () => { calls++; return { status: 200, body: ohlcv }; } };
    for (let i = 0; i < TON_SPARK_UPSTREAM_PER_MIN; i += TON_SPARK_BATCH_SIZE)
      await loadTonSparklinesDetailed(Array.from({ length: TON_SPARK_BATCH_SIZE }, (_, j) => pool(i + j + 1)), deps);
    assert.equal(calls, TON_SPARK_UPSTREAM_PER_MIN);
    const blocked = await loadTonSparklinesDetailed([pool(99)], deps);
    assert.equal(calls, TON_SPARK_UPSTREAM_PER_MIN); assert.ok(blocked.retryMs > 0 && blocked.retryMs <= 60_000);
    now += 61_000;
    assert.equal(Object.keys((await loadTonSparklinesDetailed([pool(99)], deps)).sparks).length, 1);
  });
  it("per-IP miss budget: junk pools cannot take the shared minute, cache hits free (audit M2)", async () => {
    clearTonSparkCache();
    let calls = 0; const now = 2_000_000;
    const deps = { now: () => now, get: async () => { calls++; return { status: 200, body: ohlcv }; } };
    for (let i = 0; i < TON_SPARK_IP_MISS_PER_MIN; i += TON_SPARK_BATCH_SIZE)
      await loadTonSparklinesDetailed(Array.from({ length: Math.min(TON_SPARK_BATCH_SIZE, TON_SPARK_IP_MISS_PER_MIN - i) }, (_, j) => pool(i + j + 1)), deps, "203.0.113.7");
    assert.equal(calls, TON_SPARK_IP_MISS_PER_MIN);
    const blocked = await loadTonSparklinesDetailed([pool(99)], deps, "203.0.113.7");
    assert.equal(calls, TON_SPARK_IP_MISS_PER_MIN); assert.ok(blocked.retryMs > 0);
    assert.equal(Object.keys((await loadTonSparklinesDetailed([pool(1)], deps, "203.0.113.7")).sparks).length, 1); // warm still free
    assert.equal(Object.keys((await loadTonSparklinesDetailed([pool(99)], deps, "203.0.113.8")).sparks).length, 1); // other users keep headroom
  });
});
