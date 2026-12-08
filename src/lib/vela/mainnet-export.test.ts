// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Decode, base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createVaultRecord, newMnemonic, parseImportAs } from "@/lib/vela/mainnet-vault";
import { addWallet, listWallets } from "@/lib/vela/mainnet-wallets";
import {
  EXPORT_GUARD_KEY,
  EXPORT_LOCKOUT_MS,
  EXPORT_MAX_TRIES,
  PasswordLockedError,
  WrongPasswordTriesError,
  changeKeyringPassword,
  createKeyring,
  newMasterKey,
  passwordLockRemaining,
  readExportGuard,
  revealWalletSecret,
  sealSecret,
  startKeyring,
  withPasswordGuard,
  writeSealed,
} from "@/lib/vela/mainnet-keyring";

const FAST = 1000;
const PASSWORD = "correct horse battery";

function fakeStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

/** A device with the one-password keyring and one wallet sealed under it (throwaway keys, never funded). */
async function sealedDevice(kind: "key" | "phrase") {
  const store = fakeStore();
  const kp = Keypair.generate();
  const secret = kind === "key" ? parseImportAs(base58Encode(kp.secretKey), "key") : parseImportAs(newMnemonic(), "phrase");
  const mk = newMasterKey();
  const sealed = await sealSecret(mk, secret);
  writeSealed(store, sealed);
  await createKeyring(store, mk, PASSWORD, FAST);
  const wallet = addWallet(store, { name: "Main", address: sealed.address, kind: sealed.kind });
  return { store, wallet, secret, address: sealed.address };
}

test("export: the correct password returns a Phantom-format 64-byte key that matches the address", async () => {
  const { store, wallet, address } = await sealedDevice("key");
  const out = await revealWalletSecret(store, wallet, PASSWORD);
  assert.equal(out.address, address);
  assert.equal(out.phrase, null, "a private-key wallet has no phrase to show");
  const bytes = base58Decode(out.privateKey);
  assert.equal(bytes.length, 64);
  assert.equal(Keypair.fromSecretKey(bytes).publicKey.toBase58(), address);
});

test("export: a phrase wallet also returns its recovery phrase, and the key derived from it", async () => {
  const { store, wallet, secret, address } = await sealedDevice("phrase");
  const out = await revealWalletSecret(store, wallet, PASSWORD);
  assert.equal(secret.kind, "mnemonic");
  assert.equal(out.phrase, secret.kind === "mnemonic" ? secret.phrase : null);
  assert.equal(Keypair.fromSecretKey(base58Decode(out.privateKey)).publicKey.toBase58(), address);
});

test("export: a wrong or empty password fails and reveals nothing", async () => {
  const { store, wallet } = await sealedDevice("key");
  await assert.rejects(revealWalletSecret(store, wallet, "wrong password here"), WrongPasswordError);
  await assert.rejects(revealWalletSecret(store, wallet, ""), WrongPasswordError);
});

test("export: a wallet sealed under the SolPortal password ignores its old per-wallet password", async () => {
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, "old-wallet-pass", FAST);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(record) });
  const [w] = listWallets(store);
  await startKeyring(store, listWallets(store), w!, "old-wallet-pass", FAST);
  await changeKeyringPassword(store, "old-wallet-pass", "brand new solportal pass", FAST);
  const wallet = listWallets(store)[0]!;
  await assert.rejects(revealWalletSecret(store, wallet, "old-wallet-pass"), WrongPasswordError);
  const out = await revealWalletSecret(store, wallet, "brand new solportal pass");
  assert.equal(Keypair.fromSecretKey(base58Decode(out.privateKey)).publicKey.toBase58(), record.address);
});

test("export: a legacy wallet not yet under the keyring opens with its own password", async () => {
  const kp = Keypair.generate();
  const { record } = await createVaultRecord(parseImportAs(base58Encode(kp.secretKey), "key"), "legacy-pass-1", FAST);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(record) });
  const wallet = listWallets(store)[0]!;
  await assert.rejects(revealWalletSecret(store, wallet, "nope-nope-nope"), WrongPasswordError);
  const out = await revealWalletSecret(store, wallet, "legacy-pass-1");
  assert.equal(Keypair.fromSecretKey(base58Decode(out.privateKey)).publicKey.toBase58(), record.address);
});

