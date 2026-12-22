// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { otherChainRowVisible } from "./other-chain-visibility.ts";
import { practiceOtherChainRows, PRACTICE_OTHER_CHAINS } from "./xchain-practice.ts";
import { STARTER_HOLDINGS } from "./tokens.ts";

test("visibility rule is the same sentence on mainnet and Practice", () => {
  assert.equal(otherChainRowVisible(1, false), true);
  assert.equal(otherChainRowVisible(0, true), false);
  assert.equal(otherChainRowVisible(null, false), false);
  assert.equal(otherChainRowVisible(null, true), true);
});

test("Practice cross-chain rows: only a credited >0 holding shows; zero/missing/invalid invent nothing", () => {
  assert.deepEqual(practiceOtherChainRows({}), [], "fresh Practice wallet: no cross-chain rows");
  assert.deepEqual(practiceOtherChainRows({ ...STARTER_HOLDINGS }), [], "the Practice seed credits no cross-chain coin");
  assert.deepEqual(
    practiceOtherChainRows({ "eth.eth": 0, "bsc.bnb": 0, "base.eth": 0, "btc.btc": 0, "ton.gram": 0 }),
    [],
    "known zeros hide",
  );
  assert.deepEqual(practiceOtherChainRows({ ETH: 2, BTC: 1, GRAM: 50 }), [], "Solana symbol keys never masquerade as cross-chain holds");
  assert.deepEqual(practiceOtherChainRows({ "eth.eth": Number.NaN, "btc.btc": -1, "ton.gram": Number.POSITIVE_INFINITY }), []);
  const rows = practiceOtherChainRows({ "base.eth": 0.25, "eth.eth": 0.000000000000000001, "ton.gram": 40 });
  assert.deepEqual(
    rows.map((r) => [r.target, r.symbol, r.amount]),
    [
      ["eth.eth", "ETH", 0.000000000000000001],
      ["base.eth", "ETH", 0.25],
      ["ton.gram", "GRAM", 40],
    ],
    "bought/credited coins show (dust too), in Home order, Base ETH distinct from Ethereum ETH",
  );
  assert.deepEqual(
    PRACTICE_OTHER_CHAINS.map((c) => c.target),
    ["eth.eth", "bsc.bnb", "base.eth", "btc.btc", "ton.gram"],
  );
  assert.deepEqual(
    practiceOtherChainRows({ "eth.eth": { amount: 0.5 }, "btc.btc": { amount: 0 } }).map((r) => [r.target, r.amount]),
    [["eth.eth", 0.5]],
    "credited-holding objects (parallel Practice-credit shape) filter through the same rule",
  );
});

test("Practice seed: PYUSD/JUP/JitoSOL start at 0 so held-only Home hides them until bought/staked", () => {
  assert.equal(STARTER_HOLDINGS.PYUSD, 0);
  assert.equal(STARTER_HOLDINGS.JUP, 0);
  assert.equal(STARTER_HOLDINGS.JitoSOL, 0);
  assert.ok((STARTER_HOLDINGS.SOL ?? 0) > 0, "the rest of the Practice seed is untouched");
  assert.ok((STARTER_HOLDINGS.USDC ?? 0) > 0);
});
