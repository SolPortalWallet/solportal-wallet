// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  GIVEAWAY_FEE_BPS,
  decideGiveawaySeal,
  giveawayFeeLamports,
  giveawayRulesText,
} from "./giveaway-custody.ts";
import {
  GIVEAWAY_FOLLOW_ASK,
  GIVEAWAY_PRACTICE_RULES,
  decideGiveawayTakeBack,
  giveawaySenderSummary,
  parseGiveawayPrizeSol,
} from "./giveaway-practice.ts";
import {
  decideDropTestEntry,
  isDropTestId,
  isDropTestWinningEntry,
  publicDropTestSnapshot,
  type DropTestInternalState,
} from "./drop-test.ts";

const page = readFileSync(new URL("../../components/vela/drop-test-page.tsx", import.meta.url), "utf8");
const seedPage = readFileSync(new URL("../../components/vela/drop-test-seed-page.tsx", import.meta.url), "utf8");
const sender = readFileSync(new URL("../../components/vela/giveaway-practice-sender.tsx", import.meta.url), "utf8");

describe("giveaway no-fee (Joe 2026-12-22)", () => {
  it("fee is exactly zero at every prize, sender total equals prize, no third leg in rules", () => {
    assert.equal(GIVEAWAY_FEE_BPS, 0);
    for (const prize of [1_000_000n, 1_000_001n, 10_000_000n, 99_999_999n, 100_000_000n]) {
      assert.equal(giveawayFeeLamports(prize), 0n, `fee for ${prize}`);
      const seal = decideGiveawaySeal({
        prizeLamports: prize,
        solUsdCents: 10_000n,
        aggregateLiveLamports: 0n,
        concurrentDrops: 0,
      });
      assert.equal(seal.ok, true);
      assert.equal(seal.ok && seal.feeLamports, 0n);
      assert.equal(seal.ok && seal.senderTotalLamports, prize, "no extra leg on top");
    }
    const rules = giveawayRulesText("rollover-next-envelope");
    assert.match(rules, /feeBps=0/);
    assert.match(rules, /no-fee/);
    assert.doesNotMatch(rules, /feeBps=100|feeOnTop/);
  });

  it("caps cannot be bypassed: min, max SOL, $25, aggregate, concurrent", () => {
    const base = { solUsdCents: 20_000n, aggregateLiveLamports: 0n, concurrentDrops: 0 };
    assert.deepEqual(decideGiveawaySeal({ ...base, prizeLamports: 999_999n }), { ok: false, reason: "below-min" });
    assert.equal(decideGiveawaySeal({ ...base, prizeLamports: 1_000_000n }).ok, true, "0.001 min kept");
    assert.deepEqual(decideGiveawaySeal({ ...base, prizeLamports: 100_000_001n }), { ok: false, reason: "above-max-sol" });
    assert.deepEqual(
      decideGiveawaySeal({ ...base, solUsdCents: 30_000n, prizeLamports: 100_000_000n }),
      { ok: false, reason: "above-max-usd" },
    );
    assert.deepEqual(
      decideGiveawaySeal({ ...base, aggregateLiveLamports: 499_000_001n, prizeLamports: 1_000_000n }),
      { ok: false, reason: "aggregate-cap" },
    );
    assert.deepEqual(
      decideGiveawaySeal({ ...base, concurrentDrops: 5, prizeLamports: 1_000_000n }),
      { ok: false, reason: "too-many-drops" },
    );
    assert.deepEqual(decideGiveawaySeal({ ...base, solUsdCents: 0n, prizeLamports: 1_000_000n }), {
      ok: false,
      reason: "bad-price",
    });
  });

  it("practice prize parser: 0.001-0.1 exact lamports, malformed refused", () => {
    assert.equal(parseGiveawayPrizeSol("0.001"), 1_000_000n);
    assert.equal(parseGiveawayPrizeSol(".01"), 10_000_000n);
    assert.equal(parseGiveawayPrizeSol("0.1"), 100_000_000n);
    for (const bad of ["", "0", "0.0009", "0.1001", "1", "-0.01", "1e-2", "0.0010000001", "abc", "0,01", " 0.01 "]) {
      assert.equal(parseGiveawayPrizeSol(bad), null, bad);
    }
    const summary = giveawaySenderSummary(10_000_000n);
    assert.match(summary.join("\n"), /SolPortal fee: 0/);
    assert.match(summary.join("\n"), /Winner gets full prize/);
    // Odds percents are fine; a fee percent never is.
    assert.doesNotMatch(summary.join("\n"), /fee[^\n]*%|fee: [1-9]/i);
  });

  it("no take-back after first entry", () => {
    assert.equal(decideGiveawayTakeBack(0), true);
    for (const count of [1, 17, 50]) assert.equal(decideGiveawayTakeBack(count), false, `count ${count}`);
  });

  it("legacy v1 spot check: entries 1-29 can never win; winner only inside 30-50", () => {
    for (let w = 1; w <= 29; w++) assert.equal(isDropTestWinningEntry(w), false, `winner ${w}`);
    for (let w = 30; w <= 50; w++) assert.equal(isDropTestWinningEntry(w), true, `winner ${w}`);
    for (let count = 0; count < 29; count++) {
      const d = decideDropTestEntry({
        state: "open",
        count,
        winningEntry: 30,
        now: 0,
        expiresAt: 600_000,
        claimDeadline: null,
        cookieSeen: false,
        ipCounted: 0,
        ipAttempts: 0,
        commandBudgetUsed: 0,
      });
      assert.equal(d.outcome, "counted", `ordinal ${count + 1}`);
    }
  });

  it("duplicate, expired and malformed link refuse without counting", () => {
    const base = {
      state: "open" as const,
      count: 5,
      winningEntry: 44,
      now: 0,
      expiresAt: 600_000,
      claimDeadline: null,
      cookieSeen: false,
      ipCounted: 0,
      ipAttempts: 0,
      commandBudgetUsed: 0,
    };
    assert.equal(decideDropTestEntry({ ...base, cookieSeen: true }).outcome, "duplicate-cookie");
    assert.equal(decideDropTestEntry({ ...base, now: 600_000 }).outcome, "closed-expired");
    for (const bad of ["", "short", "has spaces in it padding!!", "../etc/passwd-padding", null, 42]) {
      assert.equal(isDropTestId(bad), false, String(bad));
    }
  });

  it("winner secret never leaks in the public snapshot before terminal", () => {
    const internal: DropTestInternalState = {
      id: "abcdefghijklmnopqrstuv",
      state: "open",
      count: 17,
      preset: 50,
      rangeMin: 30,
      rangeMax: 50,
      rulesVersion: 1,
      entryCap: 100,
      createdAt: 0,
      expiresAt: 600_000,
      claimDeadline: null,
      claimWindowMs: 120_000,
      harness: false,
      commitment: "c".repeat(64),
      rulesHash: "d".repeat(64),
      winningEntry: 44,
      salt: "salt-value-that-must-not-leak",
      ipSalt: "ip-salt-must-not-leak",
      winnerHash: "winner-hash-must-not-leak",
    };
    const pub = publicDropTestSnapshot(internal, 1_000);
    const json = JSON.stringify(pub);
    assert.equal(pub.reveal, null);
    assert.doesNotMatch(json, /salt-value|ip-salt|winner-hash|winningEntry/);
  });

  it("follow ask is ask-only: copy says not required, Enter gating ignores follow", () => {
    assert.match(GIVEAWAY_FOLLOW_ASK, /@SolPortalWallet/);
    assert.match(GIVEAWAY_FOLLOW_ASK, /not required/i);
    assert.match(page, /GIVEAWAY_FOLLOW_ASK|follow/i);
    // Enter disabled expression must not reference follow state.
    const enter = page.match(/disabled=\{!canEnter[^}]*\}/);
    assert.ok(enter, "enter button gating found");
    assert.doesNotMatch(enter[0], /follow/i);
    assert.doesNotMatch(page, /follow.{0,40}(required|verified|checked)/i);
  });

  it("practice copy is honest: no fee promise, 18+ US, winner full or $0, never non-custodial/safe/audited", () => {
    const rules = GIVEAWAY_PRACTICE_RULES.join("\n");
    assert.match(rules, /18\+ US/);
    assert.match(rules, /Entry 1 can win\. Odds rise as it fills\./);
    assert.match(rules, /no take-back/i);
    assert.doesNotMatch(rules + page + seedPage + sender, /non-custodial|risk-free|audited/i);
    assert.doesNotMatch(page + seedPage + sender, /SolPortal fee 1%|fee 1% on top/i);
    assert.match(sender, /Practice sender|Seal a giveaway/);
    assert.match(seedPage, /GiveawayPracticeSender/, "operator seed page reuses the shared sender");
    assert.match(page, /#e0b86a/i);
    assert.doesNotMatch(page, /purple|#8b5cf6|#a855f7/i);
  });
});
