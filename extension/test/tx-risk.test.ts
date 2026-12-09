import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  checkMessageToSign,
  decodeTxRisks,
  looksLikeSolanaTransaction,
  mergeRisks,
  NON_UTF8_WARNING,
  parseTokenAccountState,
  stateChangeRisks,
  TOKEN_PROGRAM_ID,
  TX_AS_MESSAGE_ERROR,
} from "../src/shared/tx-risk.ts";
import { signMessage } from "../src/shared/sign.ts";
import { betaCheck, MAINNET_BETA_CAP_SOL } from "../src/shared/networks.ts";
import { SOL_MINT, tokenOutflowSol, valueSummaries } from "../src/shared/token-value.ts";
import type { TxSummary } from "../src/shared/summary.ts";

const me = Keypair.generate();
const attacker = Keypair.generate().publicKey;
const tokenAcct = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const TOKEN = new PublicKey(TOKEN_PROGRAM_ID);
const BLOCKHASH = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";

function tx(...instructions: TransactionInstruction[]): VersionedTransaction {
  return new VersionedTransaction(new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: BLOCKHASH, instructions }).compileToV0Message());
}
function legacy(...instructions: TransactionInstruction[]): VersionedTransaction {
  return new VersionedTransaction(new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: BLOCKHASH, instructions }).compileToLegacyMessage());
}
const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
function u64(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
const tokenIx = (data: Buffer, keys: ReturnType<typeof w>[]) => new TransactionInstruction({ programId: TOKEN, keys, data });

/* ---------------- C1: signMessage refuses transaction bytes ---------------- */

test("C1: a serialized transaction message (legacy and v0) can't be signed as a message", () => {
  const drain = SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: attacker, lamports: 5_000_000_000 });
  for (const t of [legacy(drain), tx(drain)]) {
    const bytes = t.message.serialize();
    assert.equal(looksLikeSolanaTransaction(bytes), true);
    assert.throws(() => signMessage(bytes, me), (e: Error) => e.message === TX_AS_MESSAGE_ERROR);
    const check = checkMessageToSign(bytes);
    assert.equal(check.ok, false);
    // the full wire transaction is refused too
    assert.equal(looksLikeSolanaTransaction(t.serialize()), true);
    assert.throws(() => signMessage(t.serialize(), me));
  }
});

test("C1: ordinary sign-in text still signs, shows as text, and verifies", () => {
  const text = "solportal.example wants you to sign in with your Solana account:\nNonce: 8f3a";
  const bytes = new TextEncoder().encode(text);
  const check = checkMessageToSign(bytes);
  assert.deepEqual(check, { ok: true, utf8: true, text, warning: null });
  const sig = signMessage(bytes, me);
  assert.ok(ed25519.verify(sig, bytes, me.publicKey.toBytes()));
});

test("C1: non-UTF8 bytes are shown as hex with a warning; random bytes aren't mistaken for a tx", () => {
  const raw = new Uint8Array([0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]);
  const check = checkMessageToSign(raw);
  assert.ok(check.ok);
  assert.equal(check.ok && check.utf8, false);
  assert.equal(check.ok && check.text, "fffe00018081");
  assert.equal(check.ok && check.warning, NON_UTF8_WARNING);
  for (let i = 0; i < 200; i++) assert.equal(looksLikeSolanaTransaction(Keypair.generate().secretKey), false);
  assert.equal(looksLikeSolanaTransaction(new TextEncoder().encode("\u0001\u0000\u0001hello")), false);
});

/* ---------------- H1: dangerous instructions are decoded ---------------- */

test("H1: SetAuthority, Approve, ApproveChecked and closing to someone else are danger", () => {
  const setAuth = tokenIx(Buffer.concat([Buffer.from([6, 2, 1]), attacker.toBuffer()]), [w(tokenAcct), w(me.publicKey, true)]);
  const approve = tokenIx(Buffer.concat([Buffer.from([4]), u64(10n ** 12n)]), [w(tokenAcct), w(attacker), w(me.publicKey, true)]);
  const approveChecked = tokenIx(Buffer.concat([Buffer.from([13]), u64(5n), Buffer.from([6])]), [w(tokenAcct), w(mint), w(attacker), w(me.publicKey, true)]);
  const closeForeign = tokenIx(Buffer.from([9]), [w(tokenAcct), w(attacker), w(me.publicKey, true)]);
  const risks = decodeTxRisks(tx(setAuth, approve, approveChecked, closeForeign), me.publicKey);
  assert.deepEqual(risks.map((r) => [r.kind, r.level]), [
    ["set-authority", "danger"],
    ["approve", "danger"],
    ["approve", "danger"],
    ["close-foreign", "danger"],
  ]);
  assert.equal(risks[0]!.to, attacker.toBase58());
  assert.match(risks[0]!.message, /own this token account/);
  assert.equal(risks[1]!.amount, (10n ** 12n).toString());
});

