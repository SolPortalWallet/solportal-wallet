// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { otherChainRowVisible } from "./other-chain-visibility.ts";
import { practiceChainHomeRows, PRACTICE_CHAIN_ROWS, type PracticeChainHoldings } from "./xchain-practice.ts";
import { STARTER_HOLDINGS } from "./tokens.ts";

test("extra credited-coin visibility rule: only a credited >0 holding shows", () => {
  assert.equal(otherChainRowVisible(1, false), true);
  assert.equal(otherChainRowVisible(0, true), false);
  assert.equal(otherChainRowVisible(null, false), false);
  assert.equal(otherChainRowVisible(null, true), true);
});

const held = (targetId: string, chain: PracticeChainHoldings[string]["chain"], symbol: string, amount: number) => ({
  targetId,
  chain,
  symbol,
  name: symbol,
  amount,
  usd: amount * 100,
});

test("Practice cross-chain rows: big four always list; zero/missing/invalid read as zero fixtures", () => {
  assert.deepEqual(
    practiceChainHomeRows({}).map((r) => [r.targetId, r.amount]),
    [["eth.eth", 0], ["bsc.bnb", 0], ["btc.btc", 0], ["ton.gram", 0], ["eth.usdt", 0], ["bsc.usdc", 0], ["bsc.usdt", 0]],
    "fresh/reset Practice wallet: big four at zero (Joe 2026-12-22)",
  );
  assert.ok(
    practiceChainHomeRows({
      "eth.eth": held("eth.eth", "eth", "ETH", Number.NaN),
      "btc.btc": held("btc.btc", "btc", "BTC", -1),
      "ton.gram": held("ton.gram", "ton", "GRAM", Number.POSITIVE_INFINITY),
    }).every((r) => r.amount === 0 && r.usd === 0),
    "invalid amounts invent no units",
  );
  const rows = practiceChainHomeRows({
    "base.eth": held("base.eth", "base" as never, "ETH", 0.25),
    "eth.eth": held("eth.eth", "eth", "ETH", 0.000000000000000001),
    "ton.gram": held("ton.gram", "ton", "GRAM", 40),
  });
  assert.deepEqual(
    rows.map((r) => [r.targetId, r.symbol, r.amount]),
    [
      ["eth.eth", "ETH", 0.000000000000000001],
      ["bsc.bnb", "BNB", 0],
      ["btc.btc", "BTC", 0],
      ["ton.gram", "GRAM", 40],
      ["eth.usdt", "USDT", 0],
      ["bsc.usdc", "USDC", 0],
      ["bsc.usdt", "USDT", 0],
    ],
    "credited coins fill their fixture row (dust too), in Home order; an old Base holding no longer lists",
  );
  assert.deepEqual(
    PRACTICE_CHAIN_ROWS.map((c) => c.targetId),
    ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram"],
  );
});

test("Practice seed: PYUSD/JUP/JitoSOL start at 0 so held-only Home hides them until bought/staked", () => {
  assert.equal(STARTER_HOLDINGS.PYUSD, 0);
  assert.equal(STARTER_HOLDINGS.JUP, 0);
  assert.equal(STARTER_HOLDINGS.JitoSOL, 0);
  assert.ok((STARTER_HOLDINGS.SOL ?? 0) > 0, "the rest of the Practice seed is untouched");
  assert.ok((STARTER_HOLDINGS.USDC ?? 0) > 0);
});
