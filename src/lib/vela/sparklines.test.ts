// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SPARK_BATCH_SIZE,
  SPARK_MISS_TTL_MS,
  SPARK_TTL_MS,
  backoffDelay,
  chunk,
  isRetryableStatus,
  mapLimited,
  parseGeckoOhlcv,
  parseGeckoTopPools,
  pickDexScreenerSeries,
  seriesFromPriceChanges,
  sparkTrendUp,
  uniqueMints,
} from "./sparklines.ts";
import { SPARK_STORAGE_KEY, createSparkStore } from "./spark-store.ts";

const SOL = "So11111111111111111111111111111111111111112";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("sparkline helpers", () => {
  it("chunks and de-duplicates mints", () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunk([], 3), []);
    assert.deepEqual(uniqueMints([" a", "b", "a", "", "b "]), ["a", "b"]);
  });

  it("backs off exponentially, honours Retry-After, and caps", () => {
    assert.equal(backoffDelay(0), 800);
    assert.equal(backoffDelay(1), 1600);
    assert.equal(backoffDelay(10), 6000);
    assert.equal(backoffDelay(0, "2"), 2000);
    assert.equal(backoffDelay(0, "120"), 6000);
    assert.equal(backoffDelay(1, "junk"), 1600);
  });

  it("retries only rate limits and server errors", () => {
    assert.equal(isRetryableStatus(429), true);
    assert.equal(isRetryableStatus(503), true);
    assert.equal(isRetryableStatus(404), false);
    assert.equal(isRetryableStatus(400), false);
  });

  it("mapLimited keeps order, caps concurrency, and turns throws into undefined", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      if (n === 4) throw new Error("boom");
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, undefined, 50, 60]);
    assert.equal(peak, 2);
  });

  it("parses GeckoTerminal top pools from tokens/multi", () => {
    const payload = {
      data: [
        { attributes: { address: SOL }, relationships: { top_pools: { data: [{ id: "solana_PoolA" }, { id: "solana_PoolB" }] } } },
        { attributes: { address: BONK }, relationships: { top_pools: { data: [] } } },
        { attributes: {}, relationships: {} },
      ],
    };
    assert.deepEqual(parseGeckoTopPools(payload), { [SOL]: "PoolA" });
    assert.deepEqual(parseGeckoTopPools(null), {});
  });

  it("parses GeckoTerminal OHLCV closes oldest first", () => {
    const payload = { data: { attributes: { ohlcv_list: [[300, 1, 1, 1, 3, 9], [100, 1, 1, 1, 1, 9], ["x"], [200, 1, 1, 1, 0, 9], [150, 1, 1, 1, "2", 9]] } } };
    assert.deepEqual(parseGeckoOhlcv(payload), [
      { t: 100_000, p: 1 },
      { t: 150_000, p: 2 },
      { t: 300_000, p: 3 },
    ]);
    assert.deepEqual(parseGeckoOhlcv(payload, 2), [
      { t: 150_000, p: 2 },
      { t: 300_000, p: 3 },
    ]);
    assert.deepEqual(parseGeckoOhlcv({ errors: [{ status: "429" }] }), []);
  });

  it("builds a coarse series from price changes", () => {
    const now = 1_000_000_000;
    const series = seriesFromPriceChanges(110, { h24: 10, h6: 0, h1: null, m5: "-50" }, now);
    assert.equal(series.length, 4);
    assert.equal(series[0]!.t, now - 24 * 3_600_000);
    assert.ok(Math.abs(series[0]!.p - 100) < 1e-9);
    assert.equal(series[1]!.p, 110);
    assert.equal(series[2]!.p, 220);
    assert.deepEqual(series[3], { t: now, p: 110 });
    assert.deepEqual(seriesFromPriceChanges(null, { h24: 1 }, now), []);
    assert.deepEqual(seriesFromPriceChanges(5, { h6: 1 }, now), []);
    assert.deepEqual(seriesFromPriceChanges(5, { h24: -100 }, now), []);
  });

  it("picks the most liquid DEX Screener pair where the mint is the base token", () => {
    const now = 5_000_000_000;
    const pairs = [
      { baseToken: { address: BONK }, priceUsd: "2", priceChange: { h24: 100 }, liquidity: { usd: 10 } },
      { baseToken: { address: BONK }, priceUsd: "4", priceChange: { h24: 100 }, liquidity: { usd: 1000 } },
      { baseToken: { address: SOL }, quoteToken: { address: BONK }, priceUsd: "150", priceChange: { h24: 0 }, liquidity: { usd: 5 } },
      { baseToken: { address: "Other" }, priceUsd: "1", priceChange: { h24: 1 } },
    ];
    const out = pickDexScreenerSeries(pairs, [BONK], now);
    assert.deepEqual(Object.keys(out), [BONK]);
    assert.deepEqual(out[BONK], [
      { t: now - 24 * 3_600_000, p: 2 },
      { t: now, p: 4 },
    ]);
    assert.deepEqual(pickDexScreenerSeries({ error: "x" }, [BONK], now), {});
  });

  it("colours by the 24h change when known, else by the series", () => {
    const down = [
      { t: 0, p: 2 },
      { t: 1, p: 1 },
    ];
    assert.equal(sparkTrendUp(down), false);
    assert.equal(sparkTrendUp(down, 3.2), true);
    assert.equal(sparkTrendUp(down, null), false);
    assert.equal(sparkTrendUp([], -1), false);
  });
});