test("H1: closing your account to yourself or someone else's instructions are not flagged", () => {
  const closeSelf = tokenIx(Buffer.from([9]), [w(tokenAcct), w(me.publicKey), w(me.publicKey, true)]);
  const otherOwner = Keypair.generate().publicKey;
  const notMine = tokenIx(Buffer.concat([Buffer.from([4]), u64(1n)]), [w(tokenAcct), w(attacker), w(otherOwner, true)]);
  assert.deepEqual(decodeTxRisks(tx(closeSelf, notMine), me.publicKey), []);
});

test("H1: token transfers by the wallet show as outflows", () => {
  const transfer = tokenIx(Buffer.concat([Buffer.from([3]), u64(42n)]), [w(tokenAcct), w(attacker), w(me.publicKey, true)]);
  const [r] = decodeTxRisks(tx(transfer), me.publicKey);
  assert.equal(r!.kind, "token-outflow");
  assert.equal(r!.amount, "42");
  assert.equal(r!.to, attacker.toBase58());
});

test("M5: a durable-nonce transaction (AdvanceNonceAccount first) is danger; Assign of the wallet too", () => {
  const nonce = Keypair.generate().publicKey;
  const advance = SystemProgram.nonceAdvance({ noncePubkey: nonce, authorizedPubkey: me.publicKey });
  const send = SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: attacker, lamports: 1 });
  const risks = decodeTxRisks(tx(advance, send), me.publicKey);
  assert.deepEqual(risks.map((r) => r.kind), ["durable-nonce"]);
  assert.equal(risks[0]!.level, "danger");
  // AdvanceNonce not first is not a durable-nonce tx
  assert.deepEqual(decodeTxRisks(tx(send, advance), me.publicKey), []);
  const assign = SystemProgram.assign({ accountPubkey: me.publicKey, programId: attacker });
  assert.deepEqual(decodeTxRisks(tx(assign), me.publicKey).map((r) => r.kind), ["system-assign"]);
});

/* ---------------- H1: simulated state changes ---------------- */

function tokenAccountData(o: { owner: PublicKey; amount: bigint; delegate?: PublicKey; delegated?: bigint; close?: PublicKey }): Uint8Array {
  const b = Buffer.alloc(165);
  mint.toBuffer().copy(b, 0);
  o.owner.toBuffer().copy(b, 32);
  b.writeBigUInt64LE(o.amount, 64);
  if (o.delegate) {
    b.writeUInt32LE(1, 72);
    o.delegate.toBuffer().copy(b, 76);
  }
  b[108] = 1; // initialized
  b.writeBigUInt64LE(o.delegated ?? 0n, 121);
  if (o.close) {
    b.writeUInt32LE(1, 129);
    o.close.toBuffer().copy(b, 133);
  }
  return b;
}

test("H1: owner, delegate and close-authority changes in the simulated state are danger", () => {
  const before = parseTokenAccountState(tokenAccountData({ owner: me.publicKey, amount: 100n }))!;
  assert.equal(before.owner, me.publicKey.toBase58());
  assert.equal(before.delegate, null);
  const owned = parseTokenAccountState(tokenAccountData({ owner: attacker, amount: 100n }));
  const delegated = parseTokenAccountState(tokenAccountData({ owner: me.publicKey, amount: 100n, delegate: attacker, delegated: 100n }));
  const closable = parseTokenAccountState(tokenAccountData({ owner: me.publicKey, amount: 100n, close: attacker }));
  const a = tokenAcct.toBase58();
  const m = me.publicKey.toBase58();
  assert.deepEqual(stateChangeRisks(a, before, owned, m).map((r) => r.kind), ["owner-change"]);
  assert.deepEqual(stateChangeRisks(a, before, delegated, m).map((r) => r.kind), ["delegate-change"]);
  assert.deepEqual(stateChangeRisks(a, before, closable, m).map((r) => r.kind), ["close-authority-change"]);
  assert.deepEqual(stateChangeRisks(a, before, before, m), []);
  // decode + simulation reporting the same thing shows once, danger first
  const merged = mergeRisks(
    [{ level: "warning", kind: "token-outflow", message: "x", account: a }],
    stateChangeRisks(a, before, owned, m),
    stateChangeRisks(a, before, owned, m),
  );
  assert.deepEqual(merged.map((r) => r.kind), ["owner-change", "token-outflow"]);
});

