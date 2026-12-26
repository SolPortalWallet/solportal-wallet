// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { describe, it } from "node:test";

import {
  allowanceMonth,
  base58Encode,
  bronzeAllowanceMessage,
  bronzeClaimMessage,
  MAX_FEE_WAIVED_LAMPORTS,
  parseAllowanceState,
  parseBadgeRecord,
  parsePendingClaim,
  serializeAllowanceState,
  serializeBadgeRecord,
  serializePendingClaim,
  validateAllowanceRequest,
  validateEarnProof,
  type BronzeAllowanceRequest,
  type BronzeClaimRequest,
  type VerifiedEarnProof,
} from "./solomon-pass-bronze.ts";
import {
  BRONZE_ALLOWANCE_LUA,
  BRONZE_CLAIM_LUA,
  createBronzeBadgeStore,
  MemoryBronzeBadgeStore,
  RedisBronzeBadgeStore,
} from "./solomon-pass-bronze.server.ts";

const NOW = Date.UTC(2026, 11, 25, 19, 52, 0);
const MONTH = allowanceMonth(NOW);

function makeWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const raw = der.subarray(der.length - 32);
  const wallet = base58Encode(new Uint8Array(raw));
  const sign = (message: string) => base58Encode(new Uint8Array(cryptoSign(null, Buffer.from(message, "utf8"), privateKey)));
  return { wallet, sign };
}

const earnSig = (seed: number) => base58Encode(new Uint8Array(64).fill(seed));

function proofFor(wallet: string, overrides: Partial<VerifiedEarnProof> = {}): VerifiedEarnProof {
  return {
    wallet,
    signature: earnSig(7),
    kind: "reclaim",
    network: "mainnet",
    feeLamports: 40_800,
    verifiedAtMs: NOW,
    ...overrides,
  };
}

function claimFor(w: ReturnType<typeof makeWallet>, overrides: Partial<VerifiedEarnProof> = {}): BronzeClaimRequest {
  const proof = proofFor(w.wallet, overrides);
  const unsigned = { proof, expiresAtMs: NOW + 5 * 60_000 };
  return { ...unsigned, signature: w.sign(bronzeClaimMessage(unsigned)) };
}

function allowanceFor(
  w: ReturnType<typeof makeWallet>,
  overrides: Partial<BronzeAllowanceRequest> = {},
): BronzeAllowanceRequest {
  const unsigned: Omit<BronzeAllowanceRequest, "signature"> = {
    action: "reserve",
    wallet: w.wallet,
    month: MONTH,
    reservationId: "reservation-0001",
    accounts: 10,
    feeLamports: 408_000,
    expiresAtMs: NOW + 10 * 60_000,
    ...overrides,
  };
  return { ...unsigned, signature: w.sign(bronzeAllowanceMessage(unsigned)) };
}

