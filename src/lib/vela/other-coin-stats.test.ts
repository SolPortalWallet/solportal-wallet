// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_OTHER_COIN_STATS, otherCoinStatsNetwork, parseOtherCoinStats } from "./other-coin-stats.ts";

test("other coin stats: exact target only, copycat symbol never counts", () => {
  const body = { coins: [
    { xchainTarget: "bsc.fake", symbol: "BNB", marketCapUsd: 1, volume24hUsd: 2 },
    { xchainTarget: "bsc.bnb", symbol: "BNB", marketCapUsd: 69000000000, volume24hUsd: 123000000, liquidityUsd: null, txns24h: 456 },
  ]};
  const s = parseOtherCoinStats(body, "bsc.bnb");
  assert.equal(s.marketCapUsd, 69000000000);
  assert.equal(s.volume24hUsd, 123000000);
  assert.equal(s.liquidityUsd, null, "unknown liquidity dashes");
  assert.equal(s.holderCount, null, "holders not in feed dashes");
  assert.deepEqual(parseOtherCoinStats(body, "eth.usdc"), NO_OTHER_COIN_STATS);
  assert.deepEqual(parseOtherCoinStats(null, "bsc.bnb"), NO_OTHER_COIN_STATS);
  assert.deepEqual(parseOtherCoinStats({ coins: [{ xchainTarget: "eth.eth", marketCapUsd: 0, volume24hUsd: -1 }] }, "eth.eth"), NO_OTHER_COIN_STATS);
});

test("other coin stats network from target prefix", () => {
  assert.equal(otherCoinStatsNetwork("eth.usdt"), "eth");
  assert.equal(otherCoinStatsNetwork("ton.gram"), "ton");
  assert.equal(otherCoinStatsNetwork("sol.sol"), null);
  assert.equal(otherCoinStatsNetwork(null), null);
});

test("GRAM stats: ton.gram reads native ton.ton feed row, copycat native=false never counts", () => {
  const row = { xchainTarget: "ton.ton", network: "ton", native: true, symbol: "GRAM", marketCapUsd: 3700000000, volume24hUsd: 123, liquidityUsd: 456, txns24h: 78, poolName: "USDT / GRAM", poolAddress: "EQpool" };
  assert.equal(parseOtherCoinStats({ coins: [row] }, "ton.gram").marketCapUsd, 3700000000);
  assert.equal(parseOtherCoinStats({ coins: [{ ...row, xchainTarget: "ton.gram" }] }, "ton.ton").txns24h, 78);
  assert.deepEqual(parseOtherCoinStats({ coins: [{ ...row, native: false }] }, "ton.gram"), NO_OTHER_COIN_STATS);
});
