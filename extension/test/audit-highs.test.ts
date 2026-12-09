// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Regression tests for audit Highs 1-3 (AUDIT 2026-12-09):
 *  H1 site priority-fee drain, H2 40-account watch-list blind spot, H3 Stake program invisible.
 * Each finding has an attack case that must be blocked on mainnet and a normal case that must pass.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import {
  AddressLookupTableAccount,
  Authorized,
  ComputeBudgetProgram,
  Keypair,
  Lockup,
  PublicKey,
  StakeAuthorizationLayout,
  StakeProgram,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type AccountInfo,
} from "@solana/web3.js";
import { assertSitePriority, batchCap, betaCheck, capStatus, MAINNET_DAPP_CAP_SOL, sitePriorityRisk, WATCH_INCOMPLETE_MESSAGE } from "../src/shared/networks.ts";
import { computeBudgetOf, MAX_SIM_RUNS, SIM_WATCH_CHUNK, summarizeTx, TOKEN_PROGRAM } from "../src/shared/summary.ts";
import { decodeTxRisks, STAKE_PROGRAM_ID } from "../src/shared/tx-risk.ts";
import { SOL_MINT, valueSummaries } from "../src/shared/token-value.ts";
import { DAPP_PRIORITY_MAX_LAMPORTS, readComputeBudget } from "../../src/lib/vela/priority-fee.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const me = Keypair.generate();
const ME = me.publicKey.toBase58();
const attacker = Keypair.generate().publicKey;
const MINT = Keypair.generate().publicKey;

