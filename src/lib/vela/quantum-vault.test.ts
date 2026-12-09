// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  DEVNET_GENESIS_HASH,
  MAINNET_GENESIS_HASH,
  QV_ACTION_CLOSE,
  QV_ACTION_WITHDRAW,
  QV_CLOSE_ALL,
  QV_EXPIRY_SLOTS,
  QV_MAX_EXPIRY_SLOTS,
  QV_MESSAGE_LEN,
  QuantumVaultNetworkError,
  assertDevnetCluster,
  assertDevnetGenesis,
  closeIx,
  closeMessage,
  deriveFalconSeed,
  deriveVaultKeys,
  expirySlotFrom,
  generationAddress,
  parseVault,
  pubkeyHash,
  quantumVaultEnabled,
  signMessage,
  vaultAddress,
  verifyMessage,
  withdrawMessage,
} from "./quantum-vault-core.ts";
import { buildCloseTx, buildMoveTx, buildWithdrawTx, closeVault, moveToVault, readVault, withdrawFromVault, type VaultConnection } from "./quantum-vault.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const SEED = new Uint8Array(32).map((_, i) => i + 1);
const PROGRAM = new PublicKey("11111111111111111111111111111112");

afterEach(() => {
  delete process.env.VITE_QUANTUM_VAULT_DEVNET;
});

/* ---------- key derivation ---------- */

test("vault key derivation is deterministic for the same wallet seed", () => {
  const a = deriveVaultKeys(SEED);
  const b = deriveVaultKeys(Uint8Array.from(SEED));
  assert.equal(hex(a.publicKey), hex(b.publicKey));
  assert.equal(hex(a.secretKey), hex(b.secretKey));
  assert.equal(a.publicKey.length, 897);
});

test("different wallet seeds give different vault keys", () => {
  const other = Uint8Array.from(SEED);
  other[31] ^= 1;
  assert.notEqual(hex(deriveVaultKeys(SEED).publicKey), hex(deriveVaultKeys(other).publicKey));
});

test("golden vector: derivation must never change (it would strand every vault)", () => {
  // If this fails after a dependency bump, @noble/post-quantum changed Falcon keygen. Do NOT update
  // the vector: pin the old version, or ship a migration (withdraw with old key, reopen with new).
  assert.equal(hex(deriveFalconSeed(SEED)).length, 96);
  assert.equal(hex(pubkeyHash(deriveVaultKeys(SEED).publicKey)), "a5f695797e5012677c7b8049c0da460914aa27cecbf55d59ffbf770cb44f7eb9");
});

test("derivation uses only the 32-byte seed and rejects anything else", () => {
  assert.throws(() => deriveFalconSeed(new Uint8Array(64)));
  assert.throws(() => deriveFalconSeed(new Uint8Array(31)));
});

test("matches the Rust test fixture (same key, PDA and message bytes the program verifies)", () => {
  const fx = JSON.parse(readFileSync(new URL("../../../programs/quantum-vault/tests/fixtures/ts-client.json", import.meta.url), "utf8")) as Record<string, string | number>;
  const keys = deriveVaultKeys(SEED);
  assert.equal(hex(keys.publicKey), fx.publicKey);
  const programId = new PublicKey(Buffer.from(fx.programId as string, "hex"));
  const recipient = new PublicKey(Buffer.from(fx.recipient as string, "hex"));
  const vault = vaultAddress(programId, keys.publicKey);
  assert.equal(hex(vault.toBytes()), fx.vault);
  const msg = withdrawMessage({
    action: QV_ACTION_WITHDRAW,
    programId,
    vault,
    recipient,
    lamports: BigInt(fx.lamports),
    nonce: BigInt(fx.nonce),
    generation: BigInt(fx.generation),
    expirySlot: BigInt(fx.expirySlot),
  });
  assert.equal(hex(msg), fx.message);
  assert.ok(verifyMessage(Buffer.from(fx.signature as string, "hex"), msg, keys.publicKey));
  // The H5 replay cases the Rust tests replay through the program's checks also verify here.
  const cases = (fx as unknown as { cases: { name: string; action: number; lamports: string; nonce: number; generation: number; expirySlot: number; signature: string }[] }).cases;
  assert.ok(cases.length >= 4);
  for (const c of cases) {
    const m = withdrawMessage({ action: c.action, programId, vault, recipient, lamports: BigInt(c.lamports), nonce: BigInt(c.nonce), generation: BigInt(c.generation), expirySlot: BigInt(c.expirySlot) });
    assert.ok(verifyMessage(Buffer.from(c.signature, "hex"), m, keys.publicKey), c.name);
  }
});

