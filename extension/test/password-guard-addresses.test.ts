// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Audit M21/M22: extension unlock pause policy and the full approval-address list. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPasswordAttemptQueue, parseUnlockGuard, unlockGuardAfterFail, unlockLockRemaining, UNLOCK_LOCKOUT_MS, UNLOCK_MAX_TRIES } from "../src/shared/password-guard.ts";
import { approvalAddresses } from "../src/shared/approval-addresses.ts";
import type { TxSummary } from "../src/shared/summary.ts";

test("unlock guard: 5 wrong pause a minute, then tries resume; damaged state is no fails", () => {
  let state = parseUnlockGuard(undefined);
  assert.deepEqual(state, { fails: 0, lockedUntil: 0 });
  assert.deepEqual(parseUnlockGuard({ fails: "x", lockedUntil: NaN }), { fails: 0, lockedUntil: 0 });
  const now = 1_000_000;
  for (let i = 0; i < UNLOCK_MAX_TRIES - 1; i++) {
    state = unlockGuardAfterFail(state, now);
    assert.equal(unlockLockRemaining(state, now), 0);
  }
  state = unlockGuardAfterFail(state, now);
  assert.equal(unlockLockRemaining(state, now), UNLOCK_LOCKOUT_MS);
  assert.equal(unlockLockRemaining(state, now + UNLOCK_LOCKOUT_MS), 0, "never locked out for good");
  assert.equal(unlockLockRemaining(state, now - 10 * UNLOCK_LOCKOUT_MS), UNLOCK_LOCKOUT_MS, "clock moved back is capped");
  // First wrong after the pause counts from one, not straight back into a pause.
  assert.deepEqual(unlockGuardAfterFail(state, now + UNLOCK_LOCKOUT_MS), { fails: 1, lockedUntil: 0 });
});

test("approval addresses: recipients, mints, warnings, programs in full, deduped", () => {
  const recipient = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const program = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  const delegate = "11111111111111111111111111111112";
  const s = {
    version: 0,
    feePayer: recipient,
    signerIsFeePayer: false,
    programs: [program, program],
    solTransfers: [{ from: delegate, to: recipient, sol: 0.1 }],
    decodedOutSol: 0.1,
    lookupTables: [],
    simulation: {
      ok: true,
      solDelta: -0.1,
      feeSol: 0.000005,
      tokenChanges: [{ mint, account: delegate, before: "5", after: "0", delta: "-5" }],
      logs: [],
    },
    computeBudget: { unitLimit: null, microLamports: null, unknown: false },
    numSignatures: 1,
    warnings: [],
    risks: [{ level: "danger", kind: "delegate-change", message: "short form only", account: delegate, mint, to: program }],
  } as unknown as TxSummary;
  const list = approvalAddresses(s, [mint]);
  for (const address of [recipient, mint, program, delegate]) {
    assert.ok(list.some((a) => a.address === address), `full ${address}`);
    assert.ok(!list.some((a) => a.address.includes("…")), "no truncated address");
  }
  assert.equal(list.filter((a) => a.label === "Program").length, 1, "deduped");
  assert.ok(list.some((a) => a.label === "Warning: goes to" && a.address === program));
  assert.ok(list.some((a) => a.label === "Fee payer"));
  assert.ok(list.some((a) => a.label === "Token without a price" && a.address === mint));
});

test("unlock guard: concurrent attempts queue, only five checks run, pause is monotonic", async () => {
  const queue = createPasswordAttemptQueue();
  let stored = parseUnlockGuard(undefined);
  const now = 3_000_000;
  let checks = 0;
  // The background's shape: read guard, slow decrypt, re-read and transition.
  const attempt = () =>
    queue(async () => {
      if (unlockLockRemaining(stored, now) > 0) throw new Error("paused");
      checks++;
      await new Promise((r) => setTimeout(r, 5));
      stored = unlockGuardAfterFail(stored, now);
      throw new Error("wrong");
    });
  const results = await Promise.allSettled(Array.from({ length: 12 }, attempt));
  assert.equal(checks, 5);
  assert.equal(results.filter((r) => r.status === "rejected" && /paused/.test(String(r.reason))).length, 7);
  assert.equal(stored.lockedUntil, now + UNLOCK_LOCKOUT_MS);
  assert.deepEqual(unlockGuardAfterFail(stored, now + 1000), stored, "a late failure never erases a running pause");
  // A failed attempt does not wedge the queue.
  assert.equal(await queue(async () => "ok"), "ok");
});