function legacyBytes(...ixs: TransactionInstruction[]): Uint8Array {
  const tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(...ixs);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

/* ---------------- fake RPC ---------------- */

type Acct = { lamports: number; owner: PublicKey; data: Uint8Array };

function tokenAccountData(owner: PublicKey, amount: bigint, mint = MINT): Uint8Array {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1; // initialized
  return new Uint8Array(d);
}

function mintData(decimals: number): Uint8Array {
  const d = Buffer.alloc(82);
  d[44] = decimals;
  d[45] = 1;
  return new Uint8Array(d);
}

function stakeAccountData(staker: PublicKey, withdrawer: PublicKey, custodian = PublicKey.default): Uint8Array {
  const d = Buffer.alloc(200);
  d.writeUInt32LE(2, 0); // Stake
  d.writeBigUInt64LE(2_282_880n, 4);
  staker.toBuffer().copy(d, 12);
  withdrawer.toBuffer().copy(d, 44);
  custodian.toBuffer().copy(d, 92);
  return new Uint8Array(d);
}

type Fake = {
  conn: Parameters<typeof summarizeTx>[0];
  simCalls: string[][];
};

function fakeRpc(pre: Map<string, Acct>, post: Map<string, Acct | null>, tables: AddressLookupTableAccount[] = []): Fake {
  const simCalls: string[][] = [];
  const info = (a: Acct): AccountInfo<Buffer> => ({ lamports: a.lamports, owner: a.owner, data: Buffer.from(a.data), executable: false, rentEpoch: 0 });
  const conn = {
    getAddressLookupTable: async (key: PublicKey) => ({ context: { slot: 1 }, value: tables.find((t) => t.key.equals(key)) ?? null }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => (pre.has(k.toBase58()) ? info(pre.get(k.toBase58())!) : null)),
    getFeeForMessage: async () => ({ context: { slot: 1 }, value: 5_000 }),
    simulateTransaction: async (_tx: unknown, config: { accounts: { addresses: string[] } }) => {
      simCalls.push(config.accounts.addresses);
      return {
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
      };
    },
  } as unknown as Parameters<typeof summarizeTx>[0];
  return { conn, simCalls };
}

const SIGNER_SOL: Acct = { lamports: 10_000_000_000, owner: SystemProgram.programId, data: new Uint8Array() };
const signerAfter = (deltaLamports: number): Acct => ({ ...SIGNER_SOL, lamports: SIGNER_SOL.lamports + deltaLamports });

/* ---------------- H1: priority-fee drain ---------------- */

describe("H1: site priority fee is capped and counted toward the 0.5 SOL total", () => {
  it("attack: a no-op transaction with a huge SetComputeUnitPrice x limit is blocked on mainnet", async () => {
    // 1.4M units x 5,000,000,000 micro-lamports = 7 SOL of priority fee, ~0 simulated value out.
    const bytes = legacyBytes(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000_000 }),
      new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([0]) }),
    );
    const { conn } = fakeRpc(new Map([[ME, SIGNER_SOL]]), new Map([[ME, signerAfter(-5_000)]]));
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.equal(s.simulation.ok, true);
    assert.equal(s.computeBudget.microLamports, 5_000_000_000);
    const b = betaCheck(s, "mainnet");
    assert.ok(b.blocked.some((r) => r.kind === "priority-fee"), "priority fee over the site cap blocks");
    assert.match(b.reason!, /priority fee/);
    assert.ok(b.feeSol >= 7, "the worst-case fee counts toward the total");
    assert.equal(b.overCap, true);
    // The raw-bytes guard used right before signing (extension background + web bridge) throws too.
    assert.throws(() => assertSitePriority(computeBudgetOf(VersionedTransaction.deserialize(bytes)), "mainnet"), /priority fee/);
    // devnet is never capped
    assert.equal(betaCheck(s, "devnet").blocked.length, 0);
  });

  it("attack: an unset unit limit counts as the 1.4M worst case", () => {
    const cb = readComputeBudget([{ programId: "ComputeBudget111111111111111111111111111111", data: ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }).data }]);
    // no limit set: 1.4M x 1,000,000 micro-lamports = 1,400,000 lamports > 1,000,000
    assert.equal(cb.unitLimit, null);
    assert.ok(sitePriorityRisk(cb));
  });

  it("attack: unreadable compute budget instructions are refused on mainnet", () => {
    const risk = sitePriorityRisk({ unitLimit: 200_000, microLamports: 1, unknown: true });
    assert.equal(risk?.kind, "priority-fee");
  });

  it("attack: fees push a just-under-cap transfer over 0.5 SOL", () => {
    const cb = { unitLimit: 1_000_000, microLamports: 1_000_000, unknown: false }; // 0.001 SOL: exactly at the site cap
    assert.equal(sitePriorityRisk(cb), null);
    const st = capStatus({ signerIsFeePayer: true, decodedOutSol: 0.4995, computeBudget: cb, numSignatures: 1, simulation: { ok: false } }, "mainnet");
    assert.ok(Math.abs(st.feeSol - 0.001005) < 1e-12);
    assert.equal(st.overCap, true);
    // The same transfer with a normal fee is fine.
    const normal = capStatus({ signerIsFeePayer: true, decodedOutSol: 0.4995, computeBudget: { unitLimit: 200_000, microLamports: 10_000, unknown: false }, numSignatures: 1, simulation: { ok: false } }, "mainnet");
    assert.equal(normal.overCap, false);
  });

  it("batches count every transaction's fee", () => {
    const one = betaCheck({ signerIsFeePayer: true, decodedOutSol: 0.2, computeBudget: { unitLimit: 1_000_000, microLamports: 1_000_000, unknown: false }, numSignatures: 1, simulation: { ok: false }, onlyDecodedTransfers: true }, "mainnet");
    assert.equal(one.overCap, false);
    const two = betaCheck({ signerIsFeePayer: true, decodedOutSol: 0.2985, computeBudget: { unitLimit: 1_000_000, microLamports: 1_000_000, unknown: false }, numSignatures: 1, simulation: { ok: false }, onlyDecodedTransfers: true }, "mainnet");
    // 0.2 + 0.2985 = 0.4985 of value, plus 2 x 0.001005 fee = 0.500510 > 0.5
    assert.equal(batchCap([one, two], "mainnet").overCap, true);
  });

  it("normal: a typical dApp transaction with a modest priority fee passes", async () => {
    const to = Keypair.generate().publicKey;
    const bytes = legacyBytes(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), // 10,000 lamports
      SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: to, lamports: 100_000_000 }),
    );
    const { conn } = fakeRpc(new Map([[ME, SIGNER_SOL]]), new Map([[ME, signerAfter(-100_000_000 - 15_000)]]));
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    const b = betaCheck(s, "mainnet");
    assert.equal(b.blocked.length, 0);
    assert.equal(b.overCap, false);
    assert.equal(b.reason, null);
    assert.ok(b.totalOutSol > 0.1 && b.totalOutSol < 0.1001);
    assert.doesNotThrow(() => assertSitePriority(computeBudgetOf(VersionedTransaction.deserialize(bytes)), "mainnet"));
    assert.ok(DAPP_PRIORITY_MAX_LAMPORTS === 1_000_000);
  });
});

