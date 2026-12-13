// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { axisLabelHidden, chartRetryDelay } from "./coin-chart.ts";
import { telegramPriceText } from "./market.ts";
import { clearTonSparkCache, loadPinnedCoinCandles } from "./ton-sparklines.server.ts";

const ohlcv = (rows: unknown[]) => ({ data: { attributes: { ohlcv_list: rows } } });
const rows = [[1000, 1, 2, 1, 2, 1], [2000, 2, 3, 2, 3, 1]];
const candles = [{ t: 1_000_000, o: 1, h: 2, l: 1, c: 2, v: 1 }];
let clock = 1_800_000_000_000;
const fresh = () => { clearTonSparkCache(); clock += 2 * 60 * 60_000; return clock; };

describe("chart cache resilience (Joe's phone, 2026-12-13)", () => {
  it("cold instance serves fresh shared candles with no upstream call; keys are pinned id+tf only", async () => {
    const t = fresh(); const keys: string[] = []; let calls = 0;
    const deps = { now: () => t, get: async () => { calls++; return { status: 500, body: null }; },
      candleStore: { get: async (k: string) => { keys.push(k); return { at: t - 60_000, candles }; }, set: async () => {} } };
    const out = await loadPinnedCoinCandles("fish", "15m", deps);
    assert.equal(out?.candles.length, 1); assert.equal(out?.stale, undefined); assert.equal(calls, 0);
    assert.deepEqual(keys, ["fish:15m"]);
    assert.equal(await loadPinnedCoinCandles("../../etc", "15m", deps), null);
    assert.equal(await loadPinnedCoinCandles("fish", "15m:evil", deps), null);
    assert.deepEqual(keys, ["fish:15m"], "junk never reaches Redis");
  });
  it("stale last-good only on 500, timeout, 429 and empty, always marked with asOf", async () => {
    for (const mode of ["500", "throw", "429", "empty"] as const) {
      const t = fresh();
      const deps = { now: () => t,
        get: async () => { if (mode === "throw") throw new Error("timeout"); return { status: mode === "empty" ? 200 : Number(mode), body: ohlcv([]), retryAfter: "60" }; },
        candleStore: { get: async () => ({ at: t - 60 * 60_000, candles }), set: async () => {} } };
      const out = await loadPinnedCoinCandles("fish", "15m", deps);
      assert.equal(out?.candles.length, 1, mode); assert.equal(out?.stale, true, mode); assert.equal(out?.asOf, t - 60 * 60_000, mode);
    }
  });
  it("corrupt, oversized, future, ancient or down Redis fails open to upstream", async () => {
    for (const bad of ["junk", { at: "x", candles }, { at: 0, candles }, { candles }, null] as unknown[]) {
      const t = fresh(); let calls = 0;
      const out = await loadPinnedCoinCandles("utya", "15m", { now: () => t,
        get: async () => { calls++; return { status: 200, body: ohlcv(rows) }; },
        candleStore: { get: async () => bad, set: async () => {} } });
      assert.equal(out?.candles.length, 2); assert.equal(calls, 1);
    }
    const t = fresh();
    const out = await loadPinnedCoinCandles("utya", "15m", { now: () => t,
      get: async () => ({ status: 200, body: ohlcv(rows) }),
      candleStore: { get: async () => ({ at: t + 60 * 60_000, candles: Array(501).fill(candles[0]) }), set: async () => { throw new Error("down"); } } });
    assert.equal(out?.candles.length, 2, "future/oversized refused, write failure harmless");
    const t2 = fresh();
    assert.equal((await loadPinnedCoinCandles("utya", "15m", { now: () => t2,
      get: async () => ({ status: 200, body: ohlcv(rows) }),
      candleStore: { get: async () => { throw new Error("down"); }, set: async () => {} } }))?.candles.length, 2);
  });
  it("fresh upstream writes shared last-good; empty miss is 2 minutes, not 10", async () => {
    let t = fresh(); const saved: unknown[] = []; let calls = 0; let empty = false;
    const deps = { now: () => t, get: async () => { calls++; return { status: 200, body: ohlcv(empty ? [] : rows) }; },
      candleStore: { get: async () => null, set: async (_k: string, v: unknown) => { saved.push(v); } } };
    assert.equal((await loadPinnedCoinCandles("fish", "1H", deps))?.candles.length, 2);
    assert.equal(saved.length, 1);
    t = fresh(); empty = true; calls = 0;
    assert.deepEqual((await loadPinnedCoinCandles("fish", "15m", deps))?.candles, []);
    t += 60_000; await loadPinnedCoinCandles("fish", "15m", deps); assert.equal(calls, 1, "miss held");
    t += 61_000; empty = false;
    assert.equal((await loadPinnedCoinCandles("fish", "15m", deps))?.candles.length, 2, "miss expired at ~2m");
  });
  it("per-IP budget denial serves stale, never raises ceilings; concurrent same key is one call", async () => {
    const t = fresh(); let calls = 0;
    const deps = { now: () => t, get: async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return { status: 200, body: ohlcv(rows) }; },
      candleStore: { get: async () => null, set: async () => {} } };
    const [a, b] = await Promise.all([loadPinnedCoinCandles("fish", "15m", deps, "ip-race"), loadPinnedCoinCandles("fish", "15m", deps, "ip-race")]);
    assert.equal(calls, 1); assert.deepEqual(a, b);
    // Burn the rest of this IP's 18/min on other pinned keys, then a cold key
    // with shared last-good must come back stale instead of calling upstream.
    const ids = ["usdt", "not", "dogs", "fish", "utya", "durev", "mittens", "yoda"];
    const tfs = ["15m", "1H", "4H", "1D"] as const;
    const keys = ids.flatMap((id) => tfs.map((tf) => [id, tf] as const)).filter(([id, tf]) => !(id === "fish" && tf === "15m") && !(id === "yoda" && tf === "1D"));
    for (const [id, tf] of keys.slice(0, 17)) await loadPinnedCoinCandles(id, tf, deps, "ip-race");
    const before = calls;
    const out = await loadPinnedCoinCandles("yoda", "1D", { ...deps,
      candleStore: { get: async () => ({ at: t - 24 * 60 * 60_000, candles }), set: async () => {} } }, "ip-race");
    assert.equal(out?.stale, true); assert.equal(calls, before, "budget denial made no upstream call");
  });
  it("retryMs honoured, two retries max, pill hides its axis label, route never CDN-caches stale", () => {
    assert.equal(chartRetryDelay(15_000, 0), 15_000);
    assert.equal(chartRetryDelay(15_000, 1), 15_000);
    assert.equal(chartRetryDelay(15_000, 2), null);
    assert.equal(chartRetryDelay(0, 0), null);
    assert.equal(chartRetryDelay("junk", 0), 5_000);
    assert.equal(chartRetryDelay(10, 0), 1_000);
    assert.equal(chartRetryDelay(99_000_000, 0), 5 * 60_000);
    assert.equal(axisLabelHidden(100, 105), true);
    assert.equal(axisLabelHidden(100, 115), false);
    const chart = readFileSync(new URL("../../components/vela/ton-coin-chart.tsx", import.meta.url), "utf8");
    assert.match(chart, /Chart busy — retrying/); assert.match(chart, /ctrl\.abort\(\)/); assert.match(chart, /clearTimeout/);
    assert.match(chart, /Last good chart/);
    const route = readFileSync(new URL("../../routes/api/telegram-ton-sparklines.ts", import.meta.url), "utf8");
    assert.match(route, /!.*stale.*no-store|stale\)\) \? "public/);
  });
  it("UTYA price keeps real digits; boundaries, carry and junk", () => {
    assert.equal(telegramPriceText(0.01809), "$0.01809");
    assert.equal(telegramPriceText(0.0181), "$0.0181");
    assert.equal(telegramPriceText(0.01709), "$0.01709");
    assert.equal(telegramPriceText(0.01), "$0.01");
    assert.equal(telegramPriceText(0.76), "$0.76");
    assert.equal(telegramPriceText(0.9999), "$0.9999");
    assert.equal(telegramPriceText(0.99996), "$1");
    assert.equal(telegramPriceText(1), "$1.00");
    assert.equal(telegramPriceText(0.0027), "$0.0027");
    assert.equal(telegramPriceText(0.0000000022), "$0.0₈22");
    assert.equal(telegramPriceText(0), "$0.00");
    assert.equal(telegramPriceText(null), "—");
    assert.equal(telegramPriceText(NaN), "—");
    assert.equal(telegramPriceText(Infinity), "—");
  });
});
