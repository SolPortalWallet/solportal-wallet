// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit fixes, Dec 11 2026 (fail closed):
 *  1. a missing signer post-state (or a short simulation answer) is refused, never read as "no change";
 *  2. stake netting: only a stake account the wallet alone controls may offset SOL leaving another
 *     stake / nonce account; a new stake account with a foreign lockup custodian is danger;
 *  3. SOL leaving vote accounts, seed-derived (TransferWithSeed) accounts or unused nonce accounts
 *     through CPI must come back to the wallet, else danger;
 *  4. transactions calling programs SolPortal doesn't know need an explicit acknowledgement on mainnet.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction, type AccountInfo } from "@solana/web3.js";
import { betaCheck, KNOWN_PROGRAMS, unknownProgramsOf } from "../src/shared/networks.ts";
import { SIGNER_POST_MISSING_MESSAGE, SIM_ACCOUNTS_MISSING_MESSAGE, summarizeTx, UNMODELED_OUTFLOW_MESSAGE } from "../src/shared/summary.ts";
import { decodeTxRisks, parseVoteWithdrawer, STAKE_PROGRAM_ID, stakeFullyMine, stakeStateRisks, VOTE_PROGRAM_ID } from "../src/shared/tx-risk.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const me = Keypair.generate();
const ME = me.publicKey.toBase58();
const attacker = Keypair.generate().publicKey;
const ATT = attacker.toBase58();

function legacyBytes(...ixs: TransactionInstruction[]): Uint8Array {
  const tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(...ixs);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

type Acct = { lamports: number; owner: PublicKey; data: Uint8Array };
function fakeRpc(pre: Map<string, Acct>, post: Map<string, Acct | null>, opts: { dropLast?: boolean } = {}) {
  const info = (a: Acct): AccountInfo<Buffer> => ({ lamports: a.lamports, owner: a.owner, data: Buffer.from(a.data), executable: false, rentEpoch: 0 });
  return {
    getAddressLookupTable: async () => ({ context: { slot: 1 }, value: null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => (pre.has(k.toBase58()) ? info(pre.get(k.toBase58())!) : null)),
    getFeeForMessage: async () => ({ context: { slot: 1 }, value: 5_000 }),
    simulateTransaction: async (_tx: unknown, config: { accounts: { addresses: string[] } }) => {
      const accounts = config.accounts.addresses.map((addr) => {
        const a = post.has(addr) ? post.get(addr)! : (pre.get(addr) ?? null);
        return a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [Buffer.from(a.data).toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null;
      });
      return { context: { slot: 1 }, value: { err: null, logs: [], unitsConsumed: 1_000, accounts: opts.dropLast ? accounts.slice(0, -1) : accounts } };
    },
  } as unknown as Parameters<typeof summarizeTx>[0];
}

const SIGNER_SOL: Acct = { lamports: 10_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() };
const signerAfter = (d: number): Acct => ({ ...SIGNER_SOL, lamports: SIGNER_SOL.lamports + d });
const STAKE_OWNER = new PublicKey(STAKE_PROGRAM_ID);
const VOTE_OWNER = new PublicKey(VOTE_PROGRAM_ID);

function stakeData(tag: number, staker = PublicKey.default, withdrawer = PublicKey.default, custodian = PublicKey.default): Uint8Array {
  const d = Buffer.alloc(200);
  d.writeUInt32LE(tag, 0);
  if (tag) {
    d.writeBigUInt64LE(2_282_880n, 4);
    staker.toBuffer().copy(d, 12);
    withdrawer.toBuffer().copy(d, 44);
    custodian.toBuffer().copy(d, 92);
  }
  return new Uint8Array(d);
}
function voteData(withdrawer: PublicKey, tag = 2): Uint8Array {
  const d = Buffer.alloc(3762);
  d.writeUInt32LE(tag, 0);
  Keypair.generate().publicKey.toBuffer().copy(d, 4);
  withdrawer.toBuffer().copy(d, 36);
  return new Uint8Array(d);
}
function nonceData(state: 0 | 1, authority = PublicKey.default): Uint8Array {
  const d = Buffer.alloc(80);
  d.writeUInt32LE(1, 0);
  d.writeUInt32LE(state, 4);
  if (state) authority.toBuffer().copy(d, 8);
  return new Uint8Array(d);
}
const OPAQUE_PROGRAM = Keypair.generate().publicKey;
const opaque = (...accounts: PublicKey[]) =>
  new TransactionInstruction({
    programId: OPAQUE_PROGRAM,
    keys: [...accounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), { pubkey: me.publicKey, isSigner: true, isWritable: true }],
    data: Buffer.from([7]),
  });
const dangerKinds = (risks: { level: string; kind: string }[]) => risks.filter((r) => r.level === "danger").map((r) => r.kind);

describe("Dec 11 #1: missing post-state fails closed", () => {
  it("signer post-state missing (null) is danger and blocks on mainnet (was: zero change)", async () => {
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL]]);
    const post = new Map<string, Acct | null>([[ME, null]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque()), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.level === "danger" && r.message === SIGNER_POST_MISSING_MESSAGE));
    assert.ok(s.simulation.ok && s.simulation.solDelta < -9);
    const b = betaCheck(s, "mainnet");
    assert.ok(b.blocked.length > 0);
    assert.ok(b.reason?.includes("Blocked for your safety"));
  });

  it("a simulation answer with fewer accounts than asked is danger", async () => {
    const other = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [other.toBase58(), { lamports: 1_000_000, owner: OPAQUE_PROGRAM, data: new Uint8Array(10) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)]]);
    const s = await summarizeTx(fakeRpc(pre, post, { dropLast: true }), legacyBytes(opaque(other)), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.message === SIM_ACCOUNTS_MISSING_MESSAGE));
    assert.ok(betaCheck(s, "mainnet").blocked.length > 0);
  });

  it("normal: signer post-state present passes", async () => {
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque()), me.publicKey, "mainnet");
    assert.deepEqual(dangerKinds(s.risks), []);
    assert.equal(betaCheck(s, "mainnet").blocked.length, 0);
  });
});