test("export: refuses a secret that doesn't match the wallet's address", async () => {
  const { store, wallet } = await sealedDevice("key");
  const other = Keypair.generate().publicKey.toBase58();
  // A sealed entry is bound to its address (AES-GCM associated data), so a mismatched one can't be opened at all.
  await assert.rejects(revealWalletSecret(store, { ...wallet, address: other }, PASSWORD));
});

test("guard: 5 wrong passwords lock for 60 s; the correct password is refused while locked, then works", async () => {
  const { store, wallet, address } = await sealedDevice("key");
  let now = 1_000_000;
  const clock = () => now;
  const attempt = (pw: string) => withPasswordGuard(store, () => revealWalletSecret(store, wallet, pw), clock);

  for (let i = 1; i < EXPORT_MAX_TRIES; i++) {
    await assert.rejects(attempt("wrong-" + i), (e: unknown) => e instanceof WrongPasswordTriesError && e.triesLeft === EXPORT_MAX_TRIES - i && e instanceof WrongPasswordError);
  }
  await assert.rejects(attempt("wrong-last"), (e: unknown) => e instanceof PasswordLockedError && e.retryInMs === EXPORT_LOCKOUT_MS);
  assert.equal(passwordLockRemaining(store, now), EXPORT_LOCKOUT_MS);

  now += 30_000;
  await assert.rejects(attempt(PASSWORD), PasswordLockedError, "locked even for the right password");
  assert.equal(passwordLockRemaining(store, now), 30_000);

  now += 30_001;
  assert.equal(passwordLockRemaining(store, now), 0);
  const out = await attempt(PASSWORD);
  assert.equal(Keypair.fromSecretKey(base58Decode(out.privateKey)).publicKey.toBase58(), address);
  assert.equal(store.getItem(EXPORT_GUARD_KEY), null, "success clears the count");
});

test("guard: success resets the count; other errors aren't counted; only counts are stored", async () => {
  const { store, wallet } = await sealedDevice("key");
  const attempt = (pw: string) => withPasswordGuard(store, () => revealWalletSecret(store, wallet, pw));
  await assert.rejects(attempt("wrong-a"), WrongPasswordError);
  await assert.rejects(attempt("wrong-b"), WrongPasswordError);
  assert.equal(readExportGuard(store).fails, 2);
  const raw = store.getItem(EXPORT_GUARD_KEY)!;
  assert.ok(!raw.includes("wrong-a") && !raw.includes(PASSWORD), "no password text in the guard record");
  await attempt(PASSWORD);
  assert.equal(readExportGuard(store).fails, 0);

  await assert.rejects(withPasswordGuard(store, async () => { throw new Error("network down"); }), /network down/);
  assert.equal(readExportGuard(store).fails, 0);
});

test("guard: a clock set back can't stretch the lockout beyond 60 s; a damaged record reads as clear", () => {
  const store = fakeStore({ [EXPORT_GUARD_KEY]: JSON.stringify({ v: 1, fails: 0, lockedUntil: 10 ** 13 }) });
  assert.equal(passwordLockRemaining(store, 0), EXPORT_LOCKOUT_MS);
  const broken = fakeStore({ [EXPORT_GUARD_KEY]: "{not json" });
  assert.equal(passwordLockRemaining(broken, Date.now()), 0);
  assert.equal(readExportGuard(broken).fails, 0);
});

test("change password under the guard: wrong current password counts, right one re-encrypts", async () => {
  const { store, wallet } = await sealedDevice("key");
  await assert.rejects(
    withPasswordGuard(store, () => changeKeyringPassword(store, "not it at all", "a whole new password!", FAST)),
    WrongPasswordTriesError,
  );
  await withPasswordGuard(store, () => changeKeyringPassword(store, PASSWORD, "a whole new password!", FAST));
  await assert.rejects(revealWalletSecret(store, wallet, PASSWORD), WrongPasswordError);
  const out = await revealWalletSecret(store, wallet, "a whole new password!");
  assert.equal(out.address, wallet.address);
});
