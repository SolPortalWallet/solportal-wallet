// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  coinSheetAxisPriceTexts,
  coinSheetCandleAgeNote,
  coinSheetChangeText,
  coinSheetChartPriceText,
  coinSheetLineSegments,
  coinSheetPriceText,
  coinSheetSellPair,
  coinSheetSparseNote,
  coinSheetUnverifiedNote,
  parseJupiterCoinPrice,
  parseSolanaCoinChart,
  provenCoinSheetBalances,
  solanaChartGeometry,
  type CoinSheetHoldings,
} from "./solana-coin-sheet.ts";
import type { CoinCandle } from "@/lib/telegram/coin-chart";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
/** The gate's copycat Bonk mint (2026-12-16): same name, zero credited pools. */
const COPYCAT = "BonkUg9t46HnxF4erZzmnB4Ae6oEcDS4V66zqUoUhwWY";
const POOL = "5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9";
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const candle = (t: number, c = 1): CoinCandle => ({ t, o: c, h: c, l: c, c, v: null });
const answer = (over: Record<string, unknown> = {}) => ({
  mint: BONK,
  tf: "15m",
  candles: [candle(T0, 0.0000018)],
  pool: POOL,
  side: "base",
  liquidityUsd: 171_420,
  volume24hUsd: 149_222,
  generatedAt: T0,
  stale: false,
  asOf: null,
  retryMs: 0,
  unavailable: null,
  ...over,
});

describe("Solana coin sheet chart answer", () => {
  it("drops a late answer for an old mint or another timeframe", () => {
    assert.equal(parseSolanaCoinChart(answer(), COPYCAT, "15m"), null);
    assert.equal(parseSolanaCoinChart(answer(), BONK, "1H"), null);
    assert.equal(parseSolanaCoinChart(null, BONK, "15m"), null);
    assert.equal(parseSolanaCoinChart(answer(), BONK, "15m")?.candles.length, 1);
  });

  it("refuses candles without a proven pool and side, and stats without that pool", () => {
    for (const over of [{ pool: null }, { pool: "not-a-pool" }, { side: null }, { side: "both" }]) {
      const parsed = parseSolanaCoinChart(answer(over), BONK, "15m")!;
      assert.deepEqual(parsed.candles, [], JSON.stringify(over));
    }
    const noPool = parseSolanaCoinChart(answer({ pool: null, unavailable: "no-credited-pool" }), BONK, "15m")!;
    assert.equal(noPool.liquidityUsd, null);
    assert.equal(noPool.volume24hUsd, null);
    assert.equal(noPool.unavailable, "no-credited-pool");
    assert.equal(parseSolanaCoinChart(answer({ unavailable: "safe" }), BONK, "15m")?.unavailable, null);
  });

  it("re-cleans broken candles and never draws a stale chart without its time", () => {
    const broken = parseSolanaCoinChart(
      answer({ candles: [candle(T0), { t: T0 + 900_000, o: -1, h: 1, l: 1, c: 1, v: null }, { t: T0, o: 2, h: 2, l: 2, c: 2, v: null }] }),
      BONK,
      "15m",
    )!;
    assert.equal(broken.candles.length, 1);
    assert.deepEqual(parseSolanaCoinChart(answer({ stale: true, asOf: null }), BONK, "15m")?.candles, []);
    const stale = parseSolanaCoinChart(answer({ stale: true, asOf: T0 - 3_600_000 }), BONK, "15m")!;
    assert.equal(stale.stale, true);
    assert.equal(stale.asOf, T0 - 3_600_000);
    assert.equal(parseSolanaCoinChart(answer({ liquidityUsd: -5, volume24hUsd: "lots", retryMs: "soon" }), BONK, "15m")?.liquidityUsd, null);
    assert.equal(parseSolanaCoinChart(answer({ retryMs: "soon" }), BONK, "15m")?.retryMs, 5_000);
  });

  it("reads the Jupiter price only for the exact mint, dash-ready otherwise", () => {
    assert.deepEqual(parseJupiterCoinPrice({ mint: BONK, priceUsd: 0.0000018, change24hPct: -3.2, at: T0 }, BONK), {
      priceUsd: 0.0000018,
      change24hPct: -3.2,
    });
    assert.deepEqual(parseJupiterCoinPrice({ mint: COPYCAT, priceUsd: 9, change24hPct: 9 }, BONK), { priceUsd: null, change24hPct: null });
    assert.deepEqual(parseJupiterCoinPrice({ mint: BONK, priceUsd: 0, change24hPct: Infinity }, BONK), { priceUsd: null, change24hPct: null });
  });
});

