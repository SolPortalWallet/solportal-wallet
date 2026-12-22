// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { otherChainRowVisible } from "./other-chain-visibility.ts";
import { practiceChainHomeRows, PRACTICE_CHAIN_ROWS, type PracticeChainHoldings } from "./xchain-practice.ts";
import { STARTER_HOLDINGS } from "./tokens.ts";

test("visibility rule is the same sentence on mainnet and Practice", () => {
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

test("Practice cross-chain rows: only a credited >0 holding shows; zero/missing/invalid invent nothing", () => {
  assert.deepEqual(practiceChainHomeRows({}), [], "fresh Practice wallet: no cross-chain rows");
  assert.deepEqual(
    practiceChainHomeRows({
      "eth.eth": held("eth.eth", "eth", "ETH", 0),
      "bsc.bnb": held("bsc.bnb", "bsc", "BNB", 0),
      "base.eth": held("base.eth", "base", "ETH", 0),
      "btc.btc": held("btc.btc", "btc", "BTC", 0),
      "ton.gram": held("ton.gram", "ton", "GRAM", 0),
    }),
    [],
    "known zeros hide",
  );
  assert.deepEqual(
    practiceChainHomeRows({
      "eth.eth": held("eth.eth", "eth", "ETH", Number.NaN),
      "btc.btc": held("btc.btc", "btc", "BTC", -1),
      "ton.gram": held("ton.gram", "ton", "GRAM", Number.POSITIVE_INFINITY),
    }),
    [],
    "invalid amounts invent no row",
  );
  const rows = practiceChainHomeRows({
    "base.eth": held("base.eth", "base", "ETH", 0.25),
    "eth.eth": held("eth.eth", "eth", "ETH", 0.000000000000000001),
    "ton.gram": held("ton.gram", "ton", "GRAM", 40),
  });
  assert.deepEqual(
    rows.map((r) => [r.targetId, r.symbol, r.amount]),
    [
      ["eth.eth", "ETH", 0.000000000000000001],
      ["base.eth", "ETH", 0.25],
      ["ton.gram", "GRAM", 40],
    ],
    "bought/credited coins show (dust too), in Home order, Base ETH distinct from Ethereum ETH",
  );
  assert.deepEqual(
    PRACTICE_CHAIN_ROWS.map((c) => c.targetId),
    ["eth.eth", "bsc.bnb", "base.eth", "btc.btc", "ton.gram"],
  );
});

test("Practice seed: PYUSD/JUP/JitoSOL start at 0 so held-only Home hides them until bought/staked", () => {
  assert.equal(STARTER_HOLDINGS.PYUSD, 0);
  assert.equal(STARTER_HOLDINGS.JUP, 0);
  assert.equal(STARTER_HOLDINGS.JitoSOL, 0);
  assert.ok((STARTER_HOLDINGS.SOL ?? 0) > 0, "the rest of the Practice seed is untouched");
  assert.ok((STARTER_HOLDINGS.USDC ?? 0) > 0);
});