/* ---------- signatures ---------- */

test("Falcon-512 signatures verify, fit the on-chain verifier, and bind every field", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  const base = { action: QV_ACTION_WITHDRAW, programId: PROGRAM, vault, recipient, lamports: 5_000_000n, nonce: 0n, generation: 1n, expirySlot: 1_150n };
  const sig = signMessage(keys.secretKey, withdrawMessage(base));
  assert.equal(sig[0], 0x39);
  assert.ok(sig.length <= 666);
  assert.ok(verifyMessage(sig, withdrawMessage(base), keys.publicKey));
  assert.equal(withdrawMessage(base).length, QV_MESSAGE_LEN);
  for (const changed of [
    { ...base, nonce: 1n },
    { ...base, lamports: 5_000_001n },
    { ...base, recipient: Keypair.generate().publicKey },
    { ...base, action: QV_ACTION_CLOSE },
    { ...base, generation: 2n },
    { ...base, expirySlot: 1_151n },
  ]) {
    assert.equal(verifyMessage(sig, withdrawMessage(changed), keys.publicKey), false);
  }
});

/* ---------- H5: replay after reopen, expiry ---------- */

test("H5: a signature from before Close + reopen doesn't verify once the nonce resets (new generation)", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  // Life 1: withdraw at nonce 0, then close at nonce 1.
  const w1 = { action: QV_ACTION_WITHDRAW, programId: PROGRAM, vault, recipient, lamports: 1_000n, nonce: 0n, generation: 1n, expirySlot: 500n };
  const wSig = signMessage(keys.secretKey, withdrawMessage(w1));
  const c1 = { programId: PROGRAM, vault, recipient, lamports: 9_000n, nonce: 1n, generation: 1n, expirySlot: 500n };
  const cSig = signMessage(keys.secretKey, closeMessage(c1));
  assert.ok(verifyMessage(wSig, withdrawMessage(w1), keys.publicKey));
  assert.ok(verifyMessage(cSig, closeMessage(c1), keys.publicKey));
  // Life 2: same PDA, nonce back to 0 and 1, generation 2. Same amounts, same expiry: still refused.
  assert.equal(verifyMessage(wSig, withdrawMessage({ ...w1, generation: 2n }), keys.publicKey), false);
  assert.equal(verifyMessage(cSig, closeMessage({ ...c1, generation: 2n }), keys.publicKey), false);
  // The generation marker is its own PDA (never closed), distinct from the vault.
  assert.equal(generationAddress(PROGRAM, keys.publicKey).equals(vault), false);
  assert.ok(generationAddress(PROGRAM, keys.publicKey).equals(generationAddress(PROGRAM, deriveVaultKeys(SEED).publicKey)));
});

test("H5: expiry is signed, set ~1 minute ahead, and inside the program's window", () => {
  assert.equal(expirySlotFrom(1_000), 1_000n + QV_EXPIRY_SLOTS);
  assert.ok(QV_EXPIRY_SLOTS > 0n && QV_EXPIRY_SLOTS <= QV_MAX_EXPIRY_SLOTS);
  assert.throws(() => expirySlotFrom(-1));
});