describe("Solana coin sheet chart math", () => {
  it("breaks the line over more than four intervals and leaves a lone close alone", () => {
    const m15 = 15 * 60_000;
    const candles = [candle(T0), candle(T0 + m15), candle(T0 + 5 * m15), candle(T0 + 20 * m15), candle(T0 + 40 * m15), candle(T0 + 41 * m15)];
    // Exactly four intervals still joins; the candle at index 3 is a lone dot.
    assert.deepEqual(coinSheetLineSegments(candles, "15m"), [[0, 1, 2], [3], [4, 5]]);
    assert.deepEqual(coinSheetLineSegments(candles, "1D"), [[0, 1, 2, 3, 4, 5]]);
    assert.deepEqual(coinSheetLineSegments([], "15m"), []);
  });

  it("floors exact USDC at 2% and everything else at 0.5%, look-alikes included", () => {
    const quiet = [
      { t: T0, o: 1, h: 1.0001, l: 0.9999, c: 1, v: null },
      { t: T0 + 900_000, o: 1, h: 1.0001, l: 0.9999, c: 1, v: null },
    ];
    const usdc = solanaChartGeometry(quiet, USDC, 268, 196, 8)!;
    assert.ok(usdc.max - usdc.min >= 0.02 && usdc.max - usdc.min < 0.021, String(usdc.max - usdc.min));
    for (const mint of [BONK, COPYCAT, SOL]) {
      const g = solanaChartGeometry(quiet, mint, 268, 196, 8)!;
      assert.ok(g.max - g.min >= 0.005 && g.max - g.min < 0.006, `${mint} ${g.max - g.min}`);
    }
    // A real range wider than the floor passes through unshrunk.
    const wild = solanaChartGeometry([candle(T0, 1), candle(T0 + 900_000, 2)], USDC, 268, 196, 8)!;
    assert.ok(wild.max - wild.min > 1);
    assert.equal(solanaChartGeometry([], BONK, 268, 196, 8), null);
  });

  it("spells tiny prices in plain decimals, axis ticks distinct, never scientific", () => {
    assert.equal(coinSheetPriceText(0.0000017892711473), "$0.00000179");
    assert.equal(coinSheetPriceText(0.0000000022), "$0.00000000220");
    assert.equal(coinSheetPriceText(null), "—");
    assert.equal(coinSheetPriceText(53.6784), "$53.6784");
    const g = solanaChartGeometry(
      [
        { t: T0, o: 0.0000017, h: 0.00000185, l: 0.00000168, c: 0.0000018, v: null },
        { t: T0 + 900_000, o: 0.0000018, h: 0.00000182, l: 0.00000175, c: 0.00000179, v: null },
      ],
      BONK,
      268,
      196,
      8,
    )!;
    const texts = coinSheetAxisPriceTexts(g.axis);
    assert.equal(new Set(texts).size, texts.length, texts.join(" "));
    for (const text of [...texts, coinSheetPriceText(0.00000179)]) assert.doesNotMatch(text, /e/i);
    const flat = coinSheetAxisPriceTexts([1, 1, 1]);
    assert.deepEqual(flat, [flat[0], flat[0], flat[0]]);
  });

  it("says the real sparse count and stays quiet on a full window", () => {
    const sparse = Array.from({ length: 40 }, (_, i) => candle(T0 + i * 30 * 60_000));
    assert.match(coinSheetSparseNote(sparse, "15m")!, /Only 40 real 15m candles/);
    assert.match(coinSheetSparseNote([candle(T0)], "1D")!, /Only 1 real 1D candle in/);
    assert.equal(coinSheetSparseNote(Array.from({ length: 96 }, (_, i) => candle(T0 + i * 900_000)), "15m"), null);
    assert.equal(coinSheetSparseNote([], "15m"), null);
  });

  it("warns on an unverified copycat above the chart, and only then", () => {
    assert.match(coinSheetUnverifiedNote(true)!, /name and picture can be copied\. Check the mint/);
    assert.equal(coinSheetUnverifiedNote(false), null);
  });
});