/* ---------------- H2: 40-account watch-list blind spot ---------------- */

describe("H2: the signer's own token accounts are always watched", () => {
  const PROGRAM = Keypair.generate().publicKey;

  it("attack: 45 padding writable accounts before the victim token account no longer hide the drain", async () => {
    const victim = Keypair.generate().publicKey;
    const padding = Array.from({ length: 45 }, () => Keypair.generate().publicKey);
    const ix = new TransactionInstruction({
      programId: PROGRAM,
      keys: [...padding, victim].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
      data: Buffer.from([1]),
    });
    // v0 + lookup table so the padding fits (also covers lookup-table resolution of the victim).
    const table = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [...padding, victim] },
    });
    const msg = new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: BH, instructions: [ix] }).compileToV0Message([table]);
    const bytes = new VersionedTransaction(msg).serialize();
    const pre = new Map<string, Acct>([
      [ME, SIGNER_SOL],
      [victim.toBase58(), { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: tokenAccountData(me.publicKey, 1_000_000_000n) }],
      [MINT.toBase58(), { lamports: 1, owner: new PublicKey(TOKEN_PROGRAM), data: mintData(6) }],
    ]);
    const post = new Map<string, Acct | null>([
      [ME, signerAfter(-5_000)],
      [victim.toBase58(), { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: tokenAccountData(me.publicKey, 0n) }],
    ]);
    const { conn, simCalls } = fakeRpc(pre, post, [table]);
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.equal(s.simulation.ok, true);
    // The victim is watched in the first simulation, ahead of the padding.
    assert.equal(simCalls[0]![1], victim.toBase58());
    assert.ok(simCalls.every((c) => c.length <= SIM_WATCH_CHUNK));
    const change = s.simulation.ok ? s.simulation.tokenChanges.find((c) => c.account === victim.toBase58()) : null;
    assert.equal(change?.delta, "-1000000000");
    // No price for the mint: the outflow is unpriced and must block, not warn.
    const tokens = await valueSummaries([s], async () => ({ [SOL_MINT]: 100 }));
    const b = betaCheck(s, "mainnet", tokens[0]);
    assert.ok(b.blocked.some((r) => r.kind === "unpriced"));
    assert.equal(b.needsSimAck, false, "no confirm box can override it");
    assert.match(b.reason!, /Blocked for your safety/);
    // Priced: counted toward the cap (1,000 tokens at $1 with SOL at $100 = 10 SOL).
    const priced = await valueSummaries([s], async () => ({ [SOL_MINT]: 100, [MINT.toBase58()]: 1 }));
    assert.equal(betaCheck(s, "mainnet", priced[0]).overCap, true);
  });

  it("attack: more signer token accounts than can be watched makes mainnet refuse", async () => {
    const count = SIM_WATCH_CHUNK * MAX_SIM_RUNS + 5;
    const mine = Array.from({ length: count }, () => Keypair.generate().publicKey);
    const ix = new TransactionInstruction({ programId: PROGRAM, keys: mine.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.from([1]) });
    const table = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: mine },
    });
    const msg = new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: BH, instructions: [ix] }).compileToV0Message([table]);
    const bytes = new VersionedTransaction(msg).serialize();
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], ...mine.map((k) => [k.toBase58(), { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: tokenAccountData(me.publicKey, 5n) }] as [string, Acct])]);
    const { conn, simCalls } = fakeRpc(pre, new Map([[ME, signerAfter(-5_000)]]), [table]);
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.equal(s.watchIncomplete, true);
    assert.equal(simCalls.length, MAX_SIM_RUNS);
    const b = betaCheck(s, "mainnet");
    assert.ok(b.blocked.some((r) => r.message === WATCH_INCOMPLETE_MESSAGE));
  });

  it("attack: an RPC failure resolving writable accounts fails closed", async () => {
    const victim = Keypair.generate().publicKey;
    const bytes = legacyBytes(new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: victim, isSigner: false, isWritable: true }], data: Buffer.from([1]) }));
    const conn = { getMultipleAccountsInfo: async () => [null] } as unknown as Parameters<typeof summarizeTx>[0]; // wrong length
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.equal(s.simulation.ok, false);
    assert.equal(betaCheck(s, "mainnet").blocked[0]?.kind, "unverifiable");
  });

  it("normal: 50 signer token accounts are all watched (chunked simulations) and a small priced outflow passes", async () => {
    const mine = Array.from({ length: 50 }, () => Keypair.generate().publicKey);
    const ix = new TransactionInstruction({ programId: PROGRAM, keys: mine.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.from([1]) });
    const table = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: mine },
    });
    const msg = new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: BH, instructions: [ix] }).compileToV0Message([table]);
    const bytes = new VersionedTransaction(msg).serialize();
    const last = mine[49]!.toBase58();
    const pre = new Map<string, Acct>([
      [ME, SIGNER_SOL],
      [MINT.toBase58(), { lamports: 1, owner: new PublicKey(TOKEN_PROGRAM), data: mintData(6) }],
      ...mine.map((k) => [k.toBase58(), { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: tokenAccountData(me.publicKey, 5_000_000n) }] as [string, Acct]),
    ]);
    const post = new Map<string, Acct | null>([
      [ME, signerAfter(-5_000)],
      [last, { lamports: 2_039_280, owner: new PublicKey(TOKEN_PROGRAM), data: tokenAccountData(me.publicKey, 4_000_000n) }],
    ]);
    const { conn, simCalls } = fakeRpc(pre, post, [table]);
    const s = await summarizeTx(conn, bytes, me.publicKey, "mainnet");
    assert.equal(simCalls.length, 2);
    assert.ok(!s.watchIncomplete);
    const change = s.simulation.ok ? s.simulation.tokenChanges.find((c) => c.account === last) : null;
    assert.equal(change?.delta, "-1000000");
    const tokens = await valueSummaries([s], async () => ({ [SOL_MINT]: 100, [MINT.toBase58()]: 1 }));
    const b = betaCheck(s, "mainnet", tokens[0]);
    assert.equal(b.blocked.length, 0);
    assert.equal(b.overCap, false); // 1 token at $1 = 0.01 SOL
  });
});

