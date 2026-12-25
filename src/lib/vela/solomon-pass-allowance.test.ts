// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

import assert from "node:assert/strict";

import { describe, it } from "node:test";

import {
  MAX_ACCOUNTS_PER_FREE_RECLAIM,
  MAX_FEE_WAIVED_LAMPORTS,
  RESERVATION_TTL_MS,
  allowanceDecision,
  allowanceKey,
  allowanceKeyTtlSec,
  allowanceMessage,
  allowanceMonth,
  allowanceTransition,
  base58Decode,
  base58Encode,
  isCanonicalPubkey,
  isCanonicalSignature,
  parseAllowanceState,
  previousAllowanceMonth,
  serializeAllowanceState,
  validateAllowanceRequest,
  type AllowanceRequest,
  type AllowanceState,
} from "./solomon-pass-allowance.ts";

const NOW = Date.UTC(2026, 11, 25, 17, 0, 0); // 2026-12-25T17:00:00Z
const MINT = base58Encode(new Uint8Array(32).fill(7));
const WALLET = base58Encode(new Uint8Array(32).fill(9));
const OTHER_WALLET = base58Encode(new Uint8Array(32).fill(11));
const SIG = base58Encode(new Uint8Array(64).fill(3));

function reserveReq(over: Partial<AllowanceRequest> = {}): AllowanceRequest {
  return {
    action: "reserve",
    mint: MINT,
    wallet: WALLET,
    month: "2026-12",
    reservationId: "reservation-0001",
    accounts: 3,
    feeLamports: 120_000,
    expiresAtMs: NOW + RESERVATION_TTL_MS,
    signature: SIG,
    holderVerifiedAtMs: NOW,
    ...over,
  };
}

describe("allowance month and key", () => {
  it("keys by mint + UTC month and resets on the 1st UTC", () => {
    assert.equal(allowanceMonth(Date.UTC(2026, 11, 31, 23, 59, 59)), "2026-12");
    assert.equal(allowanceMonth(Date.UTC(2027, 0, 1, 0, 0, 0)), "2027-01");
    assert.equal(allowanceKey(MINT, "2026-12"), `sp:allow:v1:${MINT}:2026-12`);
    assert.notEqual(allowanceKey(MINT, "2026-12"), allowanceKey(MINT, "2027-01"));
    assert.equal(previousAllowanceMonth("2027-01"), "2026-12");
    assert.equal(previousAllowanceMonth("2026-12"), "2026-11");
  });

  it("key TTL runs to month end plus grace, never below a minute", () => {
    const ttl = allowanceKeyTtlSec("2026-12", NOW);
    const expected = Math.ceil((Date.UTC(2027, 0, 1) + 48 * 3600_000 - NOW) / 1000);
    assert.equal(ttl, expected);
    assert.ok(allowanceKeyTtlSec("2026-11", NOW) >= 60);
  });
});

describe("base58 canonicality", () => {
  it("round-trips and rejects aliased or malformed keys", () => {
    const bytes = new Uint8Array(32);
    bytes[31] = 1;
    assert.equal(base58Encode(bytes), "11111111111111111111111111111112");
    assert.deepEqual(base58Decode("11111111111111111111111111111112"), bytes);
    assert.equal(isCanonicalPubkey(MINT), true);
    assert.equal(isCanonicalPubkey("1" + MINT), false); // padded spelling, 33 bytes
    assert.equal(isCanonicalPubkey(MINT.slice(0, -1) + "0"), false); // 0 not in alphabet
    assert.equal(isCanonicalPubkey(""), false);
    assert.equal(isCanonicalPubkey(42), false);
    assert.equal(isCanonicalSignature(SIG), true);
    assert.equal(isCanonicalSignature(MINT), false);
  });
});