describe("Bronze badge record (no NFT)", () => {
  it("enables the badge for the earning address after a fee-paying earn", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    const decision = await store.claim(claimFor(w), NOW);
    assert.equal(decision.code, "earned");
    assert.equal(decision.badge, true);
    assert.equal(decision.record?.wallet, w.wallet);
    assert.equal(decision.record?.earnKind, "reclaim");
    const read = await store.readBadge(w.wallet);
    assert.equal(read?.earnSignature, earnSig(7));
    // Idempotent: claiming again keeps the original record.
    const again = await store.claim(claimFor(w, { signature: earnSig(9), kind: "swap" }), NOW);
    assert.equal(again.code, "already_earned_same");
    assert.equal(again.record?.earnSignature, earnSig(7));
  });

  it("one earn transaction can never badge a second address (replay)", async () => {
    const store = new MemoryBronzeBadgeStore();
    const a = makeWallet();
    const b = makeWallet();
    assert.equal((await store.claim(claimFor(a), NOW)).code, "earned");
    const replay = await store.claim(claimFor(b), NOW); // same earn signature
    assert.equal(replay.code, "earn_signature_replayed");
    assert.equal(replay.badge, false);
    assert.equal(await store.readBadge(b.wallet), null);
  });

  it("concurrent claims from one earn signature enable exactly one badge", async () => {
    const store = new MemoryBronzeBadgeStore();
    const wallets = Array.from({ length: 20 }, () => makeWallet());
    const results = await Promise.all(wallets.map((w) => store.claim(claimFor(w), NOW)));
    assert.equal(results.filter((r) => r.code === "earned").length, 1);
    assert.equal(results.filter((r) => r.code === "earn_signature_replayed").length, 19);
  });

  it("zero-fee, devnet, stale, and malformed earn proofs earn nothing", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    assert.equal(validateEarnProof(proofFor(w.wallet, { feeLamports: 0 }), NOW), "invalid");
    assert.equal(
      validateEarnProof(proofFor(w.wallet, { network: "devnet" as "mainnet" }), NOW),
      "invalid",
    );
    assert.equal(validateEarnProof(proofFor(w.wallet, { verifiedAtMs: NOW - 10 * 60_000 }), NOW), "invalid");
    assert.equal(validateEarnProof(proofFor("not-a-wallet"), NOW), "invalid");
    const decision = await store.claim(claimFor(w, { feeLamports: 0 }), NOW);
    assert.equal(decision.code, "invalid");
    assert.equal(await store.readBadge(w.wallet), null);
  });

  it("a claim signed by another wallet, or tampered after signing, is refused", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    const other = makeWallet();
    const forged = claimFor(w);
    forged.signature = other.sign(bronzeClaimMessage(forged));
    assert.equal((await store.claim(forged, NOW)).code, "invalid");
    const tampered = claimFor(w);
    tampered.proof = { ...tampered.proof, signature: earnSig(11) };
    assert.equal((await store.claim(tampered, NOW)).code, "invalid");
    const expired = claimFor(w);
    expired.expiresAtMs = NOW - 120_000;
    expired.signature = w.sign(bronzeClaimMessage(expired));
    assert.equal((await store.claim(expired, NOW)).code, "invalid");
    assert.equal(await store.readBadge(w.wallet), null);
  });

  it("badge record serialises round-trip and garbage parses to null", () => {
    const w = makeWallet();
    const record = {
      wallet: w.wallet,
      earnSignature: earnSig(3),
      earnKind: "swap" as const,
      feeLamports: 85_000,
      earnedAtMs: NOW,
    };
    assert.deepEqual(parseBadgeRecord(serializeBadgeRecord(record)), record);
    assert.equal(parseBadgeRecord("b|garbage"), null);
    assert.equal(parseBadgeRecord(null), null);
    assert.equal(parseBadgeRecord(serializeBadgeRecord({ ...record, feeLamports: 0 })), null);
  });
});