describe("Dec 11 #2: stake netting", () => {
  const debitA = () => {
    const a = Keypair.generate().publicKey;
    return {
      a,
      pre: [a.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(1, me.publicKey, me.publicKey) }] as [string, Acct],
      post: [a.toBase58(), null] as [string, null],
    };
  };

  it("attack: a new stake account with a foreign staker can't offset SOL leaving your stake account", async () => {
    const { a, pre: pa, post: qa } = debitA();
    const b = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], pa]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], qa, [b.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(1, attacker, me.publicKey) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(a, b)), me.publicKey, "mainnet");
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 3);
    assert.equal(betaCheck(s, "mainnet").overCap, true);
  });

  it("attack: a new stake account with a foreign lockup custodian is danger and doesn't offset", async () => {
    const { a, pre: pa, post: qa } = debitA();
    const b = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], pa]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], qa, [b.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(1, me.publicKey, me.publicKey, attacker) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(a, b)), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.level === "danger" && r.kind === "stake-lockup" && r.to === ATT));
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 3);
    assert.ok(betaCheck(s, "mainnet").blocked.length > 0);
  });

  it("attack: initializing your own pre-funded uninitialized stake account can't offset a debit elsewhere", async () => {
    const { a, pre: pa, post: qa } = debitA();
    const c = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], pa, [c.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(0) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], qa, [c.toBase58(), { lamports: 3_000_000_000, owner: STAKE_OWNER, data: stakeData(1, me.publicKey, me.publicKey) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(a, c)), me.publicKey, "mainnet");
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 3);
    assert.equal(betaCheck(s, "mainnet").overCap, true);
  });

  it("normal: splitting into a new stake account you fully control nets out", async () => {
    const { a, pre: pa } = debitA();
    const b = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], pa]);
    const post = new Map<string, Acct | null>([
      [ME, signerAfter(-5_000)],
      [a.toBase58(), { lamports: 1_000_000_000, owner: STAKE_OWNER, data: stakeData(1, me.publicKey, me.publicKey) }],
      [b.toBase58(), { lamports: 2_000_000_000, owner: STAKE_OWNER, data: stakeData(1, me.publicKey, me.publicKey) }],
    ]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(a, b)), me.publicKey, "mainnet");
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol === 0);
    const c = betaCheck(s, "mainnet");
    assert.equal(c.overCap, false);
    assert.equal(c.blocked.length, 0);
  });

  it("stakeStateRisks flags a new stake account with a foreign custodian; stakeFullyMine needs both authorities", () => {
    const acct = Keypair.generate().publicKey.toBase58();
    const def = PublicKey.default.toBase58();
    assert.deepEqual(dangerKinds(stakeStateRisks(acct, null, { staker: ME, withdrawer: ME, custodian: ATT }, ME)), ["stake-lockup"]);
    assert.deepEqual(stakeStateRisks(acct, null, { staker: ME, withdrawer: ME, custodian: def }, ME), []);
    assert.equal(stakeFullyMine({ staker: ME, withdrawer: ME, custodian: def }, ME), true);
    assert.equal(stakeFullyMine({ staker: ATT, withdrawer: ME, custodian: def }, ME), false);
    assert.equal(stakeFullyMine({ staker: ME, withdrawer: ME, custodian: ATT }, ME), false);
  });
});