// ---------- spark store ----------

function harness(fetchBatch: (mints: string[]) => Promise<Record<string, Array<{ t: number; p: number }>>>, storage: Map<string, string> | null = null) {
  let clock = 1_000_000;
  const timers: Array<{ at: number; fn: () => void }> = [];
  const store = createSparkStore({
    fetchBatch,
    storage: storage ? { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) } : null,
    now: () => clock,
    schedule: (fn, ms) => void timers.push({ at: clock + ms, fn }),
    batchDelayMs: 10,
  });
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  };
  return {
    store,
    advance: async (ms: number) => {
      clock += ms;
      for (;;) {
        await settle();
        const due = timers.filter((t) => t.at <= clock);
        if (!due.length) break;
        for (const t of due) timers.splice(timers.indexOf(t), 1);
        due.forEach((t) => t.fn());
      }
    },
  };
}

const series = (p: number) => [
  { t: 1, p },
  { t: 2, p: p + 1 },
];

describe("spark store", () => {
  it("batches requests made together into one call", async () => {
    const calls: string[][] = [];
    const { store, advance } = harness(async (mints) => {
      calls.push(mints);
      return { [SOL]: series(1), [BONK]: series(2) };
    });
    store.request(SOL);
    store.request(BONK);
    store.request(SOL);
    assert.equal(store.get(SOL).status, "loading");
    await advance(10);
    assert.deepEqual(calls, [[SOL, BONK]]);
    assert.equal(store.get(SOL).status, "ready");
    assert.deepEqual(store.get(BONK).points, series(2));
  });

  it("splits big batches and serves fresh cache without refetching", async () => {
    const calls: string[][] = [];
    const mints = Array.from({ length: SPARK_BATCH_SIZE + 3 }, (_, i) => `mint${i}`);
    const { store, advance } = harness(async (batch) => {
      calls.push(batch);
      return Object.fromEntries(batch.map((m) => [m, series(1)]));
    });
    mints.forEach((m) => store.request(m));
    await advance(10);
    assert.deepEqual(calls.map((c) => c.length), [SPARK_BATCH_SIZE, 3]);
    mints.forEach((m) => store.request(m));
    await advance(10);
    assert.equal(calls.length, 2);
    await advance(SPARK_TTL_MS);
    store.request(mints[0]!);
    await advance(10);
    assert.equal(calls.length, 3);
  });

  it("retries a failed batch with backoff, then marks it missing", async () => {
    let attempts = 0;
    const { store, advance } = harness(async () => {
      attempts += 1;
      throw new Error("429");
    });
    store.request(SOL);
    await advance(10);
    assert.equal(attempts, 1);
    assert.equal(store.get(SOL).status, "loading");
    await advance(1_000);
    assert.equal(attempts, 2);
    await advance(2_000);
    assert.equal(attempts, 3);
    assert.equal(store.get(SOL).status, "missing");
  });

  it("recovers when a retry succeeds", async () => {
    let attempts = 0;
    const { store, advance } = harness(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("429");
      return { [SOL]: series(5) };
    });
    store.request(SOL);
    await advance(10);
    await advance(1_000);
    assert.equal(store.get(SOL).status, "ready");
  });

  it("asks again for a missing mint only after the miss window", async () => {
    let calls = 0;
    const { store, advance } = harness(async () => {
      calls += 1;
      return {};
    });
    store.request(BONK);
    await advance(10);
    assert.equal(store.get(BONK).status, "missing");
    store.request(BONK);
    await advance(10);
    assert.equal(calls, 1);
    await advance(SPARK_MISS_TTL_MS);
    store.request(BONK);
    await advance(10);
    assert.equal(calls, 2);
  });

  it("notifies subscribers and persists to storage for the next load", async () => {
    const storage = new Map<string, string>();
    const { store, advance } = harness(async () => ({ [SOL]: series(7) }), storage);
    let hits = 0;
    const off = store.subscribe(SOL, () => (hits += 1));
    store.request(SOL);
    await advance(10);
    off();
    assert.equal(hits, 1);
    assert.ok(storage.get(SPARK_STORAGE_KEY)?.includes(SOL));

    let fetched = false;
    const next = harness(async () => {
      fetched = true;
      return {};
    }, storage);
    assert.equal(next.store.get(SOL).status, "ready");
    next.store.request(SOL);
    await next.advance(10);
    assert.equal(fetched, false);
  });
});
