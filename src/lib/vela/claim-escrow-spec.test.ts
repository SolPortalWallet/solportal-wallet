// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { base58Encode } from "./crypto.ts";
import {
  ATA_PROGRAM,
  ATA_RENT_LAMPORTS,
  CLAIM_IX_LEN,
  CLOCK,
  DEVNET_USDC,
  EscrowErrorCode,
  MAINNET_USDC,
  MARKER_RENT_LAMPORTS,
  OPEN_IX_LEN,
  PROGRAM_ID,
  PROGRAM_ID_LABEL,
  RECLAIM_IX_LEN,
  RENT,
  STATE_RENT_LAMPORTS,
  SYSTEM_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  assertDevnetUsdcMint,
  buildClaimInstruction,
  buildOpenInstruction,
  buildReclaimInstruction,
  claimExpired,
  claimSecretHash,
  deriveClaimEscrow,
  minimumBalance,
  openExpiryAllowed,
} from "./claim-escrow-spec.ts";
import { isOnCurve, sha256 } from "./pda.ts";

const NOW = 1_700_000_000n;
const AMOUNT = 250_000n;

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function filled(byte: number): Uint8Array {
  return new Uint8Array(32).fill(byte);
}

describe("claim escrow spec", () => {
  it("locks the off-curve program id and the secret-hash vector", () => {
    const label = new TextEncoder().encode(PROGRAM_ID_LABEL);
    assert.deepEqual(sha256(label), new Uint8Array(createHash("sha256").update(label).digest()));
    assert.equal(hex(sha256(label)), hex(PROGRAM_ID));
    assert.equal(isOnCurve(PROGRAM_ID), false);
    const secret = filled(0x11);
    assert.equal(hex(claimSecretHash(secret)), "2174117ec1e98d8d0c3feb5248468e18de03016df47ba4af30838a99c193218d");
    assert.notEqual(hex(claimSecretHash(secret)), hex(sha256(secret)));
  });

  it("locks rent truncation and the known-address bytes", () => {
    assert.equal(minimumBalance(3_480, 2, 228), STATE_RENT_LAMPORTS);
    assert.equal(minimumBalance(3_480, 2, 16), MARKER_RENT_LAMPORTS);
    assert.equal(minimumBalance(3_480, 2, 165), ATA_RENT_LAMPORTS);
    assert.equal(STATE_RENT_LAMPORTS, 2_477_760);
    assert.equal(MARKER_RENT_LAMPORTS, 1_002_240);
    assert.equal(ATA_RENT_LAMPORTS, 2_039_280);
    assert.equal(hex(DEVNET_USDC), "3b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b7790608df002ea7");
    assert.equal(hex(MAINNET_USDC), "c6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0e47ca60203452f5d61");
    assert.equal(hex(TOKEN_PROGRAM), "06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9");
    assert.equal(hex(TOKEN_2022_PROGRAM), "06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc");
    assert.equal(hex(ATA_PROGRAM), "8c97258f4e2489f1bb3d1029148e0d830b5a1399daff1084048e7bd8dbe9f859");
    assert.equal(hex(CLOCK), "06a7d51718c774c928566398691d5eb68b5eb8a39b4b6d5c73555b2100000000");
    assert.equal(hex(RENT), "06a7d517192c5c51218cc94c3d4af17f58daee089ba1fd44e3dbd98a00000000");
    assert.equal(hex(SYSTEM_PROGRAM), "00".repeat(32));
    assert.throws(() => assertDevnetUsdcMint(MAINNET_USDC), /mainnet USDC/);
    assert.doesNotThrow(() => assertDevnetUsdcMint(DEVNET_USDC));
  });

  it("locks PDA bytes and bumps against the Rust host test", () => {
    const derived = deriveClaimEscrow(filled(0x11), filled(0x44));
    assert.equal(derived.stateBump, 255);
    assert.equal(derived.markerBump, 255);
    assert.equal(derived.vaultBump, 254);
    assert.equal(hex(derived.state), "5360e43ef14833291a1d687456cc7e2b8e2cb37130158a9aec94e99062b521ab");
    assert.equal(hex(derived.marker), "30272eb26d9f4788fccc3dee8035cf0f0b3ca0df5dc1728ccaebd6a7c001ebc5");
    assert.equal(hex(derived.vault), "0fb60b7432accf21450f07a277d4da869de669639d1cbfb8769e299a19e0aed5");
    assert.equal(hex(derived.source), "1229728faf3d5a8cde6e5f2683289b7290037d60f03dc2070732a88b2f7c3f2a");
    assert.equal(base58Encode(derived.state), "6cUXm1UwJngwK9hgBuHKqCxaMsHkHPWGCqFjmTeVn4NN");
    assert.equal(base58Encode(derived.marker), "4EyDusnvjTj2CTW7bWaQAAApH6zXPfdx6L6Ridx9sCJp");
    assert.equal(base58Encode(derived.vault), "24L7mn4kx9Fs7npHdZLB56ZXue8ng5XFXeHHedngWStk");
    assert.equal(base58Encode(derived.source), "2DtzhzMgtEa8wjJuBSVLrHt51y4yFQ91Ke1deN7wvLdo");
    const claimant = deriveClaimEscrow(filled(0x33), filled(0x44)).source;
    assert.equal(hex(claimant), "2d8f8cfa45b95d9ff87fc56f7fc86844d5ed7fb339dae6c8722ddce5154d4943");
    assert.equal(base58Encode(claimant), "44rJbWJAR64UBMCxq84dJgjRrwrGRUUkL2G5zjiNmZkv");
  });

  it("builds atomic open, claim, and reclaim shapes and keeps the secret off the open ix", () => {
    const depositor = filled(0x11);
    const payer = filled(0x22);
    const claimant = filled(0x33);
    const claimId = filled(0x44);
    const secret = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
    assert.equal(openExpiryAllowed(NOW, NOW + 59n), false);
    assert.equal(openExpiryAllowed(NOW, NOW + 60n), true);
    assert.equal(openExpiryAllowed(NOW, NOW + 30n * 24n * 60n * 60n), true);
    assert.equal(openExpiryAllowed(NOW, NOW + 30n * 24n * 60n * 60n + 1n), false);
    assert.equal(claimExpired(NOW + 59n, NOW + 60n), false);
    assert.equal(claimExpired(NOW + 60n, NOW + 60n), true);
    assert.throws(() => deriveClaimEscrow(depositor, new Uint8Array(32)), /claim id/);

    const open = buildOpenInstruction({ depositor, rentPayer: payer, claimId, secret, amount: AMOUNT, expiry: NOW + 3600n, now: NOW });
    assert.equal(open.data.length, OPEN_IX_LEN);
    assert.equal(open.data[0], 0);
    assert.equal(open.keys.length, 12);
    assert.equal(open.keys[0]?.isSigner, true);
    assert.equal(open.keys[1]?.isSigner, true);
    assert.equal(open.keys[5]?.isWritable, true);
    assert.deepEqual(open.data.subarray(33, 65), claimSecretHash(secret));
    assert.equal(Buffer.from(open.data).includes(Buffer.from(secret)), false);
    assert.throws(
      () => buildOpenInstruction({ depositor, rentPayer: payer, claimId, secret, amount: 0n, expiry: NOW + 3600n, now: NOW }),
      /amount/,
    );

    const claim = buildClaimInstruction({ actor: claimant, depositor, rentPayer: payer, claimId, secret });
    assert.equal(claim.data.length, CLAIM_IX_LEN);
    assert.equal(claim.data[0], 1);
    assert.deepEqual(claim.data.subarray(1), secret);
    assert.equal(claim.keys.length, 9);
    assert.equal(claim.keys[2]?.isWritable, false);
    assert.equal(claim.keys[6]?.isSigner, false);
    assert.equal(claim.keys[6]?.isWritable, true);
    assert.deepEqual(claim.keys[6]?.pubkey, payer);

    const reclaim = buildReclaimInstruction({ depositor, rentPayer: payer, claimId });
    assert.equal(reclaim.data.length, RECLAIM_IX_LEN);
    assert.equal(reclaim.data[0], 2);
    assert.deepEqual(reclaim.keys[0]?.pubkey, depositor);
    assert.deepEqual(reclaim.keys[4]?.pubkey, open.keys[2]?.pubkey);
    assert.equal(EscrowErrorCode.NotPrototype, 28);
    assert.equal(EscrowErrorCode.AlreadyUsed, 18);
    assert.equal(EscrowErrorCode.Expired, 9);
  });
});