/* ---------------- H3: Stake program ---------------- */

function dangerKinds(ixs: TransactionInstruction[]): string[] {
  const tx = VersionedTransaction.deserialize(legacyBytes(...ixs));
  return decodeTxRisks(tx, me.publicKey).filter((r) => r.level === "danger").map((r) => r.kind);
}
function warningKinds(ixs: TransactionInstruction[]): string[] {
  const tx = VersionedTransaction.deserialize(legacyBytes(...ixs));
  return decodeTxRisks(tx, me.publicKey).filter((r) => r.level === "warning").map((r) => r.kind);
}
function blockedOnMainnet(ixs: TransactionInstruction[]): boolean {
  const tx = VersionedTransaction.deserialize(legacyBytes(...ixs));
  const risks = decodeTxRisks(tx, me.publicKey);
  return betaCheck({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.000005, feeSol: 0.000005 }, risks }, "mainnet").blocked.length > 0;
}

describe("H3: Stake program instructions are decoded", () => {
  const stake = Keypair.generate().publicKey;

  it("attack: Withdraw to someone else is blocked; Withdraw to yourself passes", () => {
    const bad = StakeProgram.withdraw({ stakePubkey: stake, authorizedPubkey: me.publicKey, toPubkey: attacker, lamports: 3_000_000_000 }).instructions;
    assert.deepEqual(dangerKinds(bad), ["stake-withdraw"]);
    assert.equal(blockedOnMainnet(bad), true);
    const ok = StakeProgram.withdraw({ stakePubkey: stake, authorizedPubkey: me.publicKey, toPubkey: me.publicKey, lamports: 3_000_000_000 }).instructions;
    assert.deepEqual(dangerKinds(ok), []);
    assert.equal(blockedOnMainnet(ok), false);
  });

  it("attack: Authorize (staker or withdrawer) to someone else is blocked; to yourself passes", () => {
    for (const type of [StakeAuthorizationLayout.Withdrawer, StakeAuthorizationLayout.Staker]) {
      const bad = StakeProgram.authorize({ stakePubkey: stake, authorizedPubkey: me.publicKey, newAuthorizedPubkey: attacker, stakeAuthorizationType: type }).instructions;
      assert.deepEqual(dangerKinds(bad), ["stake-authority"]);
      assert.equal(blockedOnMainnet(bad), true);
      const ok = StakeProgram.authorize({ stakePubkey: stake, authorizedPubkey: me.publicKey, newAuthorizedPubkey: me.publicKey, stakeAuthorizationType: type }).instructions;
      assert.equal(blockedOnMainnet(ok), false);
    }
  });

  it("attack: AuthorizeWithSeed / AuthorizeChecked / AuthorizeCheckedWithSeed to someone else are blocked", () => {
    const seeded = StakeProgram.authorizeWithSeed({
      stakePubkey: stake,
      authorityBase: me.publicKey,
      authoritySeed: "seed",
      authorityOwner: SystemProgram.programId,
      newAuthorizedPubkey: attacker,
      stakeAuthorizationType: StakeAuthorizationLayout.Withdrawer,
    }).instructions;
    assert.deepEqual(dangerKinds(seeded), ["stake-authority"]);
    const clock = new PublicKey("SysvarC1ock11111111111111111111111111111111");
    const checked = new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: stake, isSigner: false, isWritable: true },
        { pubkey: clock, isSigner: false, isWritable: false },
        { pubkey: me.publicKey, isSigner: true, isWritable: false },
        { pubkey: attacker, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([10, 0, 0, 0, 1, 0, 0, 0]),
    });
    const tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(checked);
    const risks = decodeTxRisks(VersionedTransaction.deserialize(tx.serialize({ requireAllSignatures: false, verifySignatures: false })), me.publicKey);
    assert.equal(risks[0]?.kind, "stake-authority");
    assert.equal(risks[0]?.level, "danger");
    // AuthorizeCheckedWithSeed: [stake, base, clock, new_authority]
    const seed = Buffer.from("seed");
    const data = Buffer.concat([Buffer.from([11, 0, 0, 0, 1, 0, 0, 0]), Buffer.from(new BigUint64Array([BigInt(seed.length)]).buffer), seed, SystemProgram.programId.toBuffer()]);
    const checkedSeed = new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: stake, isSigner: false, isWritable: true },
        { pubkey: me.publicKey, isSigner: true, isWritable: false },
        { pubkey: clock, isSigner: false, isWritable: false },
        { pubkey: attacker, isSigner: true, isWritable: false },
      ],
      data,
    });
    const tx2 = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(checkedSeed);
    const risks2 = decodeTxRisks(VersionedTransaction.deserialize(tx2.serialize({ requireAllSignatures: false, verifySignatures: false })), me.publicKey);
    assert.equal(risks2[0]?.kind, "stake-authority");
  });

  it("attack: SetLockup / SetLockupChecked naming another custodian are blocked; a plain lockup change only warns", () => {
    // SetLockup(LockupArgs { None, None, Some(attacker) })
    const setLockup = new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: stake, isSigner: false, isWritable: true },
        { pubkey: me.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 1]), attacker.toBuffer()]),
    });
    assert.deepEqual(dangerKinds([setLockup]), ["stake-lockup"]);
    const checked = new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: stake, isSigner: false, isWritable: true },
        { pubkey: me.publicKey, isSigner: true, isWritable: false },
        { pubkey: attacker, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([12, 0, 0, 0, 0, 0]),
    });
    const tx = new Transaction({ feePayer: me.publicKey, recentBlockhash: BH }).add(checked);
    const r = decodeTxRisks(VersionedTransaction.deserialize(tx.serialize({ requireAllSignatures: false, verifySignatures: false })), me.publicKey);
    assert.equal(r[0]?.kind, "stake-lockup");
    assert.equal(r[0]?.level, "danger");
    // Lockup change with no custodian: warning only.
    const plain = new TransactionInstruction({
      programId: StakeProgram.programId,
      keys: [
        { pubkey: stake, isSigner: false, isWritable: true },
        { pubkey: me.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([6, 0, 0, 0, 1]), Buffer.alloc(8), Buffer.from([0, 0])]),
    });
    assert.deepEqual(dangerKinds([plain]), []);
    assert.deepEqual(warningKinds([plain]), ["stake-lockup"]);
  });

  it("attack: funding a new stake account someone else can withdraw is blocked; your own stake account passes", () => {
    const newStake = Keypair.generate().publicKey;
    const bad = StakeProgram.createAccount({
      fromPubkey: me.publicKey,
      stakePubkey: newStake,
      authorized: new Authorized(me.publicKey, attacker),
      lockup: new Lockup(0, 0, PublicKey.default),
      lamports: 1_000_000_000,
    }).instructions;
    assert.deepEqual(dangerKinds(bad), ["stake-authority"]);
    const ok = StakeProgram.createAccount({
      fromPubkey: me.publicKey,
      stakePubkey: newStake,
      authorized: new Authorized(me.publicKey, me.publicKey),
      lockup: new Lockup(0, 0, PublicKey.default),
      lamports: 1_000_000_000,
    }).instructions;
    assert.deepEqual(dangerKinds(ok), []);
  });

  it("normal: Deactivate, Split, Merge and Delegate stay with the user and only warn (never blocked)", () => {
    const deactivate = StakeProgram.deactivate({ stakePubkey: stake, authorizedPubkey: me.publicKey }).instructions;
    assert.deepEqual(warningKinds(deactivate), ["stake-change"]);
    assert.equal(blockedOnMainnet(deactivate), false);
    const merge = StakeProgram.merge({ stakePubkey: stake, sourceStakePubKey: Keypair.generate().publicKey, authorizedPubkey: me.publicKey }).instructions;
    assert.equal(blockedOnMainnet(merge), false);
    const split = StakeProgram.split({ stakePubkey: stake, authorizedPubkey: me.publicKey, splitStakePubkey: Keypair.generate().publicKey, lamports: 1_000_000_000 }, 2_282_880).instructions;
    assert.equal(blockedOnMainnet(split), false);
    const delegate = StakeProgram.delegate({ stakePubkey: stake, authorizedPubkey: me.publicKey, votePubkey: Keypair.generate().publicKey }).instructions;
    assert.equal(blockedOnMainnet(delegate), false);
  });

  it("normal: someone else's stake instructions (not signed with your authority) add no risk", () => {
    const other = Keypair.generate().publicKey;
    const ixs = StakeProgram.withdraw({ stakePubkey: stake, authorizedPubkey: other, toPubkey: attacker, lamports: 1 }).instructions;
    assert.deepEqual(dangerKinds(ixs), []);
  });

  it("attack (CPI): a program that hands your stake account to someone else is caught in the simulated state", async () => {
    const program = Keypair.generate().publicKey;
    const bytes = legacyBytes(new TransactionInstruction({ programId: program, keys: [{ pubkey: stake, isSigner: false, isWritable: true }, { pubkey: me.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([7]) }));
    const stakeOwner = new PublicKey(STAKE_PROGRAM_ID);
    const pre = new Map<string, Acct>([
      [ME, SIGNER_SOL],
      [stake.toBase58(), { lamports: 5_000_000_000, owner: stakeOwner, data: stakeAccountData(me.publicKey, me.publicKey) }],
    ]);
    const post = new Map<string, Acct | null>([
      [ME, signerAfter(-5_000)],
      [stake.toBase58(), { lamports: 5_000_000_000, owner: stakeOwner, data: stakeAccountData(attacker, attacker) }],
    ]);
    const s = await summarizeTx(fakeRpc(pre, post).conn, bytes, me.publicKey, "mainnet");
    assert.ok(s.risks.some((r) => r.kind === "stake-authority" && r.level === "danger"));
    assert.ok(s.simulation.ok && s.simulation.stakeOutSol! >= 5, "the whole stake balance counts as leaving");
    const b = betaCheck(s, "mainnet");
    assert.ok(b.blocked.length > 0);
    assert.equal(b.overCap, true);
  });

  it("attack (CPI): SOL withdrawn from your stake account to someone else counts toward the cap", async () => {
    const program = Keypair.generate().publicKey;
    const bytes = legacyBytes(new TransactionInstruction({ programId: program, keys: [{ pubkey: stake, isSigner: false, isWritable: true }, { pubkey: me.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([7]) }));
    const stakeOwner = new PublicKey(STAKE_PROGRAM_ID);
    const data = stakeAccountData(me.publicKey, me.publicKey);
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [stake.toBase58(), { lamports: 5_000_000_000, owner: stakeOwner, data }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(-5_000)], [stake.toBase58(), { lamports: 3_000_000_000, owner: stakeOwner, data }]]);
    const s = await summarizeTx(fakeRpc(pre, post).conn, bytes, me.publicKey, "mainnet");
    const b = betaCheck(s, "mainnet");
    assert.ok(Math.abs(b.outSol - 2) < 1e-9);
    assert.equal(b.overCap, true);
    assert.ok(b.totalOutSol > MAINNET_DAPP_CAP_SOL);
  });

  it("normal: withdrawing your stake back to your own wallet is not counted as leaving", async () => {
    const bytes = legacyBytes(...StakeProgram.withdraw({ stakePubkey: stake, authorizedPubkey: me.publicKey, toPubkey: me.publicKey, lamports: 2_000_000_000 }).instructions);
    const stakeOwner = new PublicKey(STAKE_PROGRAM_ID);
    const data = stakeAccountData(me.publicKey, me.publicKey);
    const pre = new Map<string, Acct>([[ME, SIGNER_SOL], [stake.toBase58(), { lamports: 5_000_000_000, owner: stakeOwner, data }]]);
    const post = new Map<string, Acct | null>([[ME, signerAfter(2_000_000_000 - 5_000)], [stake.toBase58(), { lamports: 3_000_000_000, owner: stakeOwner, data }]]);
    const s = await summarizeTx(fakeRpc(pre, post).conn, bytes, me.publicKey, "mainnet");
    const b = betaCheck(s, "mainnet");
    assert.equal(b.blocked.length, 0);
    assert.equal(b.overCap, false);
    assert.ok(b.outSol < 1e-9);
  });
});

