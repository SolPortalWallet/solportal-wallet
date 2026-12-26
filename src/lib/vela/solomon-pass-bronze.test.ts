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
  parseBadgeRecord,
  serializeBadgeRecord,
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
      allowanceFor(w, { action: "commit", accounts: undefined, feeLamports: undefined, expiresAtMs: undefined, txSignature: earnSig(21) }),
      NOW,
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
      allowanceFor(w, { action: "release", accounts: undefined, feeLamports: undefined, expiresAtMs: undefined }),
      NOW,
    );
    assert.equal(release.code, "released");
    assert.equal((await store.applyAllowance(allowanceFor(w, { reservationId: "reservation-0002" }), NOW)).waiveFee, true);
    await store.applyAllowance(
      allowanceFor(w, { action: "commit", reservationId: "reservation-0002", accounts: undefined, feeLamports: undefined, expiresAtMs: undefined }),
      NOW,
    );
    const uncommit = await store.applyAllowance(
      allowanceFor(w, { action: "release", reservationId: "reservation-0002", accounts: undefined, feeLamports: undefined, expiresAtMs: undefined }),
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
    await store.applyAllowance(
      allowanceFor(w, { action: "commit", accounts: undefined, feeLamports: undefined, expiresAtMs: undefined }),
      NOW,
    );
    const january = Date.UTC(2027, 0, 1, 0, 0, 1);
    const next = allowanceFor(w, {
      month: allowanceMonth(january),
      reservationId: "reservation-jan1",
      expiresAtMs: january + 10 * 60_000,
    });
    assert.equal((await store.applyAllowance(next, january)).code, "reserved");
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
    // No mint/NFT machinery anywhere in the Bronze path.
    assert.doesNotMatch(BRONZE_CLAIM_LUA + BRONZE_ALLOWANCE_LUA, /mint/i);
  });
});
