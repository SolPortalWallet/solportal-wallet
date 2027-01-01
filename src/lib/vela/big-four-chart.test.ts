// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bigFourChartId, parseBigFourChart } from "@/lib/vela/big-four-chart";
import { clearBigFourChartCache, handleBigFourChart, loadBigFourChart, type BigFourChartStore } from "@/lib/vela/big-four-chart.server";

const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const POOL = "0x58F876857a02D6762E0101bb5C46A8c1ED44Dc16";
const NOW = 1_767_000_000_000;

function topPools() {
  return {
    data: [
      {
        id: `bsc_${WBNB}`,
        type: "token",
        attributes: { address: WBNB },
        relationships: { top_pools: { data: [{ id: `bsc_${POOL}`, type: "pool" }] } },
      },
    ],
    included: [
      {
        id: `bsc_${POOL}`,
        type: "pool",
        attributes: { address: POOL },
        relationships: {
          base_token: { data: { id: `bsc_${WBNB}`, type: "token" } },
          quote_token: { data: { id: "bsc_0x55d398326f99059fF775485246999027B3197955", type: "token" } },
        },
      },
      { id: `bsc_${WBNB}`, type: "token", attributes: { address: WBNB } },
    ],
  };
}

const ohlcv = {
  data: {
    attributes: {
      ohlcv_list: [
        [NOW / 1000 - 900, 460, 465, 459, 463.77, 12],
        [NOW / 1000 - 1800, 458, 461, 457, 460, 9],
      ],
    },
  },
};

describe("big-four coin page charts (Joe, 2026-12-26: Solana charts work, big 4 don't)", () => {
  it("maps only exact Instaswap target ids, never symbols", () => {
    assert.equal(bigFourChartId("btc.btc"), "btc");
    assert.equal(bigFourChartId("eth.eth"), "eth");
    assert.equal(bigFourChartId("bsc.bnb"), "bnb");
    assert.equal(bigFourChartId("ton.gram"), "gram");
    assert.equal(bigFourChartId("ton.ton"), "gram");
    assert.equal(bigFourChartId("BTC"), null);
    assert.equal(bigFourChartId("base.eth"), null);
    assert.equal(bigFourChartId(null), null);
  });

  it("BNB candles come from the pinned WBNB contract's proven-side pool", async () => {
    clearBigFourChartCache();
    const urls: string[] = [];
    const out = await loadBigFourChart("bnb", "15m", {
      store: null,
      now: () => NOW,
      get: async (url) => {
        urls.push(url);
        return { ok: true, body: url.includes("tokens/multi") ? topPools() : ohlcv };
      },
    });
    assert.equal(out.candles.length, 2);
    assert.equal(out.candles.at(-1)?.c, 463.77);
    assert.equal(out.pool, POOL);
    assert.equal(out.side, "base");
    assert.match(urls[0]!, /networks\/bsc\/tokens\/multi\/0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c/);
    assert.match(urls[1]!, new RegExp(`networks/bsc/pools/${POOL}/ohlcv/minute\\?aggregate=15`));
    assert.match(urls[1]!, /token=base/);
  });

  it("GRAM rides the pinned Telegram pool loader, junk coins never fetch", async () => {
    clearBigFourChartCache();
    let gramCalls = 0;
    const deps = {
      store: null,
      now: () => NOW,
      get: async () => {
        throw new Error("EVM door must not serve GRAM");
      },
      gram: async () => {
        gramCalls += 1;
        return { candles: [{ t: NOW - 900_000, o: 1.4, h: 1.5, l: 1.3, c: 1.45, v: 3 }], retryMs: 0 };
      },
    };
    const out = await loadBigFourChart("gram", "1H", deps);
    assert.equal(out.candles.length, 1);
    assert.equal(gramCalls, 1);
    const bad = await handleBigFourChart(new Request("https://x.test/api/big-four-chart?coin=BTC&tf=15m"), deps);
    assert.equal(bad.status, 400);
  });

  it("transient upstream is retryMs, never a remembered no-chart", async () => {
    clearBigFourChartCache();
    const out = await loadBigFourChart("eth", "15m", {
      store: null,
      now: () => NOW,
      get: async () => ({ ok: false, transient: true, waitMs: 7_000 }),
    });
    assert.deepEqual(out.candles, []);
    assert.equal(out.retryMs, 7_000);
    assert.equal(out.unavailable, null);
  });

  it("client parse is identity-bound to coin + timeframe", () => {
    const body = {
      coin: "bnb",
      tf: "15m",
      candles: [{ t: NOW - 900_000, o: 460, h: 465, l: 459, c: 463.77, v: 12 }],
      pool: POOL,
      side: "base",
      stale: false,
      asOf: null,
      retryMs: 0,
      unavailable: null,
    };
    assert.equal(parseBigFourChart(body, "bnb", "15m")?.candles.length, 1);
    assert.equal(parseBigFourChart(body, "btc", "15m"), null);
    assert.equal(parseBigFourChart(body, "bnb", "1H"), null);
    assert.equal(parseBigFourChart({ ...body, candles: [{ t: NOW, o: -1, h: 1, l: 1, c: 1, v: 1 }] }, "bnb", "15m")?.candles.length, 0);
  });
});