describe("Bronze allowance (cap approved by Joe 2026-12-25)", () => {
  it("cap is exactly 500,000 lamports and above-cap reserves are invalid, never partial", () => {
    assert.equal(MAX_FEE_WAIVED_LAMPORTS, 500_000);
    const w = makeWallet();
    assert.equal(validateAllowanceRequest(allowanceFor(w, { feeLamports: 500_000 }), NOW), null);
    assert.equal(validateAllowanceRequest(allowanceFor(w, { feeLamports: 500_001 }), NOW), "invalid");
    assert.equal(validateAllowanceRequest(allowanceFor(w, { accounts: 11 }), NOW), "invalid");
    assert.equal(validateAllowanceRequest(allowanceFor(w, { accounts: 0 }), NOW), "invalid");
  });

  it("no badge means no waiver, and the reclaim is never blocked", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    const decision = await store.applyAllowance(allowanceFor(w), NOW);
    assert.equal(decision.code, "no_badge");
    assert.equal(decision.waiveFee, false);
    assert.equal(decision.blockReclaim, false);
  });

  it("reserve -> commit uses the month; a second reserve pays the normal fee", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    const reserve = await store.applyAllowance(allowanceFor(w), NOW);
    assert.equal(reserve.code, "reserved");
    assert.equal(reserve.waiveFee, true);
    const rival = await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0002" }), NOW);
    assert.equal(rival.code, "active_other");
    assert.equal(rival.waiveFee, false);
    const commit = await store.applyAllowance(
      allowanceFor(w, { action: "commit", txSignature: earnSig(21) }),
      NOW,
      { waivedFeeLamports: 408_000 },
    );
    assert.equal(commit.code, "committed");
    const after = await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0003" }), NOW);
    assert.equal(after.code, "used");
    assert.equal(after.waiveFee, false);
    assert.equal(after.blockReclaim, false);
  });

  it("50 concurrent reserves take exactly one free slot", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        store.applyAllowance(allowanceFor(w, { reservationId: `reservation-${String(i).padStart(4, "0")}` }), NOW),
      ),
    );
    assert.equal(results.filter((r) => r.waiveFee).length, 1);
  });

  it("release frees the slot but can never un-commit a used month", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    await store.applyAllowance(allowanceFor(w), NOW);
    const release = await store.applyAllowance(
      allowanceFor(w, { action: "release", accounts: undefined, feeLamports: undefined }),
      NOW,
    );
    assert.equal(release.code, "released");
    assert.equal((await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0002" }), NOW)).waiveFee, true);
    await store.applyAllowance(
      allowanceFor(w, { action: "commit", reservationId: "reservation-0002", txSignature: earnSig(22) }),
      NOW,
      { waivedFeeLamports: 408_000 },
    );
    const uncommit = await store.applyAllowance(
      allowanceFor(w, { action: "release", reservationId: "reservation-0002", accounts: undefined, feeLamports: undefined }),
      NOW,
    );
    assert.equal(uncommit.code, "already_committed_same");
    assert.equal((await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0004" }), NOW)).code, "used");
  });

  it("knowing a badge address cannot grief its allowance without the signature", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    const attacker = makeWallet();
    await store.claim(claimFor(w), NOW);
    const forged = allowanceFor(w);
    forged.signature = attacker.sign(bronzeAllowanceMessage(forged));
    const decision = await store.applyAllowance(forged, NOW);
    assert.equal(decision.code, "invalid");
    assert.equal(decision.waiveFee, false);
  });

  it("next UTC month resets the free reclaim", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    await store.applyAllowance(allowanceFor(w), NOW);
    await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(23) }), NOW, {
      waivedFeeLamports: 408_000,
    });
    const january = Date.UTC(2027, 0, 1, 0, 0, 1);
    const next = allowanceFor(w, {
      month: allowanceMonth(january),
      reservationId: "reservation-jan1",
      expiresAtMs: january + 10 * 60_000,
    });
    assert.equal((await store.applyAllowance(next, january)).code, "reserved");
  });
});


