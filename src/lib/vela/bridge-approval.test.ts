// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Audit M1 (web bridge): stale approvals expire, are claimed once, and are re-checked before signing.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TxSummary } from "../../../extension/src/shared/summary.ts";
import { APPROVAL_CHANGED_MESSAGE, APPROVAL_TTL_MS, approvalExpired, assertFreshVerdict, BridgeClaims, capVerdict, ERR_EXPIRED } from "./bridge-approval.ts";

function summary(solDelta: number, extra: Partial<TxSummary> = {}): TxSummary {
  return {
    signerIsFeePayer: true,
    decodedOutSol: Math.max(0, -solDelta),
    onlyDecodedTransfers: true,
    risks: [],
    numSignatures: 1,
    warnings: [],
    simulation: { ok: true, solDelta, feeSol: 0.000005, tokenChanges: [], logs: [] },
    ...extra,
  } as unknown as TxSummary;
}

describe("M1 web bridge: expiry", () => {
  it("a request older than 60 s is expired; a fresh one is not", () => {
    const now = 1_000_000_000;
    assert.equal(approvalExpired(now - 10_000, now), false);
    assert.equal(approvalExpired(now - APPROVAL_TTL_MS - 1, now), true);
    assert.equal(approvalExpired(undefined, now), true);
    assert.equal(ERR_EXPIRED.code, 4001);
  });
});

describe("M1 web bridge: claim once", () => {
  it("a second approval of the same request gets nothing", () => {
    const c = new BridgeClaims();
    assert.equal(c.tryClaim("a"), true);
    assert.equal(c.tryClaim("a"), false);
    c.release("a");
    assert.equal(c.tryClaim("a"), true);
  });
});

describe("M1 web bridge: fresh check before signing", () => {
  it("normal: the same transaction still under the cap passes", () => {
    const shown = capVerdict([summary(-0.1)]);
    assert.doesNotThrow(() => assertFreshVerdict(capVerdict([summary(-0.1)]), shown, false, 1, 1));
  });

  it("attack: the transaction now moves more SOL than shown is refused", () => {
    const shown = capVerdict([summary(-0.1)]);
    assert.throws(() => assertFreshVerdict(capVerdict([summary(-0.3)]), shown, false, 1, 1), { message: APPROVAL_CHANGED_MESSAGE });
  });

  it("attack: the transaction is now over the 0.5 SOL cap is refused", () => {
    const shown = capVerdict([summary(-0.1)]);
    assert.throws(() => assertFreshVerdict(capVerdict([summary(-2)]), shown, false, 1, 1));
  });

  it("attack: simulation now fails and the user never accepted that is refused", () => {
    const shown = capVerdict([summary(-0.1)]);
    const failed = summary(-0.1, { simulation: { ok: false, error: "x", logs: [] } as unknown as TxSummary["simulation"] });
    assert.throws(() => assertFreshVerdict(capVerdict([failed]), shown, false, 1, 1));
  });

  it("attack: a transaction that now carries a danger risk is refused", () => {
    const shown = capVerdict([summary(-0.1)]);
    const risky = summary(-0.1, { risks: [{ level: "danger", kind: "stake-authority", message: "hand-over" }] });
    assert.throws(() => assertFreshVerdict(capVerdict([risky]), shown, false, 1, 1));
  });

  it("a missing fresh check is refused", () => {
    const shown = capVerdict([summary(-0.1)]);
    assert.throws(() => assertFreshVerdict(capVerdict([]), shown, false, 1, 0));
  });
});

describe("audit Dec 11 web bridge: opaque programs need an explicit acknowledgement", () => {
  it("a simulated transaction calling an unknown program needs the ack; known programs don't", () => {
    const unknown = capVerdict([summary(-0.01, { programs: ["9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"] })]);
    assert.equal(unknown.needsAck, true);
    assert.equal(unknown.unknownPrograms, true);
    assert.equal(unknown.blockedReason, null);
    const known = capVerdict([summary(-0.01, { programs: ["11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111"] })]);
    assert.equal(known.needsAck, false);
    assert.equal(known.unknownPrograms, false);
    assert.throws(() => assertFreshVerdict(unknown, known, false, 1, 1), new RegExp(APPROVAL_CHANGED_MESSAGE.slice(0, 20)));
  });
});