describe("Dec 11 #3: CPI vote / TransferWithSeed / unused nonce", () => {
  it("attack (CPI): SOL leaving a vote account you withdraw from, to someone else, is danger", async () => {
    const vote = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [vote.toBase58(), { lamports: 2_000_000_000, owner: VOTE_OWNER, data: voteData(me.publicKey) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [vote.toBase58(), { lamports: 30_000_000, owner: VOTE_OWNER, data: voteData(me.publicKey) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(vote)), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.kind === "unmodeled-outflow" && r.message === UNMODELED_OUTFLOW_MESSAGE));
    assert.ok(betaCheck(s, "mainnet").blocked.length > 0);
  });

  it("normal: withdrawing a vote account back to your own wallet passes", async () => {
    const vote = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [vote.toBase58(), { lamports: 2_000_000_000, owner: VOTE_OWNER, data: voteData(me.publicKey) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(1_970_000_000 - 5_000)], [vote.toBase58(), { lamports: 30_000_000, owner: VOTE_OWNER, data: voteData(me.publicKey) }]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(vote)), me.publicKey, "mainnet");
    assert.deepEqual(dangerKinds(s.risks), []);
    const b = betaCheck(s, "mainnet");
    assert.equal(b.blocked.length, 0);
    assert.equal(b.overCap, false);
  });

  it("someone else's vote account losing SOL is not yours; an old unreadable vote layout counts as yours", async () => {
    assert.equal(parseVoteWithdrawer(voteData(attacker)), ATT);
    assert.equal(parseVoteWithdrawer(voteData(attacker, 0)), null);
    const vote = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [vote.toBase58(), { lamports: 2_000_000_000, owner: VOTE_OWNER, data: voteData(attacker, 0) }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [vote.toBase58(), null]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(vote)), me.publicKey, "mainnet");
    assert.ok(dangerKinds(s.risks).includes("unmodeled-outflow"));
  });

  it("attack (CPI): SOL leaving a non-signing System account (seed-derived) to someone else is danger", async () => {
    const derived = await PublicKey.createWithSeed(me.publicKey, "vault", SystemProgram.programId);
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [derived.toBase58(), { lamports: 4_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [derived.toBase58(), null]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(derived)), me.publicKey, "mainnet");
    assert.ok(dangerKinds(s.risks).includes("unmodeled-outflow"));
    assert.ok(betaCheck(s, "mainnet").blocked.length > 0);
  });

  it("normal: a program's System vault paying you back passes; an account only receiving SOL passes", async () => {
    const vault = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [vault.toBase58(), { lamports: 1_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() }], [recipient.toBase58(), { lamports: 5_000_000, owner: SystemProgram.programId, data: new Uint8Array() }]]);
    const post = new Map<string, Acct | null>([
      [ME, signerAfter(900_000_000 - 5_000)],
      [vault.toBase58(), { lamports: 0, owner: SystemProgram.programId, data: new Uint8Array() }],
      [recipient.toBase58(), { lamports: 105_000_000, owner: SystemProgram.programId, data: new Uint8Array() }],
    ]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque(vault, recipient)), me.publicKey, "mainnet");
    // 1 SOL left the vault, 0.9 reached the wallet: 0.1 went elsewhere, so this one is refused...
    assert.ok(dangerKinds(s.risks).includes("unmodeled-outflow"));
    // ...while a full refund to the wallet passes.
    const post2 = new Map(post);
    post2.set(ME, signerAfter(1_000_000_000 - 5_000));
    post2.set(recipient.toBase58(), { lamports: 5_000_000, owner: SystemProgram.programId, data: new Uint8Array() });
    const s2 = await summarizeTx(fakeRpc(pre, post2), legacyBytes(opaque(vault, recipient)), me.publicKey, "mainnet");
    assert.deepEqual(dangerKinds(s2.risks), []);
  });

  it("attack: a decoded TransferWithSeed out of an account derived from your wallet is danger; to yourself it is not", async () => {
    const derived = await PublicKey.createWithSeed(me.publicKey, "vault", SystemProgram.programId);
    const ix = (to: PublicKey) => SystemProgram.transfer({ fromPubkey: derived, basePubkey: me.publicKey, toPubkey: to, lamports: 1_000_000_000, seed: "vault", programId: SystemProgram.programId });
    const risks = (to: PublicKey) => decodeTxRisks(VersionedTransaction.deserialize(legacyBytes(ix(to))), me.publicKey);
    assert.deepEqual(dangerKinds(risks(attacker)), ["unmodeled-outflow"]);
    assert.deepEqual(dangerKinds(risks(me.publicKey)), []);
  });

  it("attack (CPI): an unused nonce account initialized for someone else, or drained, is danger", async () => {
    const nonce = Keypair.generate().publicKey;
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [nonce.toBase58(), { lamports: 1_500_000_000, owner: SystemProgram.programId, data: nonceData(0) }]]);
    const taken = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [nonce.toBase58(), { lamports: 1_500_000_000, owner: SystemProgram.programId, data: nonceData(1, attacker) }]]);
    const s = await summarizeTx(fakeRpc(pre, taken), legacyBytes(opaque(nonce)), me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.level === "danger" && r.kind === "nonce-authority" && r.to === ATT));
    const drained = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [nonce.toBase58(), null]]);
    const s2 = await summarizeTx(fakeRpc(pre, drained), legacyBytes(opaque(nonce)), me.publicKey, "mainnet");
    assert.ok(dangerKinds(s2.risks).includes("unmodeled-outflow"));
    const mine = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [nonce.toBase58(), { lamports: 1_500_000_000, owner: SystemProgram.programId, data: nonceData(1, me.publicKey) }]]);
    const s3 = await summarizeTx(fakeRpc(pre, mine), legacyBytes(opaque(nonce)), me.publicKey, "mainnet");
    assert.deepEqual(dangerKinds(s3.risks), []);
  });
});