describe("big-four chart shared last-good (Joe, 2026-12-31: ETH chart stuck busy)", () => {
  const HOUR = 60 * 60_000;
  const candle = (c: number) => [{ t: NOW - 900_000, o: c, h: c, l: c, c, v: 1 }];
  const storedAnswer = (coin: string, tf: string, at: number, c = 3000) => ({
    at,
    answer: { coin, tf, candles: candle(c), pool: POOL, side: "base", stale: false, asOf: null, retryMs: 0, unavailable: null },
  });
  function fakeStore(seed: { answers?: Record<string, unknown>; pools?: Record<string, unknown> } = {}) {
    const answers = new Map(Object.entries(seed.answers ?? {}));
    const pools = new Map(Object.entries(seed.pools ?? {}));
    const writes: string[] = [];
    const store: BigFourChartStore = {
      getAnswer: async (coin, tf) => answers.get(`${coin}:${tf}`) ?? null,
      setAnswer: async (coin, tf, value) => { writes.push(`answer:${coin}:${tf}`); answers.set(`${coin}:${tf}`, value); },
      getPools: async (coin) => pools.get(coin) ?? null,
      setPools: async (coin, value) => { writes.push(`pools:${coin}`); pools.set(coin, value); },
    };
    return { store, answers, pools, writes };
  }
  const busy = async () => ({ ok: false as const, transient: true, waitMs: 42_000 });

  it("cold instance + budget denial serves labelled stale for every chart coin", async () => {
    for (const coin of ["eth", "bnb", "btc", "usdc-eth", "usdt-eth"] as const) {
      clearBigFourChartCache();
      const { store, writes } = fakeStore({ answers: { [`${coin}:15m`]: storedAnswer(coin, "15m", NOW - HOUR) } });
      const out = await loadBigFourChart(coin, "15m", { store, now: () => NOW, get: busy });
      assert.equal(out.candles.length, 1, coin);
      assert.equal(out.stale, true, coin);
      assert.equal(out.asOf, NOW - HOUR, coin);
      assert.equal(out.retryMs, 0, coin);
      assert.deepEqual(writes, [], `${coin}: stale serve never writes`);
    }
    clearBigFourChartCache();
    const { store } = fakeStore({ answers: { "gram:15m": storedAnswer("gram", "15m", NOW - HOUR, 1.4) } });
    const gram = await loadBigFourChart("gram", "15m", { store, now: () => NOW, gram: async () => null });
    assert.equal(gram.stale, true);
    assert.equal(gram.asOf, NOW - HOUR);
  });

  it("stored answer inside the timeframe TTL serves fresh with zero upstream spend", async () => {
    clearBigFourChartCache();
    const { store } = fakeStore({ answers: { "eth:15m": storedAnswer("eth", "15m", NOW - 5 * 60_000) } });
    let calls = 0;
    const out = await loadBigFourChart("eth", "15m", {
      store, now: () => NOW,
      get: async () => { calls += 1; return { ok: false as const, transient: true, waitMs: 1_000 }; },
    });
    assert.equal(calls, 0);
    assert.equal(out.stale, false);
    assert.equal(out.candles[0]?.c, 3000);
  });

  it("stale older than 6h refuses; exactly 6h still serves labelled", async () => {
    clearBigFourChartCache();
    const old = fakeStore({ answers: { "eth:15m": storedAnswer("eth", "15m", NOW - 6 * HOUR - 1) } });
    const refused = await loadBigFourChart("eth", "15m", { store: old.store, now: () => NOW, get: busy });
    assert.deepEqual(refused.candles, []);
    assert.equal(refused.retryMs, 42_000);
    clearBigFourChartCache();
    const edge = fakeStore({ answers: { "eth:15m": storedAnswer("eth", "15m", NOW - 6 * HOUR) } });
    const served = await loadBigFourChart("eth", "15m", { store: edge.store, now: () => NOW, get: busy });
    assert.equal(served.stale, true);
    assert.equal(served.candles.length, 1);
  });

  it("wrong coin or timeframe in the store never crosses", async () => {
    for (const poison of [storedAnswer("bnb", "15m", NOW - HOUR), storedAnswer("eth", "1H", NOW - HOUR),
      { ...storedAnswer("eth", "15m", NOW - HOUR), answer: { ...storedAnswer("eth", "15m", NOW - HOUR).answer, stale: true, asOf: NOW - HOUR } },
      storedAnswer("eth", "15m", NOW + HOUR)]) {
      clearBigFourChartCache();
      const { store } = fakeStore({ answers: { "eth:15m": poison } });
      const out = await loadBigFourChart("eth", "15m", { store, now: () => NOW, get: busy });
      assert.deepEqual(out.candles, []);
      assert.equal(out.retryMs, 42_000);
    }
  });

  it("fresh upstream answer is not masked by stored stale, and writes once", async () => {
    clearBigFourChartCache();
    const { store, answers, writes } = fakeStore({
      answers: { "bnb:15m": storedAnswer("bnb", "15m", NOW - HOUR, 111) },
      pools: { bnb: { at: NOW - 60_000, refs: [{ pool: POOL, side: "base" }] } },
    });
    const urls: string[] = [];
    const out = await loadBigFourChart("bnb", "15m", {
      store, now: () => NOW,
      get: async (url) => { urls.push(url); return { ok: true as const, body: ohlcv }; },
    });
    assert.equal(out.stale, false);
    assert.equal(out.candles.at(-1)?.c, 463.77);
    // Stored pool refs skip discovery: OHLCV is the only upstream call.
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /ohlcv/);
    // Write-on-fresh only: one answer SET, no pool SET (winner unchanged).
    assert.deepEqual(writes, ["answer:bnb:15m"]);
    assert.equal((answers.get("bnb:15m") as { at: number }).at, NOW);
  });

  it("cold pool discovery writes pool refs once; junk stored pools are ignored", async () => {
    clearBigFourChartCache();
    const { store, writes } = fakeStore({
      pools: { bnb: { at: NOW - 60_000, refs: [{ pool: "not-a-pool", side: "base" }, { pool: POOL, side: "sideways" }] } },
    });
    const urls: string[] = [];
    const out = await loadBigFourChart("bnb", "15m", {
      store, now: () => NOW,
      get: async (url) => { urls.push(url); return { ok: true as const, body: url.includes("tokens/multi") ? topPools() : ohlcv }; },
    });
    assert.equal(out.candles.length, 2);
    assert.equal(urls.length, 2);
    assert.deepEqual(writes, ["pools:bnb", "answer:bnb:15m"]);
  });

  it("Redis down: honest busy on transient, fresh answer still served when upstream answers", async () => {
    const down: BigFourChartStore = {
      getAnswer: async () => { throw new Error("redis down"); },
      setAnswer: async () => { throw new Error("redis down"); },
      getPools: async () => { throw new Error("redis down"); },
      setPools: async () => { throw new Error("redis down"); },
    };
    clearBigFourChartCache();
    const busyOut = await loadBigFourChart("eth", "15m", { store: down, now: () => NOW, get: busy });
    assert.deepEqual(busyOut.candles, []);
    assert.equal(busyOut.retryMs, 42_000);
    assert.equal(busyOut.unavailable, null);
    clearBigFourChartCache();
    const fresh = await loadBigFourChart("bnb", "15m", {
      store: down, now: () => NOW,
      get: async (url) => ({ ok: true as const, body: url.includes("tokens/multi") ? topPools() : ohlcv }),
    });
    assert.equal(fresh.candles.length, 2);
    assert.equal(fresh.stale, false);
  });

  it("GRAM fresh writes once; GRAM stale never overwrites the shared record", async () => {
    clearBigFourChartCache();
    const { store, writes } = fakeStore();
    const fresh = await loadBigFourChart("gram", "1H", {
      store, now: () => NOW,
      gram: async () => ({ candles: candle(1.45), retryMs: 0 }),
    });
    assert.equal(fresh.stale, false);
    assert.deepEqual(writes, ["answer:gram:1H"]);
    clearBigFourChartCache();
    const staleStore = fakeStore({ answers: { "gram:1H": storedAnswer("gram", "1H", NOW - 2 * HOUR, 1.4) } });
    const stale = await loadBigFourChart("gram", "1H", {
      store: staleStore.store, now: () => NOW,
      gram: async () => ({ candles: candle(1.3), retryMs: 0, stale: true, asOf: NOW - 3 * HOUR }),
    });
    // Newest stale wins (ours, 2h) and nothing is written.
    assert.equal(stale.asOf, NOW - 2 * HOUR);
    assert.deepEqual(staleStore.writes, []);
  });
});