test("H5: close signs the exact amount; a different amount or an implicit sweep doesn't verify", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  const base = { programId: PROGRAM, vault, recipient, lamports: 1_234_567n, nonce: 2n, generation: 3n, expirySlot: 900n };
  const sig = signMessage(keys.secretKey, closeMessage(base));
  for (const lamports of [0n, 1_234_568n, QV_CLOSE_ALL]) {
    assert.equal(verifyMessage(sig, closeMessage({ ...base, lamports }), keys.publicKey), false);
  }
  const all = signMessage(keys.secretKey, closeMessage({ ...base, lamports: QV_CLOSE_ALL }));
  assert.ok(verifyMessage(all, closeMessage({ ...base, lamports: QV_CLOSE_ALL }), keys.publicKey));
});

test("vault account v2 layout parses nonce + generation; v1 accounts and generation 0 are refused", () => {
  const keys = deriveVaultKeys(SEED);
  const d = vaultAccountData(keys.publicKey, 5n, 7n);
  const st = parseVault(d)!;
  assert.equal(st.nonce, 5n);
  assert.equal(st.generation, 7n);
  assert.equal(hex(st.pubkeyHash), hex(pubkeyHash(keys.publicKey)));
  assert.equal(parseVault(vaultAccountData(keys.publicKey, 5n, 0n)), null);
  const v1 = new Uint8Array(1080);
  v1.set(new TextEncoder().encode("QVAULTv1"), 0);
  assert.equal(parseVault(v1), null);
});

/* ---------- mainnet gate ---------- */

test("the gate refuses every cluster except devnet", () => {
  assert.doesNotThrow(() => assertDevnetCluster("devnet"));
  for (const c of ["mainnet-beta", "mainnet", "testnet", "localnet", "Devnet", ""]) {
    assert.throws(() => assertDevnetCluster(c), QuantumVaultNetworkError);
  }
  assert.doesNotThrow(() => assertDevnetGenesis(DEVNET_GENESIS_HASH));
  assert.throws(() => assertDevnetGenesis(MAINNET_GENESIS_HASH), /mainnet-beta RPC/);
  assert.throws(() => assertDevnetGenesis("unknown"), QuantumVaultNetworkError);
});

function fakeConnection(genesis: string, account: { lamports: number; owner: PublicKey; data: Uint8Array } | null = null) {
  const calls: string[] = [];
  const sent: Uint8Array[] = [];
  const conn: VaultConnection = {
    async getGenesisHash() {
      calls.push("genesis");
      return genesis;
    },
    async getAccountInfo() {
      calls.push("account");
      return account;
    },
    async getMinimumBalanceForRentExemption() {
      calls.push("rent");
      return 8_407_680;
    },
    async getSlot() {
      calls.push("slot");
      return 1_000;
    },
    async getLatestBlockhash() {
      calls.push("blockhash");
      return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 };
    },
    async sendRawTransaction(raw) {
      calls.push("send");
      sent.push(Uint8Array.from(raw));
      return "sig";
    },
  };
  return { conn, calls, sent };
}