describe("Dec 11 #4: programs SolPortal doesn't know", () => {
  const base = { signerIsFeePayer: true, decodedOutSol: 0, numSignatures: 1, simulation: { ok: true as const, solDelta: -0.01, feeSol: 0.000005 } };
  it("mainnet: a successful simulation of an unknown program needs the acknowledgement (not a block); caps still apply", () => {
    const b = betaCheck({ ...base, programs: [OPAQUE_PROGRAM.toBase58(), "ComputeBudget111111111111111111111111111111"] }, "mainnet");
    assert.equal(b.needsProgramAck, true);
    assert.deepEqual(b.unknownPrograms, [OPAQUE_PROGRAM.toBase58()]);
    assert.equal(b.blocked.length, 0);
    const big = betaCheck({ ...base, programs: [OPAQUE_PROGRAM.toBase58()], simulation: { ok: true, solDelta: -2, feeSol: 0.000005 } }, "mainnet");
    assert.equal(big.overCap, true);
  });
  it("known programs only, devnet, or a failed simulation (already blocked or acked) don't add it", () => {
    assert.equal(betaCheck({ ...base, programs: [...KNOWN_PROGRAMS] }, "mainnet").needsProgramAck, false);
    assert.equal(betaCheck({ ...base, programs: [OPAQUE_PROGRAM.toBase58()] }, "devnet").needsProgramAck, false);
    const failed = betaCheck({ ...base, onlyDecodedTransfers: false, programs: [OPAQUE_PROGRAM.toBase58()], simulation: { ok: false } }, "mainnet");
    assert.equal(failed.needsProgramAck, false);
    assert.ok(failed.blocked.length > 0);
    assert.deepEqual(unknownProgramsOf(["Vote111111111111111111111111111111111111111"]), ["Vote111111111111111111111111111111111111111"]);
  });
  it("summarizeTx reports the top-level programs the check reads", async () => {
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)]]);
    const s = await summarizeTx(fakeRpc(pre, post), legacyBytes(opaque()), me.publicKey, "mainnet");
    const b = betaCheck(s, "mainnet");
    assert.equal(b.needsProgramAck, true);
    assert.equal(b.blocked.length, 0);
  });
});
