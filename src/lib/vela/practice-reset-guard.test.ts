// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  PRACTICE_RESET_ARM_MS,
  PRACTICE_RESET_ARMED_SUBTITLE,
  practiceResetTap,
  type PracticeResetArm,
} from "./practice-reset-guard.ts";

const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
const root = more.slice(more.indexOf("function MoreRoot()"), more.indexOf("function SolanaToolCard"));

describe("Practice reset two-tap guard (Joe 2026-12-22: reset cleared ETH/BNB/BTC/GRAM silently)", () => {
  it("first tap only arms, naming the practice chain coins it will clear", () => {
    const tap = practiceResetTap(null, "reset", "wallet-a", 1_000);
    assert.equal(tap.execute, false);
    assert.deepEqual(tap.arm, { action: "reset", walletAddress: "wallet-a", armedAt: 1_000 });
    assert.match(PRACTICE_RESET_ARMED_SUBTITLE.reset, /Tap again/);
    for (const coin of ["ETH", "BNB", "BTC", "GRAM"]) assert.ok(PRACTICE_RESET_ARMED_SUBTITLE.reset.includes(coin), coin);
    assert.match(PRACTICE_RESET_ARMED_SUBTITLE.erase, /Tap again/);
    for (const coin of ["ETH", "BNB", "BTC", "GRAM"]) assert.ok(PRACTICE_RESET_ARMED_SUBTITLE.erase.includes(coin), coin);
  });

  it("second tap on the same row, same wallet, inside the window executes once and disarms", () => {
    const arm: PracticeResetArm = { action: "erase", walletAddress: "wallet-a", armedAt: 1_000 };
    const tap = practiceResetTap(arm, "erase", "wallet-a", 1_000 + PRACTICE_RESET_ARM_MS);
    assert.equal(tap.execute, true);
    assert.equal(tap.arm, null);
  });

  it("tapping the other row switches the arm instead of executing either", () => {
    const arm: PracticeResetArm = { action: "reset", walletAddress: "wallet-a", armedAt: 1_000 };
    const tap = practiceResetTap(arm, "erase", "wallet-a", 2_000);
    assert.equal(tap.execute, false);
    assert.deepEqual(tap.arm, { action: "erase", walletAddress: "wallet-a", armedAt: 2_000 });
  });

  it("an expired arm or a different wallet re-arms instead of executing", () => {
    const arm: PracticeResetArm = { action: "reset", walletAddress: "wallet-a", armedAt: 1_000 };
    assert.equal(practiceResetTap(arm, "reset", "wallet-a", 1_001 + PRACTICE_RESET_ARM_MS).execute, false);
    assert.equal(practiceResetTap(arm, "reset", "wallet-b", 2_000).execute, false);
    assert.equal(practiceResetTap(arm, "reset", null, 2_000).execute, false);
  });

  it("More wires both destructive rows through the guard, never straight to the store", () => {
    assert.ok(!root.includes("onClick={resetDemoForRecording}"), "reset must not fire on first tap");
    assert.ok(!root.includes("onClick={resetWallet}"), "erase must not fire on first tap");
    assert.ok(root.includes('tapPracticeReset("reset")'));
    assert.ok(root.includes('tapPracticeReset("erase")'));
    assert.ok(root.includes("PRACTICE_RESET_ARMED_SUBTITLE"));
    // Display binding must null-check the arm first: no arm + no wallet made
    // both sides undefined and crashed More for mainnet-only users (review High).
    assert.ok(root.includes("resetArm && resetArm.walletAddress === wallet?.address"));
    // Reset semantics unchanged: the store actions themselves are still the executors.
    assert.ok(root.includes("resetDemoForRecording()"));
    assert.ok(root.includes("resetWallet()"));
  });
});
