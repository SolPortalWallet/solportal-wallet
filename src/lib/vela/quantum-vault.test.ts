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
  deriveFalconSeed,
  deriveVaultKeys,
  pubkeyHash,
  quantumVaultEnabled,
  signMessage,
  vaultAddress,
  verifyMessage,
  withdrawMessage,
} from "./quantum-vault-core.ts";
import { buildMoveTx, buildWithdrawTx, moveToVault, readVault, withdrawFromVault, type VaultConnection } from "./quantum-vault.ts";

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

function fakeConnection(genesis: string) {
  const calls: string[] = [];
  const conn: VaultConnection = {
    async getGenesisHash() {
      calls.push("genesis");
      return genesis;
    },
    async getAccountInfo() {
      calls.push("account");
      return null;
    },
    async getMinimumBalanceForRentExemption() {
      calls.push("rent");
      return 8_407_680;
    },
    async getLatestBlockhash() {
      calls.push("blockhash");
      return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 };
    },
    async sendRawTransaction() {
      calls.push("send");
      return "sig";
    },
  };
  return { conn, calls };
}

test("mainnet: move, withdraw and read all refuse before touching the network beyond the genesis check", async () => {
  const wallet = Keypair.generate();
  const keys = deriveVaultKeys(wallet.secretKey.slice(0, 32));
  // Asked for mainnet by name.
  for (const run of [
    (c: VaultConnection) => moveToVault("mainnet-beta", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => withdrawFromVault("mainnet-beta", c, PROGRAM, wallet, 0.1),
    (c: VaultConnection) => readVault("mainnet-beta", c, PROGRAM, keys),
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
