// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Regression tests for the audit H3 residuals (evening re-audit 2026-12-09):
 *  1. a pre-funded, uninitialized stake account initialized with someone else as withdrawer;
 *  2. other SOL-holding accounts outside the cap: System nonce withdrawals and Vote program withdrawals.
 * Each attack must be blocked (danger) or counted toward the cap on mainnet; normal use must pass.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { Authorized, Keypair, Lockup, PublicKey, StakeProgram, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction, VoteAuthorizationLayout, VoteProgram, type AccountInfo } from "@solana/web3.js";
import { betaCheck } from "../src/shared/networks.ts";
import { summarizeTx } from "../src/shared/summary.ts";
import { decodeTxRisks, STAKE_PROGRAM_ID } from "../src/shared/tx-risk.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const me = Keypair.generate();
const ME = me.publicKey.toBase58();
const attacker = Keypair.generate().publicKey;

function legacyBytes(...ixs: TransactionInstruction[]): Uint8Array {
  const tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(...ixs);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}
function risksOf(ixs: TransactionInstruction[]) {
  return decodeTxRisks(VersionedTransaction.deserialize(legacyBytes(...ixs)), me.publicKey);
}
const dangerKinds = (ixs: TransactionInstruction[]) => risksOf(ixs).filter((r) => r.level === "danger").map((r) => r.kind);

type Acct = { lamports: number; owner: PublicKey; data: Uint8Array };
function fakeRpc(pre: Map<string, Acct>, post: Map<string, Acct | null>) {
  const info = (a: Acct): AccountInfo<Buffer> => ({ lamports: a.lamports, owner: a.owner, data: Buffer.from(a.data), executable: false, rentEpoch: 0 });
  return {
    getAddressLookupTable: async () => ({ context: { slot: 1 }, value: null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => (pre.has(k.toBase58()) ? info(pre.get(k.toBase58())!) : null)),
    getFeeForMessage: async () => ({ context: { slot: 1 }, value: 5_000 }),
    simulateTransaction: async (_tx: unknown, config: { accounts: { addresses: string[] } }) => ({
      context: { slot: 1 },
      value: {
        err: null,
        logs: [],
        unitsConsumed: 1_000,
        accounts: config.accounts.addresses.map((addr) => {
          const a = post.has(addr) ? post.get(addr)! : (pre.get(addr) ?? null);
          return a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [Buffer.from(a.data).toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null;
        }),
      },
    }),
  } as unknown as Parameters<typeof summarizeTx>[0];
}

const SIGNER_SOL: Acct = { lamports: 10_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() };
const signerAfter = (d: number): Acct => ({ ...SIGNER_SOL, lamports: SIGNER_SOL.lamports + d });
const STAKE_OWNER = new PublicKey(STAKE_PROGRAM_ID);

function stakeData(tag: number, staker = PublicKey.default, withdrawer = PublicKey.default): Uint8Array {
  const d = Buffer.alloc(200);
  d.writeUInt32LE(tag, 0);
  if (tag) {
    d.writeBigUInt64LE(2_282_880n, 4);
    staker.toBuffer().copy(d, 12);
    withdrawer.toBuffer().copy(d, 44);
  }
  return new Uint8Array(d);
}
function nonceData(authority: PublicKey): Uint8Array {
  const d = Buffer.alloc(80);
  d.writeUInt32LE(1, 0);
  d.writeUInt32LE(1, 4);
  authority.toBuffer().copy(d, 8);
  return new Uint8Array(d);
}
const opaque = (account: PublicKey) =>
  new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [{ pubkey: account, isSigner: false, isWritable: true }, { pubkey: me.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([7]) });

describe("H3 residual 1: pre-funded uninitialized stake account", () => {
  it("attack: Initialize with a foreign withdrawer is danger even when this transaction does not fund it", () => {
    const stake = Keypair.generate().publicKey;
    const ixs = [StakeProgram.initialize({ stakePubkey: stake, authorized: new Authorized(me.publicKey, attacker), lockup: new Lockup(0, 0, PublicKey.default) })];
    assert.deepEqual(dangerKinds(ixs), ["stake-authority"]);
  });

  it("normal: Initialize with yourself as withdrawer passes", () => {
    const stake = Keypair.generate().publicKey;
    const ixs = [StakeProgram.initialize({ stakePubkey: stake, authorized: new Authorized(me.publicKey, me.publicKey), lockup: new Lockup(0, 0, PublicKey.default) })];
    assert.deepEqual(dangerKinds(ixs), []);
  });

  it("attack (CPI): an uninitialized stake account holding SOL ends up withdrawable by someone else", async () => {
    const stake = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [stake.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(0) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [stake.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(1, attacker, attacker) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(stake)), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.kind === "stake-authority" && r.level === "danger"));
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 3);
    const b = betaCheck(s, "mainnet");
    assert.ok(b.blocked.length > 0);
    assert.equal(b.overCap, true);
  });
});