describe("Bronze Mediums: commit binding + pending settle", () => {
  it("commit binds stored reservation terms and server-measured waived fee", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    await store.applyAllowance(allowanceFor(w), NOW); // 10 accounts, 408_000 fee
    // Unsigned/missing terms are invalid, never decoration.
    const unsigned = allowanceFor(w, { action: "commit", accounts: undefined, feeLamports: undefined, txSignature: earnSig(31) });
    assert.equal(validateAllowanceRequest(unsigned, NOW), "invalid");
    assert.equal((await store.applyAllowance(unsigned, NOW, { waivedFeeLamports: 408_000 })).code, "invalid");
    // No server-measured waived fee: mismatch, reservation untouched.
    const noVerified = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(31) }), NOW);
    assert.equal(noVerified.code, "mismatch");
    // Mismatched signed accounts/fee vs stored terms: mismatch.
    const wrongAccounts = await store.applyAllowance(
      allowanceFor(w, { action: "commit", accounts: 9, txSignature: earnSig(31) }),
      NOW,
      { waivedFeeLamports: 367_200 },
    );
    assert.equal(wrongAccounts.code, "mismatch");
    const wrongFee = await store.applyAllowance(
      allowanceFor(w, { action: "commit", feeLamports: 407_999, txSignature: earnSig(31) }),
      NOW,
      { waivedFeeLamports: 407_999 },
    );
    assert.equal(wrongFee.code, "mismatch");
    // Measured waived above stored fee / above cap: mismatch.
    const overStored = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(31) }), NOW, {
      waivedFeeLamports: 408_001,
    });
    assert.equal(overStored.code, "mismatch");
    // Another reservation id cannot settle this hold.
    const other = await store.applyAllowance(
      allowanceFor(w, { action: "commit", reservationId: "reservation-9999", txSignature: earnSig(31) }),
      NOW,
      { waivedFeeLamports: 408_000 },
    );
    assert.equal(other.code, "mismatch");
    // Exact stored terms + measured waived at cap boundary settles.
    const ok = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(31) }), NOW, {
      waivedFeeLamports: 408_000,
    });
    assert.equal(ok.code, "committed");
    const again = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(31) }), NOW, {
      waivedFeeLamports: 408_000,
    });
    assert.equal(again.code, "already_committed_same");
    const differentTx = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(32) }), NOW, {
      waivedFeeLamports: 408_000,
    });
    assert.equal(differentTx.code, "used");
  });

  it("commit from absent never settles the month", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    const commit = await store.applyAllowance(allowanceFor(w, { action: "commit", txSignature: earnSig(33) }), NOW, {
      waivedFeeLamports: 408_000,
    });
    assert.equal(commit.code, "not_found");
    assert.equal((await store.applyAllowance(allowanceFor(w), NOW)).waiveFee, true);
  });

  it("pending commit holds the month: no second reserve, no release, settle retry commits", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    await store.applyAllowance(allowanceFor(w), NOW);
    const commitReq = allowanceFor(w, { action: "commit", txSignature: earnSig(34) });
    assert.equal((await store.markPendingCommit(commitReq, NOW)).code, "pending_commit");
    // Idempotent same reservation + tx; different tx mismatches.
    assert.equal((await store.markPendingCommit(commitReq, NOW)).code, "pending_commit");
    const otherTx = allowanceFor(w, { action: "commit", txSignature: earnSig(35) });
    assert.equal((await store.markPendingCommit(otherTx, NOW)).code, "mismatch");
    // Even after the original reservation would have expired, pending
    // holds: a fresh reserve gets no waiver and release cannot free it.
    const later = NOW + 60 * 60_000;
    const second = await store.applyAllowance(
      allowanceFor(w, { reservationId: "reservation-0002", expiresAtMs: later + 10 * 60_000 }),
      later,
    );
    assert.equal(second.code, "pending_commit");
    assert.equal(second.waiveFee, false);
    const release = await store.applyAllowance(
      allowanceFor(w, { action: "release", expiresAtMs: later + 5 * 60_000 }),
      later,
    );
    assert.equal(release.code, "pending_commit");
    // Settle retry with fresh signed intent + measured waived commits.
    const retry = allowanceFor(w, { action: "commit", txSignature: earnSig(34), expiresAtMs: later + 5 * 60_000 });
    assert.equal((await store.applyAllowance(retry, later, { waivedFeeLamports: 400_000 })).code, "committed");
    const after = await store.applyAllowance(
      allowanceFor(w, { reservationId: "reservation-0003", expiresAtMs: later + 10 * 60_000 }),
      later,
    );
    assert.equal(after.code, "used");
  });

  it("pending claim persists, is signature-bound, and clears on earn", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    const attacker = makeWallet();
    const unsigned = { wallet: w.wallet, txSignature: earnSig(7), kind: "reclaim" as const, expiresAtMs: NOW + 5 * 60_000 };
    const message = bronzeClaimMessage({
      proof: { wallet: w.wallet, signature: earnSig(7), kind: "reclaim", network: "mainnet", feeLamports: 1, verifiedAtMs: NOW },
      expiresAtMs: unsigned.expiresAtMs,
    });
    const forged = await store.recordPendingClaim({ ...unsigned, signature: attacker.sign(message) }, NOW);
    assert.equal(forged.code, "invalid");
    assert.equal(await store.readPendingClaim(w.wallet, earnSig(7)), null);
    const recorded = await store.recordPendingClaim({ ...unsigned, signature: w.sign(message) }, NOW);
    assert.equal(recorded.code, "pending_claim");
    assert.equal((await store.readPendingClaim(w.wallet, earnSig(7)))?.kind, "reclaim");
    assert.equal((await store.claim(claimFor(w), NOW)).code, "earned");
    assert.equal(await store.readPendingClaim(w.wallet, earnSig(7)), null);
  });

  it("held reservation and landed-mismatch consume never free a second waiver", async () => {
    const store = new MemoryBronzeBadgeStore();
    const w = makeWallet();
    await store.claim(claimFor(w), NOW);
    await store.applyAllowance(allowanceFor(w), NOW); // 10 accounts, 408_000 fee
    // Pre-broadcast hold: month held past reservation expiry, no re-reserve.
    const hold = await store.applyAllowance(allowanceFor(w, { action: "hold" }), NOW);
    assert.equal(hold.code, "pending_commit");
    assert.equal(hold.waiveFee, false);
    const later = NOW + 60 * 60_000;
    const second = await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0002", expiresAtMs: later + 10 * 60_000 }), later);
    assert.equal(second.code, "pending_commit");
    assert.equal(second.waiveFee, false);
    // Landed fee-free close drifted over the reserved fee (rent topped
    // up after reserve): month settles used with landed terms.
    const consumed = await store.applyAllowance(
      allowanceFor(w, { action: "commit", txSignature: earnSig(51), expiresAtMs: later + 5 * 60_000 }),
      later,
      { waivedFeeLamports: 450_000, landedAccounts: 10 },
    );
    assert.equal(consumed.code, "committed");
    // Release after landing cannot reopen the month.
    const release = await store.applyAllowance(allowanceFor(w, { action: "release", expiresAtMs: later + 5 * 60_000 }), later);
    assert.equal(release.code, "already_committed_same");
    const third = await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0003", expiresAtMs: later + 10 * 60_000 }), later);
    assert.equal(third.code, "used");
    assert.equal(third.waiveFee, false);
    // Hold naming a previous month is invalid server-side.
    const prevMonth = allowanceMonth(NOW - 40 * 24 * 60 * 60_000);
    assert.equal(
      validateAllowanceRequest(allowanceFor(w, { action: "hold", month: prevMonth }), NOW),
      "invalid",
    );

    // Over-cap landed close holds the month pending, never releasable.
    const store2 = new MemoryBronzeBadgeStore();
    const w2 = makeWallet();
    await store2.claim(claimFor(w2), NOW);
    await store2.applyAllowance(allowanceFor(w2), NOW);
    const overCap = await store2.applyAllowance(
      allowanceFor(w2, { action: "commit", txSignature: earnSig(52) }),
      NOW,
      { waivedFeeLamports: 600_000, landedAccounts: 10 },
    );
    assert.equal(overCap.code, "pending_commit");
    assert.equal((await store2.applyAllowance(allowanceFor(w2, { action: "release" }), NOW)).code, "pending_commit");
    const reReserve = await store2.applyAllowance(allowanceFor(w2, { reservationId: "reservation-0009" }), NOW);
    assert.equal(reReserve.code, "pending_commit");
    assert.equal(reReserve.waiveFee, false);

    // Held state serialises round-trip.
    const held = {
      kind: "held" as const,
      reservationId: "reservation-0001",
      wallet: w.wallet,
      accounts: 10,
      feeLamports: 408_000,
      heldSinceMs: NOW,
    };
    assert.deepEqual(parseAllowanceState(serializeAllowanceState(held)), held);
  });

  it("pending/committed allowance states serialise round-trip, garbage is null", () => {
    const w = makeWallet();
    const pending = {
      kind: "pending" as const,
      reservationId: "reservation-0001",
      wallet: w.wallet,
      txSignature: earnSig(41),
      accounts: 3,
      feeLamports: 122_400,
      pendingSinceMs: NOW,
    };
    assert.deepEqual(parseAllowanceState(serializeAllowanceState(pending)), pending);
    const committed = {
      kind: "committed" as const,
      reservationId: "reservation-0001",
      wallet: w.wallet,
      txSignature: earnSig(41),
      committedAtMs: NOW,
      accounts: 3,
      feeLamports: 122_400,
      waivedFeeLamports: 122_400,
    };
    assert.deepEqual(parseAllowanceState(serializeAllowanceState(committed)), committed);
    assert.equal(parseAllowanceState(serializeAllowanceState({ ...committed, waivedFeeLamports: 122_401 })), null);
    assert.equal(parseAllowanceState("c|reservation-0001|garbage"), null);
    const pc = { wallet: w.wallet, txSignature: earnSig(42), kind: "swap" as const, recordedAtMs: NOW };
    assert.deepEqual(parsePendingClaim(serializePendingClaim(pc)), pc);
    assert.equal(parsePendingClaim("pc|garbage"), null);
  });
});