describe("Solana coin sheet balances and Sell", () => {
  const wallet = "11111111111111111111111111111111";
  const holdings = (over: Partial<CoinSheetHoldings> = {}): CoinSheetHoldings => ({
    address: wallet,
    solLamports: 1_500_000_000,
    tokens: [
      { mint: BONK, uiAmount: 10 },
      { mint: BONK, uiAmount: 2.5 },
      { mint: COPYCAT, uiAmount: 99 },
    ],
    tokensComplete: true,
    loading: false,
    error: null,
    ...over,
  });
  const read = (over: Partial<Parameters<typeof provenCoinSheetBalances>[0]> = {}) =>
    provenCoinSheetBalances({ mint: BONK, mainnet: true, unlocked: true, address: wallet, holdings: holdings(), ...over });

  it("shows proven coin and SOL, a complete absent token as a true 0", () => {
    assert.deepEqual(read(), { coin: 12.5, sol: 1.5 });
    assert.deepEqual(read({ mint: USDC }), { coin: 0, sol: 1.5 });
    assert.deepEqual(read({ mint: SOL }), { coin: 1.5, sol: 1.5 });
    assert.deepEqual(read({ holdings: holdings({ solLamports: 0 }) }), { coin: 12.5, sol: 0 });
  });

  it("dashes locked, loading, error, another wallet, sandbox and incomplete tokens", () => {
    for (const over of [
      { unlocked: false },
      { mainnet: false },
      { address: null },
      { holdings: holdings({ loading: true }) },
      { holdings: holdings({ error: "rpc" }) },
      { holdings: holdings({ address: COPYCAT }) },
    ])
      assert.deepEqual(read(over), { coin: null, sol: null }, JSON.stringify(over));
    // Incomplete token reply dashes every token, held or not; SOL still shows.
    assert.deepEqual(read({ holdings: holdings({ tokensComplete: false }) }), { coin: null, sol: 1.5 });
    assert.deepEqual(read({ mint: USDC, holdings: holdings({ tokensComplete: false }) }), { coin: null, sol: 1.5 });
    assert.deepEqual(read({ holdings: holdings({ solLamports: null }) }), { coin: 12.5, sol: null });
    assert.deepEqual(read({ holdings: holdings({ tokens: [{ mint: BONK, uiAmount: NaN }] }) }), { coin: null, sol: 1.5 });
  });

  it("sells the exact coin into SOL, SOL into USDC, USDC into SOL", () => {
    assert.deepEqual(coinSheetSellPair(BONK), { payMint: BONK, receiveMint: SOL, receiveSymbol: "SOL" });
    assert.deepEqual(coinSheetSellPair(SOL), { payMint: SOL, receiveMint: USDC, receiveSymbol: "USDC" });
    assert.deepEqual(coinSheetSellPair(USDC), { payMint: USDC, receiveMint: SOL, receiveSymbol: "SOL" });
    // A look-alike is just another coin: it sells into real SOL, never as SOL.
    assert.deepEqual(coinSheetSellPair(COPYCAT), { payMint: COPYCAT, receiveMint: SOL, receiveSymbol: "SOL" });
  });
});

describe("Solana coin sheet honesty batch", () => {
  it("refused candles keep no pool, stats or source identity; future time is bounded", () => {
    for (const over of [{ side: null }, { candles: [] }, { stale: true, asOf: null }, { candles: [{ t: T0, o: -1, h: 1, l: 1, c: 1, v: null }] }]) {
      const parsed = parseSolanaCoinChart(answer(over), BONK, "15m", T0)!;
      assert.deepEqual([parsed.pool, parsed.side, parsed.liquidityUsd, parsed.volume24hUsd], [null, null, null, null], JSON.stringify(over));
    }
    assert.equal(parseSolanaCoinChart(answer({ generatedAt: T0 + 5 * 60_000 }), BONK, "15m", T0)?.generatedAt, T0 + 5 * 60_000, "clock skew allowed");
    assert.equal(parseSolanaCoinChart(answer({ generatedAt: T0 + 5 * 60_000 + 1 }), BONK, "15m", T0)?.generatedAt, null, "further future refused");
  });

  it("sub-1e-12 ticks stay distinct in zero-count form and the pill fits it", () => {
    const values = [5.4e-13, 5.2e-13, 5.0e-13, 4.8e-13, 4.6e-13];
    const texts = coinSheetAxisPriceTexts(values);
    assert.equal(new Set(texts).size, values.length, texts.join(" "));
    for (const text of texts) { assert.doesNotMatch(text, /e/i); assert.ok(text.length <= 12, text); }
    assert.equal(coinSheetChartPriceText(5e-13), "$0.0₁₂5000");
    assert.ok(coinSheetChartPriceText(1.234e-15).length <= 12);
  });

  it("ancient candles keep their data and carry exact date, age and sparse count", () => {
    const ancient = [candle(Date.UTC(2020, 0, 1)), candle(Date.UTC(2020, 0, 2))];
    assert.match(coinSheetCandleAgeNote(ancient, T0)!, /^Last real candle 2020-01-02 UTC, \d{4} days ago\.$/);
    assert.match(coinSheetSparseNote(ancient, "15m")!, /Only 2 real 15m candles/);
    assert.equal(coinSheetCandleAgeNote([candle(T0 - 90_000)], T0), "Last real candle 2026-12-16 UTC, 1 minute ago.");
    assert.equal(coinSheetCandleAgeNote([], T0), null);
    assert.equal(coinSheetChangeText(-0.001), "0.00% 24h");
    assert.equal(coinSheetChangeText(0.68), "↗ +0.68% 24h");
  });
});
