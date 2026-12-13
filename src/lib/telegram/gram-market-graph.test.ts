// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// GRAM Market graph: the coin screen's cached pinned-pool quote candles
// only, honest 24h, dash on stale/sparse/short/broken. No network.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { marketSpark24h, type CoinCandle } from "./coin-chart.ts";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const NOW = 1_800_000_000_000;
const M15 = 15 * 60_000;
const candle = (t: number, o: number, c: number): CoinCandle =>
  ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
/** 96 complete 15m candles ending at NOW, 0.80 open to 0.84 close. */
const full = () => Array.from({ length: 96 }, (_, i) => {
  const p = 0.8 + (0.04 * i) / 95;
  return candle(NOW - (95 - i) * M15, i === 0 ? 0.8 : p, p);
});

describe("GRAM Market graph and 24h", () => {
  it("real 15m closes draw the line; 24h is newest close vs oldest open", () => {
    const out = marketSpark24h(full(), NOW);
    assert.equal(out.points.length, 96);
    assert.equal(out.points[0]?.p, 0.8);
    assert.ok(Math.abs(out.points.at(-1)!.p - 0.84) < 1e-12);
    assert.ok(Math.abs(out.change24hPct! - 5) < 1e-9, String(out.change24hPct));
    const down = full().map((c, i) => candle(c.t, i === 0 ? 1 : c.o, i === 95 ? 0.9 : c.c));
    assert.ok(Math.abs(marketSpark24h(down, NOW).change24hPct! + 10) < 1e-9);
  });

  it("short, sparse-days, old, future and broken series never fake a day", () => {
    // Only the last 4 hours: no line, no %, never a day stretched full width.
    assert.deepEqual(marketSpark24h(full().slice(-17), NOW), { points: [], change24hPct: null });
    // 96 candles spread over days: only the last 24h window may draw.
    const sparse = Array.from({ length: 96 }, (_, i) => candle(NOW - (95 - i) * 6 * 60 * 60_000, 1, 1 + i / 100));
    assert.deepEqual(marketSpark24h(sparse, NOW), { points: [], change24hPct: null }, "5 candles is not a day");
    assert.deepEqual(marketSpark24h([candle(NOW - 24 * 60 * 60_000, 1, 1), candle(NOW, 2, 2)], NOW), { points: [], change24hPct: null }, "2 points");
    assert.deepEqual(marketSpark24h(full(), NOW + 3 * 60 * 60_000), { points: [], change24hPct: null }, "old");
    assert.deepEqual(marketSpark24h(full(), NOW - 60 * 60_000), { points: [], change24hPct: null }, "future");
    assert.deepEqual(marketSpark24h([], NOW), { points: [], change24hPct: null });
    assert.deepEqual(marketSpark24h([candle(NOW, 1, 1)], NOW), { points: [], change24hPct: null });
    const broken = [...full(), { t: NOW, o: -1, h: 1, l: 1, c: 1, v: null }, { t: NOW, o: 1, h: 0.5, l: 2, c: 1, v: null }] as CoinCandle[];
    assert.equal(marketSpark24h(broken, NOW).points.length, 96, "broken rows dropped, never repaired");
    const absurd = full().map((c, i) => candle(c.t, i === 0 ? 0.000001 : c.o, i === 95 ? 100 : c.c));
    assert.deepEqual(marketSpark24h(absurd, NOW), { points: [], change24hPct: null }, "sanity bound, line too");
  });

  it("one shared cached gram request, stale refused, rows and sheet wired", () => {
    const spark = src("../../components/vela/ton-sparkline.tsx");
    assert.equal(spark.match(/coin=gram&tf=15m/g)?.length, 1, "exact #255 cached route, once");
    assert.doesNotMatch(spark, /coin=usdt|token=base|pools=\$\{.*gram/i);
    assert.match(spark, /body\?\.stale === true/);
    assert.match(spark, /gramSparkInflight/);
    assert.match(spark, /chartRetryDelay/);
    const market = src("../../components/vela/telegram-market.tsx");
    assert.equal(market.match(/<GramSparkline spark=\{gramSpark\} \/>/g)?.length, 2, "Market tab plus Home Market");
    assert.equal(market.match(/change24hPct: gramSpark\.change24hPct/g)?.length, 2, "same 24h rides into the GRAM screen");
    assert.match(market, /telegramMarketAction\(coin\) === "ton-gram"/, "address-less native only");
    assert.match(market, /the chart and 24h are GRAM in the pinned DeDust GRAM\/USDT pool/);
    // Feed and signer untouched: GRAM still has no pool row to borrow.
    assert.match(src("./ton-market.ts"), /poolAddress: null, change24hPct: null/);
  });
});