describe("H3 residual 2: nonce and vote accounts", () => {
  it("attack: WithdrawNonceAccount to someone else is danger; to yourself passes", () => {
    const nonce = Keypair.generate().publicKey;
    const bad = SystemProgram.nonceWithdraw({ noncePubkey: nonce, authorizedPubkey: me.publicKey, toPubkey: attacker, lamports: 2_000_000_000 });
    assert.deepEqual(dangerKinds([bad]), ["nonce-withdraw"]);
    const ok = SystemProgram.nonceWithdraw({ noncePubkey: nonce, authorizedPubkey: me.publicKey, toPubkey: me.publicKey, lamports: 2_000_000_000 });
    assert.deepEqual(dangerKinds([ok]), []);
  });

  it("attack: funding a nonce account someone else controls is danger; your own passes", () => {
    const nonce = Keypair.generate().publicKey;
    const bad = SystemProgram.createNonceAccount({ fromPubkey: me.publicKey, noncePubkey: nonce, authorizedPubkey: attacker, lamports: 1_500_000 }).instructions;
    assert.deepEqual(dangerKinds(bad), ["nonce-authority"]);
    const ok = SystemProgram.createNonceAccount({ fromPubkey: me.publicKey, noncePubkey: nonce, authorizedPubkey: me.publicKey, lamports: 1_500_000 }).instructions;
    assert.deepEqual(dangerKinds(ok), []);
  });

  it("attack (CPI): SOL leaving a nonce account you control counts toward the cap", async () => {
    const nonce = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [nonce.toBase58(), { lamports: 2_000_000_000, owner: SystemProgram.programId, data: nonceData(me.publicKey) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [nonce.toBase58(), null]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(nonce)), me.publicKey, "mainnet");
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 2);
    assert.equal(betaCheck(s, "mainnet").overCap, true);
  });

  it("normal: withdrawing a nonce account back to your own wallet does not count as leaving", async () => {
    const nonce = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [nonce.toBase58(), { lamports: 2_000_000_000, owner: SystemProgram.programId, data: nonceData(me.publicKey) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(2_000_000_000 - 5_000)], [nonce.toBase58(), null]]);
    const ix = SystemProgram.nonceWithdraw({ noncePubkey: nonce, authorizedPubkey: me.publicKey, toPubkey: me.publicKey, lamports: 2_000_000_000 });
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(ix), me.publicKey, "mainnet");
    const b = betaCheck(s, "mainnet");
    assert.equal(b.overCap, false);
    assert.equal(b.blocked.length, 0);
  });

  it("attack: Vote Withdraw to someone else and Vote Authorize to someone else are danger", () => {
    const vote = Keypair.generate().publicKey;
    const w = VoteProgram.withdraw({ votePubkey: vote, authorizedWithdrawerPubkey: me.publicKey, lamports: 1_000_000_000, toPubkey: attacker }).instructions;
    assert.deepEqual(dangerKinds(w), ["vote-withdraw"]);
    const a = VoteProgram.authorize({ votePubkey: vote, authorizedPubkey: me.publicKey, newAuthorizedPubkey: attacker, voteAuthorizationType: VoteAuthorizationLayout.Withdrawer }).instructions;
    assert.deepEqual(dangerKinds(a), ["vote-authority"]);
    const ok = VoteProgram.withdraw({ votePubkey: vote, authorizedWithdrawerPubkey: me.publicKey, lamports: 1_000_000_000, toPubkey: me.publicKey }).instructions;
    assert.deepEqual(dangerKinds(ok), []);
  });
});
