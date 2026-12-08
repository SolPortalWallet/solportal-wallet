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
  QuantumVaultNetworkError,
  assertDevnetCluster,
  assertDevnetGenesis,
  closeIx,
  closeMessage,
  deriveFalconSeed,
  deriveVaultKeys,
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
  const msg = withdrawMessage({ action: QV_ACTION_WITHDRAW, programId, vault, recipient, lamports: BigInt(fx.lamports), nonce: BigInt(fx.nonce) });
  assert.equal(hex(msg), fx.message);
  assert.ok(verifyMessage(Buffer.from(fx.signature as string, "hex"), msg, keys.publicKey));
});

/* ---------- signatures ---------- */

test("Falcon-512 signatures verify, fit the on-chain verifier, and bind every field", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  const base = { action: QV_ACTION_WITHDRAW, programId: PROGRAM, vault, recipient, lamports: 5_000_000n, nonce: 0n };
  const sig = signMessage(keys.secretKey, withdrawMessage(base));
  assert.equal(sig[0], 0x39);
  assert.ok(sig.length <= 666);
  assert.ok(verifyMessage(sig, withdrawMessage(base), keys.publicKey));
  for (const changed of [
    { ...base, nonce: 1n },
    { ...base, lamports: 5_000_001n },
    { ...base, recipient: Keypair.generate().publicKey },
    { ...base, action: QV_ACTION_CLOSE },
  ]) {
    assert.equal(verifyMessage(sig, withdrawMessage(changed), keys.publicKey), false);
  }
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

/** A vault account exactly as the program writes it (discriminator, bump, nonce, pubkey hash). */
function vaultAccountData(falconPublicKey: Uint8Array, nonce: bigint): Uint8Array {
  const d = new Uint8Array(1080);
  d.set(new TextEncoder().encode("QVAULTv1"), 0);
  d[8] = 1;
  d[9] = 255;
  new DataView(d.buffer).setBigUint64(16, nonce, true);
  d.set(pubkeyHash(falconPublicKey), 24);
  return d;
}

test("close message: same layout as withdraw with action 2, amount 0 and the vault nonce", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = new PublicKey(new Uint8Array(32).fill(7));
  const msg = closeMessage({ programId: PROGRAM, vault, recipient, nonce: 9n });
  assert.equal(msg.length, 19 + 1 + 1 + 32 + 32 + 32 + 8 + 8);
  assert.equal(new TextDecoder().decode(msg.subarray(0, 19)), "SOLPORTAL_QVAULT_V1");
  assert.equal(msg[19], 1, "cluster byte is devnet");
  assert.equal(msg[20], QV_ACTION_CLOSE);
  assert.equal(hex(msg.subarray(21, 53)), hex(PROGRAM.toBytes()));
  assert.equal(hex(msg.subarray(53, 85)), hex(vault.toBytes()));
  assert.equal(hex(msg.subarray(85, 117)), hex(recipient.toBytes()));
  assert.equal(hex(msg.subarray(117, 125)), "0000000000000000", "close binds no amount");
  assert.equal(new DataView(msg.buffer, msg.byteOffset).getBigUint64(125, true), 9n);
  assert.equal(hex(msg), hex(withdrawMessage({ action: QV_ACTION_CLOSE, programId: PROGRAM, vault, recipient, lamports: 0n, nonce: 9n })));
});

test("close signature binds cluster/program/vault/recipient/nonce and can't pass as a withdrawal", () => {
  const keys = deriveVaultKeys(SEED);
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const recipient = Keypair.generate().publicKey;
  const base = { programId: PROGRAM, vault, recipient, nonce: 4n };
  const sig = signMessage(keys.secretKey, closeMessage(base));
  assert.ok(verifyMessage(sig, closeMessage(base), keys.publicKey));
  for (const m of [
    closeMessage({ ...base, nonce: 5n }),
    closeMessage({ ...base, recipient: Keypair.generate().publicKey }),
    closeMessage({ ...base, vault: Keypair.generate().publicKey }),
    closeMessage({ ...base, programId: Keypair.generate().publicKey }),
    withdrawMessage({ action: QV_ACTION_WITHDRAW, ...base, lamports: 0n }),
  ]) {
    assert.equal(verifyMessage(sig, m, keys.publicKey), false);
  }
});

test("close instruction: tag 2, u16 LE signature length, signature; accounts [vault (w), recipient (w)]", () => {
  const vault = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const sig = new Uint8Array(600).fill(0x39);
  const ix = closeIx(PROGRAM, vault, recipient, sig);
  assert.equal(ix.data.length, 1 + 2 + 600);
  assert.equal(ix.data[0], 2);
  assert.equal(ix.data.readUInt16LE(1), 600);
  assert.ok(ix.programId.equals(PROGRAM));
  assert.deepEqual(
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    [
      [vault.toBase58(), false, true],
      [recipient.toBase58(), false, true],
    ],
  );
});

test("devnet: close signs over the vault's current nonce and sends everything to the Devnet wallet", async () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  const vault = vaultAddress(PROGRAM, keys.publicKey);
  const { conn, calls, sent } = fakeConnection(DEVNET_GENESIS_HASH, { lamports: 50_000_000, owner: PROGRAM, data: vaultAccountData(keys.publicKey, 6n) });
  assert.equal(await closeVault("devnet", conn, PROGRAM, wallet), "sig");
  assert.deepEqual(calls, ["genesis", "account", "blockhash", "send"]);
  const { Transaction } = await import("@solana/web3.js");
  const tx = Transaction.from(sent[0]!);
  const ix = tx.instructions.find((i) => i.programId.equals(PROGRAM))!;
  assert.equal(ix.data[0], 2);
  assert.ok(ix.keys[0]!.pubkey.equals(vault));
  assert.ok(ix.keys[1]!.pubkey.equals(wallet.publicKey));
  const sig = ix.data.subarray(3, 3 + ix.data.readUInt16LE(1));
  assert.ok(verifyMessage(sig, closeMessage({ programId: PROGRAM, vault, recipient: wallet.publicKey, nonce: 6n }), keys.publicKey));
  assert.equal(verifyMessage(sig, closeMessage({ programId: PROGRAM, vault, recipient: wallet.publicKey, nonce: 5n }), keys.publicKey), false);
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
  const w = buildWithdrawTx({ programId: PROGRAM, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: 1n, nonce: 0n, ...bh });
  w.sign(wallet);
  assert.ok(w.serialize().length <= 1232, `withdraw tx is ${w.serialize().length} bytes`);
  const c = buildCloseTx({ programId: PROGRAM, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, nonce: 0n, ...bh });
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
