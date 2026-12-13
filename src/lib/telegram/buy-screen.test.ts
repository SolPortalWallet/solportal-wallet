// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { chartGeometry, chartTimeLabels, cleanCoinCandles, COIN_TIMEFRAMES, isCoinTimeframe, parseCoinCandles } from "./coin-chart.ts";
import { keypadAmount, keypadKeyFor, keypadPress, type KeypadKey } from "./keypad.ts";
import { tradeQuickAmounts } from "./market.ts";
import { clearTonSparkCache, loadPinnedCoinCandles } from "./ton-sparklines.server.ts";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { parsePinnedAmount } from "@/lib/vela/ton-jetton-registry";
import { parseTonAmount } from "@/lib/vela/ton-send";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const tap = (keys: string, decimals = 9, whole = 12) =>
  [...keys].reduce((v, k) => keypadPress(v, (k === "b" ? "back" : k) as KeypadKey, decimals, whole), "");
const ohlcv = (rows: unknown[]) => ({ data: { attributes: { ohlcv_list: rows } } });

describe("coin chart candles", () => {
  it("real rows oldest first; impossible, zero, NaN, duplicate and junk rows dropped, never repaired", () => {
    const c = parseCoinCandles(ohlcv([
      [3000, 2, 3, 1.5, 2.5, 10], [1000, 1, 1.2, 0.9, 1.1, 5],
      [2000, 1, 0.5, 0.9, 1, 5], // high below open
      [4000, 0, 1, 0, 1, 5], [5000, "NaN", 1, 1, 1, 5], [1000, 9, 9, 9, 9, 9], "junk", [6000, 1, 1, 1],
    ]));
    assert.deepEqual(c.map((x) => x.t), [1_000_000, 3_000_000]);
    assert.equal(c[1]?.c, 2.5);
    assert.deepEqual(parseCoinCandles(null), []);
    assert.equal(cleanCoinCandles(c).length, 2);
    assert.deepEqual(cleanCoinCandles([{ t: 1000, o: -1, h: 1, l: 1, c: 1 }]), []);
  });
  it("sparse stays sparse, geometry is exact, flat series does not divide by zero", () => {
    const c = parseCoinCandles(ohlcv([[1000, 1, 2, 1, 2, 1], [999000, 2, 2, 1, 1, 1]]));
    assert.equal(c.length, 2, "no interpolated candles across the gap");
    const g = chartGeometry(c, 200, 100, 0)!;
    assert.ok(g.y(2) < g.y(1)); assert.equal(g.x(0), 50); assert.equal(g.axis.length, 5);
    assert.ok(g.bodyWidth >= 1.5 && g.bodyWidth <= 10);
    const flat = chartGeometry(parseCoinCandles(ohlcv([[1000, 1, 1, 1, 1, 0]])), 100, 100, 0)!;
    assert.ok(Number.isFinite(flat.y(1)) && flat.y(1) > 40 && flat.y(1) < 60);
    assert.equal(chartGeometry([], 100, 100), null);
    assert.deepEqual(chartTimeLabels(c, "1D").map((x) => x.index), [0, 1]);
  });
  it("only proven budget-safe timeframes; server is pinned id only, cached, 429 hard stop", async () => {
    assert.deepEqual([...COIN_TIMEFRAMES], ["15m", "1H", "4H", "1D"]);
    for (const bad of ["1s", "1m", "5m", "1W", "", 15, null, "15m&pool=x"]) assert.equal(isCoinTimeframe(bad), false, String(bad));
    clearTonSparkCache();
    const urls: string[] = []; let status = 200;
    const deps = { get: async (u: string) => { urls.push(u); return { status, body: ohlcv([[1000, 1, 2, 1, 2, 1]]), retryAfter: "60" }; } };
    assert.equal(await loadPinnedCoinCandles(TRADABLE_JETTONS[3]?.pool, "15m", deps), null, "a pool address is not a coin id");
    assert.equal(await loadPinnedCoinCandles("fish", "1m", deps), null);
    assert.equal(urls.length, 0, "junk never reaches upstream");
    assert.equal((await loadPinnedCoinCandles("fish", "15m", deps))?.candles.length, 1);
    assert.ok(urls[0]?.includes(encodeURIComponent(TRADABLE_JETTONS[3]!.pool)));
    assert.match(urls[0]!, /ohlcv\/minute\?aggregate=15/);
    await loadPinnedCoinCandles("fish", "15m", deps);
    assert.equal(urls.length, 1, "cached");
    status = 429;
    const blocked = await loadPinnedCoinCandles("utya", "1H", deps);
    assert.ok((blocked?.retryMs ?? 0) > 0);
    await loadPinnedCoinCandles("yoda", "1D", deps);
    assert.equal(urls.length, 2, "429 stops further chart calls");
    clearTonSparkCache();
  });
});

