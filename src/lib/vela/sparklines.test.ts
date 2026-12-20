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
  parseGeckoTokenPools,
  parseGeckoTopPools,
  normalizeSpark24h,
  spark429CooldownMs,
  sparkDomainX,
  sparkMinSpanFraction,
  sparkSegments,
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

  it("retries server errors but NEVER a 429, and cools down instead", () => {
    assert.equal(isRetryableStatus(429), false);
    assert.equal(spark429CooldownMs(), 60_000);
    assert.equal(spark429CooldownMs("30"), 30_000);
    assert.equal(spark429CooldownMs("1"), 5_000);
    assert.equal(spark429CooldownMs("99999"), 300_000);
    assert.equal(spark429CooldownMs("junk"), 60_000);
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

  it("parses the top pool AND the mint's own side; unproven side is skipped, never guessed", () => {
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const pool = (id: string, base: string, quote: string) => ({
      id: `solana_${id}`, type: "pool", attributes: { address: id },
      relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
    });
    const token = (mint: string, poolId?: string | string[]) => ({
      attributes: { address: mint },
      relationships: { top_pools: { data: (Array.isArray(poolId) ? poolId : poolId ? [poolId] : []).map((id) => ({ id: `solana_${id}` })) } },
    });
    const payload = {
      data: [
        token(SOL, "PoolA"), // SOL is base
        token(USDC, "PoolA"), // same pool, USDC is quote — token=base here would draw SOL
        token(BONK, "PoolB"), // pool not in included: side unproven
        token("NeitherMint", "PoolC"),
        token("BothMint", "PoolD"),
        token("NoPoolMint"),
        { attributes: {}, relationships: {} },
      ],
      included: [pool("PoolA", SOL, USDC), pool("PoolC", SOL, USDC), pool("PoolD", "BothMint", "BothMint")],
    };
    assert.deepEqual(parseGeckoTopPools(payload), {
      [SOL]: [{ pool: "PoolA", side: "base" }],
      [USDC]: [{ pool: "PoolA", side: "quote" }],
    });
    assert.deepEqual(parseGeckoTopPools(null), {});
    assert.deepEqual(parseGeckoTopPools({ data: [token(SOL, "PoolA")] }), {}); // no included at all
  });

  it("keeps up to three proven top pools in order, skipping unproven and duplicate pools", () => {
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const pool = (id: string, base: string, quote: string) => ({
      id: `solana_${id}`, type: "pool", attributes: { address: id },
      relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
    });
    const token = (mint: string, poolIds: string[]) => ({
      attributes: { address: mint },
      relationships: { top_pools: { data: poolIds.map((id) => ({ id: `solana_${id}` })) } },
    });
    const payload = {
      // SparsePool first (the 2026-12-20 flat-graph shape), then an unproven
      // pool, a duplicate, and two proven pools; the cap stops at three.
      data: [token(SOL, ["SparsePool", "UnprovenPool", "SparsePool", "QuotePool", "ThirdPool", "FourthPool"])],
      included: [
        pool("SparsePool", SOL, USDC),
        pool("UnprovenPool", USDC, BONK), // SOL on neither side
        pool("QuotePool", USDC, SOL), // SOL is quote here: side must flip per pool
        pool("ThirdPool", SOL, BONK),
        pool("FourthPool", SOL, USDC),
      ],
    };
    assert.deepEqual(parseGeckoTopPools(payload), {
      [SOL]: [
        { pool: "SparsePool", side: "base" },
        { pool: "QuotePool", side: "quote" },
        { pool: "ThirdPool", side: "base" },
      ],
    });
  });

  it("discovery parser screens spoof-liquidity pools by volume/reserve and ranks by volume", () => {
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const pool = (id: string, base: string, quote: string, reserve: string, volume: string) => ({
      id: `solana_${id}`, type: "pool",
      attributes: { address: id, reserve_in_usd: reserve, volume_usd: { h24: volume } },
      relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
    });
    const payload = {
      data: [
        pool("SpoofPool", BONK, SOL, "1988322936", "4358223"), // live shape: ratio 0.0022
        pool("RealPool", SOL, USDC, "15060502", "35027054"), // live shape: ratio 2.33
        pool("QuotePool", USDC, SOL, "3951255", "641738"),
        pool("UnprovenPool", USDC, BONK, "1000000", "900000"), // SOL on neither side
        pool("NoVolumePool", SOL, USDC, "1000000", "0"),
        pool("DustPool", SOL, USDC, "100", "50"), // ratio passes, absolute floors reject
      ],
      included: [],
    };
    assert.deepEqual(parseGeckoTokenPools(payload, SOL), [
      { pool: "RealPool", side: "base" },
      { pool: "QuotePool", side: "quote" },
    ]);
    assert.deepEqual(parseGeckoTokenPools(null, SOL), []);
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

  it("normalizes real closes to hourly buckets: 24h cutoff, empty hours stay empty, no interpolation", () => {
    const H = 3_600_000;
    const now = 1000 * H; // hour-aligned
    const points = [];
    for (let h = 24; h >= 1; h -= 1) {
      if (h === 10 || h === 9) continue; // a real hole
      points.push({ t: now - h * H, p: 100 + h });
      points.push({ t: now - h * H + 30 * 60_000, p: 200 + h }); // later close in the same hour wins
    }
    points.push({ t: now - 25 * H, p: 1 }); // too old
    points.push({ t: now + H, p: 1 }); // future
    points.push({ t: now - 2 * H + 30 * 60_000, p: 999 }); // duplicate time: last wins
    const out = normalizeSpark24h(points.reverse(), now);
    // reverse() puts the duplicate first, so the original close is the last seen for that time
    assert.equal(out.length, 22);
    assert.ok(out.every((point) => point.p > 200 && point.p < 300));
    assert.ok(!out.some((point) => point.t >= now - 10 * H && point.t < now - 8 * H)); // hole not filled
    assert.deepEqual([...out].sort((a, b) => a.t - b.t), out);
  });

  it("blanks thin or stub series instead of stretching them (and a 5-point synthetic shape never passes)", () => {
    const H = 3_600_000;
    const now = 1000 * H;
    const hourly = (hours: number[]) => hours.map((h) => ({ t: now - h * H, p: 10 }));
    assert.deepEqual(normalizeSpark24h(hourly([24, 6, 1, 0.1, 0]), now), []); // old % -change shape
    assert.deepEqual(normalizeSpark24h(hourly(Array.from({ length: 11 }, (_, i) => 23 - i * 2)), now), []); // 11 points
    assert.deepEqual(normalizeSpark24h(hourly(Array.from({ length: 18 }, (_, i) => 17 - i)), now), []); // 17h span
    assert.equal(normalizeSpark24h(hourly(Array.from({ length: 19 }, (_, i) => 18 - i)), now).length, 19); // exactly 18h
    // A liquid coin's 96 fifteen-minute candles pass comfortably.
    const sol = Array.from({ length: 96 }, (_, i) => ({ t: now - (95 - i) * 15 * 60_000, p: 150 + i / 10 }));
    assert.ok(normalizeSpark24h(sol, now).length >= 23);
    assert.deepEqual(normalizeSpark24h([], now), []);
    // The same series re-checked 8h later (stale cache kept through misses) no longer clears the floor.
    assert.deepEqual(normalizeSpark24h(normalizeSpark24h(sol, now), now + 8 * H), []);
  });

  it("fixed domain: x is the real place in the day, gaps over 2.5h break the line", () => {
    const H = 3_600_000;
    assert.equal(sparkDomainX(12 * H, 0, 24 * H, 72), 36);
    assert.equal(sparkDomainX(-H, 0, 24 * H, 72), 0);
    assert.equal(sparkDomainX(25 * H, 0, 24 * H, 72), 72);
    const points = [0, 1, 2, 6, 7, 20].map((h) => ({ t: h * H, p: 1 })); // 4h hole; lone 20h point
    assert.deepEqual(sparkSegments(points, 0, 24 * H).map((seg) => seg.map((point) => point.t / H)), [[0, 1, 2], [6, 7]]);
    assert.deepEqual(sparkSegments(points, 3 * H, 24 * H).map((seg) => seg.length), [2]); // outside dropped
    assert.deepEqual(sparkSegments([{ t: 0, p: 1 }, { t: 2.5 * H, p: 1 }], 0, 24 * H).length, 1); // exactly 2.5h joins
  });

  it("2% floor only for exact USDC/USDT mints, never by symbol", () => {
    assert.equal(sparkMinSpanFraction("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), 0.02);
    assert.equal(sparkMinSpanFraction("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"), 0.02);
    assert.equal(sparkMinSpanFraction(SOL), 0.005);
    assert.equal(sparkMinSpanFraction("USDC"), 0.005);
    assert.equal(sparkMinSpanFraction(null), 0.005);
  });

  it("storage key is v2 so cached synthetic lines are purged", () => {
    assert.equal(SPARK_STORAGE_KEY, "solportal:sparks:v2");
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
    fetchBatch: async (mints) => ({ sparks: await fetchBatch(mints) }),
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
      throw new Error("sparklines 500");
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
      if (attempts === 1) throw new Error("sparklines 500");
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
