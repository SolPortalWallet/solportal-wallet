// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TRADABLE_JETTONS, jettonSendCapUnits } from "./mainnet-core.ts";
import {
  buildJettonSendLedger, checkJettonSendCap, jettonSendAsset, jettonSendAssetByMaster,
  jettonSendBalanceCheck, jettonSendConfirmation, jettonSendGatedReason, parseJettonSendAmount,
} from "./ton-jetton-send.ts";

const NOW = 1_800_000_000_000;
const DEST = "UQ" + "A".repeat(46);
const prices = (a: number, b: number, at = NOW) =>
  [{ solPerUnit: a, atMs: at }, { solPerUnit: b, atMs: at }] as const;

describe("pinned jetton send registry door", () => {
  it("every pinned jetton resolves by id and exact master with a cap", () => {
    for (const e of TRADABLE_JETTONS) {
      const asset = jettonSendAsset(e.id);
      assert.ok(asset, e.id);
      assert.equal(asset.master, e.master);
      assert.equal(asset.sendCapUnits, jettonSendCapUnits(e.id));
      assert.ok(asset.sendCapUnits > 0n);
      assert.equal(jettonSendAssetByMaster(e.master)?.id, e.id);
    }
  });
  it("copycat master, symbol, junk never resolve", () => {
    assert.equal(jettonSendAssetByMaster("EQ" + "B".repeat(46)), null);
    assert.equal(jettonSendAsset("USDT"), null);
    assert.equal(jettonSendAsset("NOT"), null);
    assert.equal(jettonSendAsset(null), null);
    assert.match(jettonSendGatedReason("FAKE"), /pinned registry coins only/);
  });
});

describe("dual cap", () => {
  const usdt = jettonSendAsset("usdt")!;
  it("unit cap exact passes, cap+1 refuses", () => {
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 50_000_000n, prices: prices(0.1, 0.1), nowMs: NOW }).ok, true);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 50_000_001n, prices: prices(0.1, 0.1), nowMs: NOW }).ok, false);
  });
  it("25 GRAM value cap exact passes, over refuses, higher price wins", () => {
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 25_000_000n, prices: prices(1, 1), nowMs: NOW }).ok, true);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 25_000_001n, prices: prices(1, 1), nowMs: NOW }).ok, false);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 25_000_000n, prices: prices(0.99, 1.01), nowMs: NOW }).ok, false);
  });
  it("stale, future, missing, divergent prices refuse", () => {
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 1n, prices: prices(1, 1, NOW - 121_000), nowMs: NOW }).ok, false);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 1n, prices: prices(1, 1, NOW + 60_000), nowMs: NOW }).ok, false);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 1n, prices: [null, null], nowMs: NOW }).ok, false);
    assert.equal(checkJettonSendCap({ asset: usdt, amountUnits: 1n, prices: prices(1, 1.2), nowMs: NOW }).ok, false);
  });
  it("huge-unit jetton value math does not understate (FISH)", () => {
    const fish = jettonSendAsset("fish")!;
    assert.equal(checkJettonSendCap({ asset: fish, amountUnits: fish.sendCapUnits, prices: prices(1, 1), nowMs: NOW }).ok, false);
  });
});

describe("balance, confirmation, ledger", () => {
  const not = jettonSendAsset("not")!;
  it("balance + gas checks", () => {
    assert.equal(jettonSendBalanceCheck(not, 10n, 10n, 200_000_000n).ok, true);
    assert.equal(jettonSendBalanceCheck(not, 11n, 10n, 200_000_000n).ok, false);
    assert.equal(jettonSendBalanceCheck(not, 10n, 10n, 100_000_000n).ok, false);
  });
  it("confirmation needs outer landing + balance drop", () => {
    const base = { outer: "confirmed" as const, beforeUnits: 100n, amountUnits: 10n, currentUnits: 90n, deadlineSeconds: 100, nowSeconds: 90 };
    assert.equal(jettonSendConfirmation(base), "confirmed");
    assert.equal(jettonSendConfirmation({ ...base, currentUnits: 100n, nowSeconds: 200 }), "unknown");
    assert.equal(jettonSendConfirmation({ ...base, outer: "unknown", nowSeconds: 200 }), "unknown");
    assert.equal(jettonSendConfirmation({ ...base, outer: "expired" }), "expired");
  });
  it("ledger shows full recipient, master, $0 fee; truncated recipient refuses", () => {
    const ok = buildJettonSendLedger({ asset: not, amountUnits: 1_000_000_000n, destination: DEST, balanceUnits: 5_000_000_000n, capSharePct: 4, valueGram: 1 });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.value.to, DEST);
      assert.equal(ok.value.assetIdentity, not.master);
      assert.equal(ok.value.solportalFee, "$0");
      assert.match(ok.value.betaCap, /25 GRAM of value/);
    }
    assert.equal(buildJettonSendLedger({ asset: not, amountUnits: 1n, destination: "UQ…short", balanceUnits: 5n, capSharePct: 1, valueGram: 1 }).ok, false);
  });
  it("parse respects decimals", () => {
    assert.equal(parseJettonSendAmount(not, "1.5"), 1_500_000_000n);
    assert.equal(parseJettonSendAmount(not, "1.0000000001"), null);
  });
});