test("mainnet: move, withdraw, close and read all refuse before touching the network beyond the genesis check", async () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  // Asked for mainnet by name.
  for (const run of [
    (c: VaultConnection) => moveToVault("mainnet-beta", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => withdrawFromVault("mainnet-beta", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => readVault("mainnet-beta", c, PROGRAM, keys),
    (c: VaultConnection) => closeVault("mainnet-beta", c, PROGRAM, wallet),
  ]) {
    const { conn, calls } = fakeConnection(DEVNET_GENESIS_HASH);
    await assert.rejects(run(conn), QuantumVaultNetworkError);
    assert.deepEqual(calls, []);
  }
  // Asked for devnet, but the RPC is really mainnet.
  for (const run of [
    (c: VaultConnection) => moveToVault("devnet", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => withdrawFromVault("devnet", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => readVault("devnet", c, PROGRAM, keys),
    (c: VaultConnection) => closeVault("devnet", c, PROGRAM, wallet),
  ]) {
    const { conn, calls } = fakeConnection(MAINNET_GENESIS_HASH);
    await assert.rejects(run(conn), /mainnet-beta RPC/);
    assert.deepEqual(calls, ["genesis"]);
  }
});

test("devnet: move-to-vault sends one transaction (open + deposit)", async () => {
  const { conn, calls } = fakeConnection(DEVNET_GENESIS_HASH);
  const sig = await moveToVault("devnet", conn, PROGRAM, Keypair.generate(), 0.05);
  assert.equal(sig, "sig");
  assert.ok(calls.includes("send"));
});

/* ---------- close ---------- */

/** A vault account exactly as the program writes it (discriminator, version, bump, nonce, generation, pubkey hash). */
function vaultAccountData(falconPublicKey: Uint8Array, nonce: bigint, generation = 1n): Uint8Array {
  const d = new Uint8Array(1088);
  d.set(new TextEncoder().encode("QVAULTv2"), 0);
  d[8] = 2;
  d[9] = 255;
  new DataView(d.buffer).setBigUint64(16, nonce, true);
  new DataView(d.buffer).setBigUint64(24, generation, true);
  d.set(pubkeyHash(falconPublicKey), 32);
  return d;
}

test("close message: same layout as withdraw with action 2, the exact amount, nonce, generation and expiry", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = new PublicKey(new Uint8Array(32).fill(7));
  const msg = closeMessage({ programId: PROGRAM, vault, recipient, lamports: 42n, nonce: 9n, generation: 3n, expirySlot: 1_150n });
  assert.equal(msg.length, 19 + 1 + 1 + 32 + 32 + 32 + 8 + 8 + 8 + 8);
  assert.equal(new TextDecoder().decode(msg.subarray(0, 19)), "SOLPORTAL_QVAULT_V2");
  assert.equal(msg[19], 1, "cluster byte is devnet");
  assert.equal(msg[20], QV_ACTION_CLOSE);
  assert.equal(hex(msg.subarray(21, 53)), hex(PROGRAM.toBytes()));
  assert.equal(hex(msg.subarray(53, 85)), hex(vault.toBytes()));
  assert.equal(hex(msg.subarray(85, 117)), hex(recipient.toBytes()));
  const view = new DataView(msg.buffer, msg.byteOffset);
  assert.equal(view.getBigUint64(117, true), 42n, "close binds its amount");
  assert.equal(view.getBigUint64(125, true), 9n);
  assert.equal(view.getBigUint64(133, true), 3n);
  assert.equal(view.getBigUint64(141, true), 1_150n);
  assert.equal(hex(msg), hex(withdrawMessage({ action: QV_ACTION_CLOSE, programId: PROGRAM, vault, recipient, lamports: 42n, nonce: 9n, generation: 3n, expirySlot: 1_150n })));
});

test("close signature binds cluster/program/vault/recipient/nonce and can't pass as a withdrawal", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  const base = { programId: PROGRAM, vault, recipient, lamports: 77n, nonce: 4n, generation: 1n, expirySlot: 1_150n };
  const sig = signMessage(keys.secretKey, closeMessage(base));
  assert.ok(verifyMessage(sig, closeMessage(base), keys.publicKey));
  for (const m of [
    closeMessage({ ...base, nonce: 5n }),
    closeMessage({ ...base, recipient: Keypair.generate().publicKey }),
    closeMessage({ ...base, vault: Keypair.generate().publicKey }),
    closeMessage({ ...base, programId: Keypair.generate().publicKey }),
    closeMessage({ ...base, generation: 2n }),
    closeMessage({ ...base, expirySlot: 1_151n }),
    withdrawMessage({ action: QV_ACTION_WITHDRAW, ...base }),
  ]) {
    assert.equal(verifyMessage(sig, m, keys.publicKey), false);
  }
});

test("close instruction: tag 2, lamports, expiry, u16 LE signature length, signature; accounts [vault (w), recipient (w)]", () => {
  const vault = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const sig = new Uint8Array(600).fill(0x39);
  const ix = closeIx(PROGRAM, vault, recipient, 5_000n, 1_150n, sig);
  assert.equal(ix.data.length, 1 + 8 + 8 + 2 + 600);
  assert.equal(ix.data[0], 2);
  assert.equal(ix.data.readBigUInt64LE(1), 5_000n);
  assert.equal(ix.data.readBigUInt64LE(9), 1_150n);
  assert.equal(ix.data.readUInt16LE(17), 600);
  assert.ok(ix.programId.equals(PROGRAM));
  assert.deepEqual(
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [
      [vault.toBase58(), false, true],
      [recipient.toBase58(), false, true],
    ],
  );
});

test("devnet: close signs the vault's exact balance, nonce, generation and an expiry, and sends everything to the Devnet wallet", async () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const { conn, calls, sent } = fakeConnection(DEVNET_GENESIS_HASH, { lamports: 50_000_000, owner: PROGRAM, data: vaultAccountData(keys.publicKey, 6n, 2n) });
  assert.equal(await closeVault("devnet", conn, PROGRAM, wallet), "sig");
  assert.deepEqual(calls, ["genesis", "account", "slot", "blockhash", "send"]);
  const { Transaction } = await import("@solana/web3.js");
  const tx = Transaction.from(sent[0]!);
  const ix = tx.instructions.find((i) => i.programId.equals(PROGRAM))!;
  assert.equal(ix.data[0], 2);
  assert.ok(ix.keys[0]!.pubkey.equals(vault));
  assert.ok(ix.keys[1]!.pubkey.equals(wallet.publicKey));
  assert.equal(ix.data.readBigUInt64LE(1), 50_000_000n, "signs the exact balance, not a blind sweep");
  const expirySlot = ix.data.readBigUInt64LE(9);
  assert.equal(expirySlot, 1_000n + QV_EXPIRY_SLOTS);
  const sig = ix.data.subarray(19, 19 + ix.data.readUInt16LE(17));
  const good = { programId: PROGRAM, vault, recipient: wallet.publicKey, lamports: 50_000_000n, nonce: 6n, generation: 2n, expirySlot };
  assert.ok(verifyMessage(sig, closeMessage(good), keys.publicKey));
  assert.equal(verifyMessage(sig, closeMessage({ ...good, nonce: 5n }), keys.publicKey), false);
  assert.equal(verifyMessage(sig, closeMessage({ ...good, generation: 1n }), keys.publicKey), false);
});

