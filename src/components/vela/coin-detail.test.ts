// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const detail = read("./coin-detail.tsx");
const home = read("./home.tsx");
const mainnetHome = read("./mainnet-home.tsx");
const marketView = read("./market-view.tsx");
const marketBoard = read("./market-board.tsx");

describe("Option 2 coin detail page (source guards)", () => {
  it("no top coin selector chips anywhere on the page", () => {
    assert.doesNotMatch(detail, /data-testid="[^"]*chip|CHIPS|selectorChips/);
    assert.match(detail, /No top selector chips/);
  });
  it("Solomon arch header uses the real ecosystem art", () => {
    assert.match(detail, /\/ecosystem-solomon\.svg/);
    assert.match(detail, /rounded-t-\[72px\]/);
  });
  it("stake row is Jito-labelled, SOL-only, no invented APY", () => {
    assert.match(detail, /Stake SOL with Jito/);
    assert.match(detail, /JitoSOL liquid staking/);
    assert.doesNotMatch(detail, /APY|apy/);
  });
  it("sticky order is envelope, Sell, Swap (gold-ringed middle), Buy", () => {
    const order = ["coin-detail-envelope", "coin-detail-sell", "coin-detail-swap", "coin-detail-buy"].map((id) =>
      detail.indexOf(id),
    );
    assert.ok(order.every((i) => i >= 0));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.match(detail, /border-2 border-\[#e0b86a\][^"]*shadow/);
  });
  it("PnL is unavailable, never a sample number from the still", () => {
    assert.match(detail, /Not tracked yet/);
    for (const sample of ["59.72", "35.63", "9.46M", "11.8K"]) assert.ok(!detail.includes(sample), sample);
  });
  it("Practice is labelled and small print bars mainnet doors", () => {
    assert.match(detail, /coin-detail-practice/);
    assert.match(home, /practice\n\s+coin=\{detail\.coin\}/);
  });
  it("all four twins open the detail page", () => {
    assert.match(mainnetHome, /<CoinDetail/); // Home live
    assert.match(home, /<CoinDetail/); // Home Practice
    assert.match(marketView, /eyebrow="ECOSYSTEM"/); // ECOSYSTEM live + Practice (practice prop)
    assert.match(marketView, /practice=\{practice\}/);
    assert.match(marketBoard, /onOpenOtherCoin/);
  });
  it("middle Swap for other chains routes the existing cross-chain panel", () => {
    assert.match(mainnetHome, /openXchain\(destinationForTarget/);
    assert.match(marketView, /openPracticeXchain\(dest\)/);
    assert.match(home, /detail\.xchain\.id !== coin\.targetId/);
  });
  it("async answers are identity-bound (race protection)", () => {
    assert.match(detail, /parseSolanaCoinChart\(body, mint, tf\)/);
    assert.match(detail, /parseJupiterCoinPrice\(body, mint\)/);
    assert.match(detail, /tokenCheck\.result\.address !== coin\.mint/);
    assert.match(detail, /chart\.key === key/);
  });
});