describe("Bronze store gating and Redis shape", () => {
  it("flag off means gated_off for claim and allowance, no badge read", async () => {
    const store = createBronzeBadgeStore({});
    const w = makeWallet();
    assert.equal(store.backend, "unavailable");
    assert.equal((await store.claim(claimFor(w), NOW)).code, "gated_off");
    assert.equal((await store.applyAllowance(allowanceFor(w), NOW)).code, "gated_off");
    assert.equal(await store.readBadge(w.wallet), null);
  });

  it("flag on in production without Redis is unavailable, never memory", async () => {
    const store = createBronzeBadgeStore({ SOLOMON_PASS_BRONZE_BADGE: "1", NODE_ENV: "production" });
    assert.equal(store.backend, "unavailable");
    const w = makeWallet();
    assert.equal((await store.claim(claimFor(w), NOW)).code, "unavailable");
  });

  it("Redis claim honours only a stored record belonging to this wallet", async () => {
    const w = makeWallet();
    const other = makeWallet();
    const lyingRedis = {
      eval: async () => ["earned", serializeBadgeRecord({
        wallet: other.wallet,
        earnSignature: earnSig(7),
        earnKind: "reclaim" as const,
        feeLamports: 40_800,
        earnedAtMs: NOW,
      })],
      get: async () => null,
    };
    const store = new RedisBronzeBadgeStore(lyingRedis);
    const decision = await store.claim(claimFor(w), NOW);
    assert.equal(decision.code, "unavailable");
    assert.equal(decision.badge, false);
  });

  it("Redis allowance waiver requires the stored state to be this reservation", async () => {
    const w = makeWallet();
    const lyingRedis = {
      eval: async () => ["reserved", `r|reservation-9999|${w.wallet}|${NOW + 60_000}|408000|10`],
      get: async () => null,
    };
    const store = new RedisBronzeBadgeStore(lyingRedis);
    const decision = await store.applyAllowance(allowanceFor(w), NOW);
    assert.equal(decision.code, "unavailable");
    assert.equal(decision.waiveFee, false);
  });

  it("Redis errors fail closed: no badge, normal fee, reclaim unblocked", async () => {
    const w = makeWallet();
    const brokenRedis = {
      eval: async () => { throw new Error("redis down"); },
      get: async () => { throw new Error("redis down"); },
    };
    const store = new RedisBronzeBadgeStore(brokenRedis);
    assert.equal((await store.claim(claimFor(w), NOW)).code, "unavailable");
    const allowance = await store.applyAllowance(allowanceFor(w), NOW);
    assert.equal(allowance.code, "unavailable");
    assert.equal(allowance.blockReclaim, false);
    assert.equal(await store.readBadge(w.wallet), null);
  });

  it("Lua scripts check badge/consumption atomically and fail closed on garbage", () => {
    assert.match(BRONZE_CLAIM_LUA, /earn_signature_replayed/);
    assert.match(BRONZE_CLAIM_LUA, /already_earned_same/);
    assert.match(BRONZE_ALLOWANCE_LUA, /no_badge/);
    assert.match(BRONZE_ALLOWANCE_LUA, /unavailable/);
    assert.match(BRONZE_ALLOWANCE_LUA, /pending_commit/);
    assert.match(BRONZE_ALLOWANCE_LUA, /waived > sfee/);
    assert.match(BRONZE_ALLOWANCE_LUA, /saccts ~= accounts/);
    assert.match(BRONZE_ALLOWANCE_LUA, /action == "hold"/);
    assert.match(BRONZE_ALLOWANCE_LUA, /landedOk/);
    assert.match(BRONZE_ALLOWANCE_LUA, /isInt\(waived\)/);
    // No mint/NFT machinery anywhere in the Bronze path.
    assert.doesNotMatch(BRONZE_CLAIM_LUA + BRONZE_ALLOWANCE_LUA, /mint/i);
  });
});