test("devnet: withdraw signs the vault's nonce, generation and an expiry ~1 minute ahead", async () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const { conn, calls, sent } = fakeConnection(DEVNET_GENESIS_HASH, { lamports: 50_000_000, owner: PROGRAM, data: vaultAccountData(keys.publicKey, 3n, 4n) });
  assert.equal(await withdrawFromVault("devnet", conn, PROGRAM, wallet, 0.01), "sig");
  assert.deepEqual(calls, ["genesis", "account", "rent", "slot", "blockhash", "send"]);
  const { Transaction } = await import("@solana/web3.js");
  const ix = Transaction.from(sent[0]!).instructions.find((i) => i.programId.equals(PROGRAM))!;
  assert.equal(ix.data[0], 1);
  assert.equal(ix.data.readBigUInt64LE(1), 10_000_000n);
  const expirySlot = ix.data.readBigUInt64LE(9);
  assert.equal(expirySlot, 1_000n + QV_EXPIRY_SLOTS);
  const sig = ix.data.subarray(19, 19 + ix.data.readUInt16LE(17));
  const good = { action: QV_ACTION_WITHDRAW, programId: PROGRAM, vault, recipient: wallet.publicKey, lamports: 10_000_000n, nonce: 3n, generation: 4n, expirySlot };
  assert.ok(verifyMessage(sig, withdrawMessage(good), keys.publicKey));
  assert.equal(verifyMessage(sig, withdrawMessage({ ...good, generation: 3n }), keys.publicKey), false);
});