/* ---------------- H1: the cap covers token value ---------------- */

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("H1: token outflows are valued in SOL; unpriced ones are listed", () => {
  const prices = { [SOL_MINT]: 100, [USDC]: 1 };
  const out = tokenOutflowSol(
    [
      { account: "a", before: "0", after: "0", mint: USDC, delta: "-30000000", decimals: 6 }, // 30 USDC = 0.3 SOL
      { account: "b", before: "0", after: "0", mint: SOL_MINT, delta: "-200000000", decimals: 9 }, // 0.2 wSOL
      { account: "c", before: "0", after: "0", mint: "Unpriced1111111111111111111111111111111111", delta: "-5", decimals: 0 },
      { account: "d", before: "0", after: "0", mint: USDC, delta: "1000000", decimals: 6 }, // incoming: ignored
    ],
    prices,
  );
  assert.ok(Math.abs(out.outSol - 0.5) < 1e-9);
  assert.deepEqual(out.unpriced, ["Unpriced1111111111111111111111111111111111"]);
});

function summary(over: Partial<TxSummary> = {}): TxSummary {
  return {
    version: 0,
    feePayer: me.publicKey.toBase58(),
    signerIsFeePayer: true,
    programs: [],
    lookupTables: [],
    solTransfers: [],
    decodedOutSol: 0,
    warnings: [],
    risks: [],
    simulation: { ok: true, solDelta: -0.000005, feeSol: 0.000005, tokenChanges: [], logs: [], unitsConsumed: 0 },
    ...over,
  } as TxSummary;
}

test("H1: betaCheck adds token value to the SOL cap, blocks danger on mainnet, never on devnet", () => {
  const draining = summary({ simulation: { ok: true, solDelta: -0.300005, feeSol: 0.000005, tokenChanges: [], logs: [], unitsConsumed: 0 } as never });
  assert.equal(betaCheck(draining, "mainnet").overCap, false);
  const withTokens = betaCheck(draining, "mainnet", { outSol: 0.3, unpriced: [] });
  assert.equal(withTokens.overCap, true);
  assert.ok(withTokens.totalOutSol > MAINNET_BETA_CAP_SOL);
  assert.match(withTokens.reason!, /SOL, fees and tokens/);
  const unpriced = betaCheck(summary(), "mainnet", { outSol: 0, unpriced: ["X"] });
  assert.equal(unpriced.needsSimAck, false);
  assert.ok(unpriced.blocked.some((r) => r.kind === "unpriced"));
  const risky = summary({ risks: [{ level: "danger", kind: "approve", message: "Lets someone spend" }] });
  const st = betaCheck(risky, "mainnet");
  assert.equal(st.blocked.length, 1);
  assert.match(st.reason!, /Blocked for your safety/);
  assert.equal(betaCheck(risky, "devnet").blocked.length, 0);
});

test("H1: valueSummaries prices only what leaves the wallet; a price outage leaves tokens unpriced", async () => {
  const s = summary({ simulation: { ok: true, solDelta: 0, feeSol: 0.000005, tokenChanges: [{ account: "a", before: "0", after: "0", mint: USDC, delta: "-10000000", decimals: 6 }], logs: [], unitsConsumed: 0 } as never });
  let asked: string[] = [];
  const [ok] = await valueSummaries([s], async (mints) => {
    asked = mints;
    return { [SOL_MINT]: 100, [USDC]: 1 };
  });
  assert.deepEqual(asked, [USDC]);
  assert.ok(Math.abs(ok!.outSol - 0.1) < 1e-9);
  const [down] = await valueSummaries([s], async () => {
    throw new Error("offline");
  });
  assert.deepEqual(down, { outSol: 0, unpriced: [USDC] });
});