describe("custom keypad", () => {
  it("leading zeros, one decimal, backspace, exact string into the BigInt parsers", () => {
    assert.equal(tap("0005"), "5"); assert.equal(tap("0.50"), "0.50");
    assert.equal(tap("1.2.3"), "1.23"); assert.equal(tap(".5"), "0.5");
    assert.equal(tap("12b3"), "13"); assert.equal(tap("b"), ""); assert.equal(tap("1.b"), "1");
    assert.equal(keypadAmount("1."), "1");
    assert.equal(parseTonAmount(keypadAmount(tap("0.000000001", 9, 9))), 1n);
    assert.equal(keypadKeyFor("Backspace"), "back"); assert.equal(keypadKeyFor("e"), null); assert.equal(keypadKeyFor("-"), null);
  });
  it("excess decimals per asset and whole digits are refused at the key", () => {
    assert.equal(tap("1.1234567", 6), "1.123456", "USDT 6");
    assert.equal(tap("1.1234567891", 9), "1.123456789", "GRAM/jettons 9");
    assert.equal(tap("1234567890", 9, 9), "123456789");
    assert.equal(parsePinnedAmount(tap("8000000000", 9), 9), 8_000_000_000_000_000_000n, "FISH cap exact, no float");
    assert.equal(keypadPress("1e3", "5", 9), "5", "junk state resets");
  });
  it("percents round DOWN, Max keeps gas+reserve and stops at caps, unknown/zero never guesses", () => {
    const dogs = TRADABLE_JETTONS[2]!;
    // 10.300000003 - 0.30 = 10.000000003 tradeable; 25% floors, never rounds up.
    const buy = tradeQuickAmounts({ entry: dogs, direction: "TON_TO_JETTON", gramBalance: "10.300000003" });
    assert.equal(buy[0]?.value, "2.5");
    assert.ok(parseTonAmount(buy[0]!.value)! * 4n <= 10_000_000_003n);
    assert.equal(tradeQuickAmounts({ entry: dogs, direction: "TON_TO_JETTON", gramBalance: "1000" }).at(-1)?.value, "25");
    assert.deepEqual(tradeQuickAmounts({ entry: dogs, direction: "TON_TO_JETTON", gramBalance: "0" }), []);
    assert.deepEqual(tradeQuickAmounts({ entry: dogs, direction: "JETTON_TO_TON", holdingUnits: undefined }), []);
    assert.deepEqual(tradeQuickAmounts({ entry: dogs, direction: "JETTON_TO_TON", holdingUnits: "0" }), []);
    const sell = tradeQuickAmounts({ entry: dogs, direction: "JETTON_TO_TON", holdingUnits: "7" });
    assert.ok(sell.every((q) => parsePinnedAmount(q.value, 9)! <= 7n));
  });
});

describe("buy screen wiring", () => {
  it("sticky Sell/gold Buy open the existing panel in that direction, no auto quote, no Limit/PnL", () => {
    const market = src("../../components/vela/telegram-market.tsx");
    assert.match(market, /data-testid="ton-coin-sell" onClick=\{\(\) => setDirection\("JETTON_TO_TON"\)\}/);
    assert.match(market, /data-testid="ton-coin-buy" onClick=\{\(\) => setDirection\("TON_TO_JETTON"\)\}/);
    assert.match(market, /<PinnedCoinTrade tradeId=\{tradeId\} direction=\{direction\}/);
    assert.match(market, /sticky bottom-0/); assert.match(market, /safe-area-inset-bottom/);
    assert.doesNotMatch(market, /Unrealized|Stake SOL|data-testid="ton-coin-(star|share)"/);
    const panel = src("../../components/vela/ton-trade-panel.tsx");
    assert.doesNotMatch(panel, /useEffect|Limit tab.*onClick|inputMode/);
    assert.match(panel, /<AmountKeypad/); assert.match(panel, /initialDirection \?\? "TON_TO_JETTON"/);
    assert.match(panel, /onClick=\{\(\) => void prepare\(\)\}/, "quote is the explicit tap only");
    assert.match(panel, /prepareDedustTrade/); assert.match(panel, /executeDedustTrade/);
    // Home mounts the same panel with no direction (defaults to buy) and Send is untouched.
    assert.match(src("../../components/vela/ton-home.tsx"), /<TonTradePanel key=\{trading\}/);
    assert.doesNotMatch(src("../../components/vela/amount-keypad.tsx"), /fetch|prepare|sign/i);
  });
});
