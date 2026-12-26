// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bigFourChartId, parseBigFourChart } from "@/lib/vela/big-four-chart";
import { clearBigFourChartCache, handleBigFourChart, loadBigFourChart } from "@/lib/vela/big-four-chart.server";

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
