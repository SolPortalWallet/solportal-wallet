// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCoinbaseCandles, pickSparks, sparkMatchesPrice } from "./sparks.ts";
import { TOP_COINS } from "./market-tickers.ts";

const SOL = "So11111111111111111111111111111111111111112";
const BTC = "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh";
const ETH = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

describe("parseCoinbaseCandles", () => {
  it("keeps closes, oldest first, and drops junk rows", () => {
    const rows = [
      [3, 1, 1, 1, 72, 1],
      [2, 1, 1, 1, 71, 1],
      ["bad"],
      [1, 1, 1, 1, 0, 1],
      [0, 1, 1, 1, 70, 1],
    ];
    assert.deepEqual(parseCoinbaseCandles(rows), [70, 71, 72]);
    assert.deepEqual(parseCoinbaseCandles(rows, 2), [71, 72]);
    assert.deepEqual(parseCoinbaseCandles({ message: "NotFound" }), []);
  });
});

describe("sparkMatchesPrice", () => {
  it("accepts a series that ends near the live price", () => {
    assert.equal(sparkMatchesPrice([70, 71.2], 71.1), true);
    assert.equal(sparkMatchesPrice([59000, 59850], 59954), true);
  });
  it("rejects a series for a different asset with the same ticker", () => {
    // Coinbase JUP-USD (~$0.0022) is not Jupiter on Solana (~$0.246).
    assert.equal(sparkMatchesPrice([0.0024, 0.0022], 0.2459), false);
  });
  it("rejects when there is no live price or too few points", () => {
    assert.equal(sparkMatchesPrice([1, 2], null), false);
    assert.equal(sparkMatchesPrice([1, 2], undefined), false);
    assert.equal(sparkMatchesPrice([1, 2], 0), false);
    assert.equal(sparkMatchesPrice([2], 2), false);
    assert.equal(sparkMatchesPrice(undefined, 2), false);
  });
});

describe("pickSparks", () => {
  const coins = [{ mint: SOL }, { mint: BTC }, { mint: ETH }, { mint: JUP }];
  const live = { [SOL]: 71, [BTC]: 59950, [ETH]: 1651, [JUP]: 0.246 };

  it("gives each coin its own series, keyed by its own mint", () => {
    const sol = [70, 70.5, 71];
    const btc = [59000, 59500, 59900];
    const eth = [1640, 1645, 1650];
    const out = pickSparks(coins, [sol, btc, eth, [0.0024, 0.0022]], live);
    assert.deepEqual(out[SOL], sol);
    assert.deepEqual(out[BTC], btc);
    assert.deepEqual(out[ETH], eth);
    assert.notDeepEqual(out[BTC], out[SOL]);
    assert.notDeepEqual(out[ETH], out[SOL]);
  });

  it("leaves a coin out rather than borrowing another coin's series", () => {
    const sol = [70, 71];
    const out = pickSparks(coins, [sol, [], undefined, [0.0024, 0.0022]], live);
    assert.deepEqual(Object.keys(out), [SOL]);
    assert.equal(out[BTC], undefined);
    assert.equal(out[ETH], undefined);
    assert.equal(out[JUP], undefined, "mismatched-asset series is dropped");
  });

  it("falls back only to the same mint's previous series", () => {
    const prev = { [BTC]: [59000, 59900] };
    const out = pickSparks(coins, [[70, 71], [], [], []], live, prev);
    assert.deepEqual(out[BTC], [59000, 59900]);
    assert.equal(out[ETH], undefined);
  });

  it("drops everything when live prices are unavailable", () => {
    assert.deepEqual(pickSparks(coins, [[70, 71], [59000, 59900], [1640, 1650], [0.24, 0.246]], {}), {});
  });

  it("top coins have distinct mints, so keys cannot collide", () => {
    assert.equal(new Set(TOP_COINS.map((coin) => coin.mint)).size, TOP_COINS.length);
  });
});