test("open instruction passes the generation marker PDA so Open can bump it", () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  const tx = buildMoveTx({ programId: PROGRAM, payer: wallet.publicKey, keys, lamports: 1n, open: true, blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 });
  const ix = tx.instructions.find((i) => i.programId.equals(PROGRAM))!;
  assert.deepEqual(
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [
      [wallet.publicKey.toBase58(), true, true],
      [vaultAddress(PROGRAM, keys.publicKey).toBase58(), false, true],
      [generationAddress(PROGRAM, keys.publicKey).toBase58(), false, true],
      ["11111111111111111111111111111111", false, false],
    ],
  );
});

test("devnet: close refuses with no vault, or a vault opened by a different key, and sends nothing", async () => {
  const wallet = Keypair.generate();
  const none = fakeConnection(DEVNET_GENESIS_HASH);
  await assert.rejects(closeVault("devnet", none.conn, PROGRAM, wallet), /No vault yet/);
  assert.equal(none.calls.includes("send"), false);
  const otherKey = deriveVaultKeys(SEED).publicKey;
  const wrong = fakeConnection(DEVNET_GENESIS_HASH, { lamports: 50_000_000, owner: PROGRAM, data: vaultAccountData(otherKey, 0n) });
  await assert.rejects(closeVault("devnet", wrong.conn, PROGRAM, wallet), /doesn't match the vault/);
  assert.equal(wrong.calls.includes("send"), false);
});

/* ---------- transaction sizes ---------- */

test("first deposit (open with the 897-byte key) and a withdrawal both fit in a legacy transaction", () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  const bh = { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 };
  const open = buildMoveTx({ programId: PROGRAM, payer: wallet.publicKey, keys, lamports: 1n, open: true, ...bh });
  open.sign(wallet);
  assert.ok(open.serialize().length <= 1232, `open tx is ${open.serialize().length} bytes`);
  const w = buildWithdrawTx({ programId: PROGRAM, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: 1n, nonce: 0n, generation: 1n, expirySlot: 150n, ...bh });
  w.sign(wallet);
  assert.ok(w.serialize().length <= 1232, `withdraw tx is ${w.serialize().length} bytes`);
  const c = buildCloseTx({ programId: PROGRAM, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: 1n, nonce: 0n, generation: 1n, expirySlot: 150n, ...bh });
  c.sign(wallet);
  assert.ok(c.serialize().length <= 1232, `close tx is ${c.serialize().length} bytes`);
});

/* ---------- flag + wording ---------- */

test("feature flag is off unless VITE_QUANTUM_VAULT_DEVNET is true", () => {
  assert.equal(quantumVaultEnabled(), false);
  process.env.VITE_QUANTUM_VAULT_DEVNET = "1";
  assert.equal(quantumVaultEnabled(), false);
  process.env.VITE_QUANTUM_VAULT_DEVNET = "true";
  assert.equal(quantumVaultEnabled(), true);
});

test("no overclaiming wording anywhere in the feature", () => {
  const files = ["src/lib/vela/quantum-vault-core.ts", "src/lib/vela/quantum-vault.ts", "src/components/vela/quantum-vault-card.tsx", "programs/quantum-vault/README.md"];
  const banned = new RegExp(["quantum", "(safe|proof)"].join("[- ]"), "i");
  for (const f of files) {
    const path = join(process.cwd(), f);
    if (!statSync(path, { throwIfNoEntry: false })) continue;
    assert.equal(banned.test(readFileSync(path, "utf8")), false, `${f} uses banned wording`);
  }
  assert.ok(readdirSync(join(process.cwd(), "programs/quantum-vault")).length > 0);
});