describe("request validation fails closed to the normal fee", () => {
  it("accepts an exact honest reserve and refuses every widened variant", () => {
    assert.equal(validateAllowanceRequest(reserveReq(), NOW), null);
    assert.equal(validateAllowanceRequest(reserveReq({ accounts: MAX_ACCOUNTS_PER_FREE_RECLAIM }), NOW), null);
    assert.equal(validateAllowanceRequest(reserveReq({ feeLamports: MAX_FEE_WAIVED_LAMPORTS }), NOW), null);
    for (const over of [
      { accounts: 0 },
      { accounts: MAX_ACCOUNTS_PER_FREE_RECLAIM + 1 },
      { accounts: 2.5 },
      { feeLamports: 0 },
      { feeLamports: MAX_FEE_WAIVED_LAMPORTS + 1 },
      { feeLamports: -5 },
      { month: "2026-11" }, // reserve is current-month only
      { month: "2027-01" },
      { month: "2026-13" },
      { mint: "not-a-mint" },
      { wallet: MINT.slice(1) },
      { reservationId: "short" },
      { reservationId: "has|pipe-in-it-0001" },
      { signature: MINT },
      { expiresAtMs: NOW - 120_000 }, // replayed after expiry
      { expiresAtMs: NOW + RESERVATION_TTL_MS + 120_000 }, // pre-signed squat
      { holderVerifiedAtMs: NOW - 10 * 60_000 }, // stale holder check
      { holderVerifiedAtMs: Number.NaN },
    ]) {
      assert.equal(validateAllowanceRequest(reserveReq(over), NOW), "invalid", JSON.stringify(over));
    }
  });

  it("commit/release may settle last month, never older or future months", () => {
    const jan1 = Date.UTC(2027, 0, 1, 0, 5, 0);
    const commit = reserveReq({
      action: "commit",
      month: "2026-12",
      holderVerifiedAtMs: jan1,
      txSignature: SIG,
    });
    assert.equal(validateAllowanceRequest(commit, jan1), null);
    assert.equal(validateAllowanceRequest({ ...commit, month: "2026-11" }, jan1), "invalid");
    assert.equal(validateAllowanceRequest({ ...commit, month: "2027-02" }, jan1), "invalid");
    assert.equal(validateAllowanceRequest({ ...commit, txSignature: "junk" }, jan1), "invalid");
  });

  it("every non-reservation code charges the normal fee and never blocks", () => {
    for (const code of ["used", "active_other", "mismatch", "invalid", "unavailable", "gated_off"] as const) {
      const d = allowanceDecision(code, "2026-12");
      assert.equal(d.waiveFee, false, code);
      assert.equal(d.blockReclaim, false, code);
    }
    assert.equal(allowanceDecision("reserved", "2026-12").waiveFee, true);
  });
});

describe("signed message binding", () => {
  it("binds action, mint, wallet, month, reservation, accounts, fee, expiry", () => {
    const msg = allowanceMessage(reserveReq());
    for (const line of [
      "SolPortal Solomon Pass allowance v1",
      "Action: reserve",
      `Mint: ${MINT}`,
      `Wallet: ${WALLET}`,
      "Month: 2026-12",
      "Reservation: reservation-0001",
      "Accounts: 3",
      "Fee waived lamports: 120000",
    ]) {
      assert.ok(msg.includes(line), line);
    }
    assert.notEqual(allowanceMessage(reserveReq({ feeLamports: 120_001 })), msg);
    assert.notEqual(allowanceMessage(reserveReq({ wallet: OTHER_WALLET })), msg);
    assert.notEqual(allowanceMessage(reserveReq({ action: "release" })), msg);
  });
});

describe("state machine", () => {
  const held: AllowanceState = {
    kind: "reserved",
    reservationId: "reservation-0001",
    wallet: WALLET,
    expiresAtMs: NOW + RESERVATION_TTL_MS,
    feeLamports: 120_000,
    accounts: 3,
  };
  const used: AllowanceState = {
    kind: "committed",
    reservationId: "reservation-0001",
    wallet: WALLET,
    txSignature: SIG,
    committedAtMs: NOW,
  };

  it("serialises and parses exactly, rejecting garbage as no state", () => {
    assert.deepEqual(parseAllowanceState(serializeAllowanceState(held)), held);
    assert.deepEqual(parseAllowanceState(serializeAllowanceState(used)), used);
    assert.deepEqual(parseAllowanceState(serializeAllowanceState({ ...used, txSignature: "" })), {
      ...used,
      txSignature: "",
    });
    assert.equal(parseAllowanceState("garbage"), null);
    assert.equal(parseAllowanceState("r|only|three"), null);
    assert.equal(parseAllowanceState(null), null);
  });

  it("reserve: absent wins, same holder retries, other holder waits, expired is replaced", () => {
    assert.equal(allowanceTransition(null, reserveReq(), NOW).code, "reserved");
    assert.equal(allowanceTransition(held, reserveReq(), NOW).code, "already_reserved_same");
    const rival = reserveReq({ wallet: OTHER_WALLET, reservationId: "reservation-0002" });
    assert.equal(allowanceTransition(held, rival, NOW).code, "active_other");
    assert.equal(
      allowanceTransition(held, rival, NOW + RESERVATION_TTL_MS + 1).code,
      "reserved_replaced_expired",
    );
    assert.equal(allowanceTransition(used, rival, NOW).code, "used");
    assert.equal(allowanceTransition(used, reserveReq(), NOW).code, "already_committed_same");
  });

  it("commit: holder settles, absent still marks used, active rival cannot be stolen", () => {
    const commit = reserveReq({ action: "commit", txSignature: SIG });
    assert.equal(allowanceTransition(held, commit, NOW).code, "committed");
    // Reservation evicted after the fee-free reclaim landed: marking used
    // here is what prevents a second free reclaim in the same month.
    assert.equal(allowanceTransition(null, commit, NOW).code, "committed");
    assert.equal(allowanceTransition(used, commit, NOW).code, "already_committed_same");
    const rivalCommit = reserveReq({ action: "commit", wallet: OTHER_WALLET, reservationId: "reservation-0002" });
    assert.equal(allowanceTransition(held, rivalCommit, NOW).code, "mismatch");
    assert.equal(allowanceTransition(used, rivalCommit, NOW).code, "used");
  });

  it("release: only the holder, and never un-commits a used month", () => {
    const release = reserveReq({ action: "release" });
    const freed = allowanceTransition(held, release, NOW);
    assert.equal(freed.code, "released");
    assert.equal(freed.next, null);
    assert.equal(allowanceTransition(null, release, NOW).code, "not_found");
    assert.equal(allowanceTransition(used, release, NOW).code, "already_committed_same");
    const rivalRelease = reserveReq({ action: "release", wallet: OTHER_WALLET, reservationId: "reservation-0002" });
    assert.equal(allowanceTransition(held, rivalRelease, NOW).code, "mismatch");
    assert.equal(allowanceTransition(used, rivalRelease, NOW).code, "used");
  });

  it("serialised race: exactly one of many reservers ever holds the slot", () => {
    // Redis Lua serialises transitions on the one key; simulate every
    // arrival order of 25 racers and prove a single winner each time.
    for (let shift = 0; shift < 25; shift += 1) {
      let state: AllowanceState | null = null;
      let waivers = 0;
      for (let i = 0; i < 25; i += 1) {
        const n = (i + shift) % 25;
        const req = reserveReq({
          wallet: base58Encode(new Uint8Array(32).fill(20 + n)),
          reservationId: `reservation-${String(n).padStart(4, "0")}`,
        });
        const t = allowanceTransition(state, req, NOW);
        state = t.next;
        if (allowanceDecision(t.code, req.month).waiveFee) waivers += 1;
      }
      assert.equal(waivers, 1, `shift ${shift}`);
    }
  });
});
