// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createVaultRecord, importAddress, parseImportAs, unlockVaultRecord } from "@/lib/vela/mainnet-vault";
import {
  MAINNET_ACTIVE_KEY,
  MAINNET_VAULTS_KEY,
  MAX_MAINNET_WALLETS,
  PRIMARY_WALLET_ID,
  activeWallet,
  addWallet,
  canAddWallet,
  hasAnyMainnetWallet,
  listWallets,
  removeWallet,
  renameWallet,
  setActiveWallet,
} from "@/lib/vela/mainnet-wallets";
import { requestMainnetImport, takeMainnetImportRequest } from "@/lib/vela/mainnet-intent";

const FAST = 1000;

function fakeStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

async function keyVault(password = "password-1") {
  const kp = Keypair.generate(); // throwaway, never funded
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, password, FAST);
  return { kp, record };
}

test("wallets: storage keys are frozen", () => {
  assert.equal(MAINNET_VAULTS_KEY, "solportal.mainnet.vaults.v1");
  assert.equal(MAINNET_ACTIVE_KEY, "solportal.mainnet.active.v1");
  assert.equal(MAINNET_VAULT_KEY, "solportal.mainnet.vault.v1");
});

test("wallets: migration reads the v1 vault as the first wallet and never rewrites it", async () => {
  const { record } = await keyVault();
  const v1Raw = JSON.stringify(record);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: v1Raw });
  const list = listWallets(store);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, PRIMARY_WALLET_ID);
  assert.equal(list[0].primary, true);
  assert.equal(list[0].address, record.address);
  assert.equal(activeWallet(store)?.id, PRIMARY_WALLET_ID);
  // Reading wrote nothing.
  assert.deepEqual([...store.map.keys()], [MAINNET_VAULT_KEY]);
  // Adding another wallet leaves v1 byte-for-byte as it was, and v1 stays first.
  const extra = await keyVault();
  addWallet(store, { name: "Fee wallet", vault: extra.record });
  assert.equal(store.getItem(MAINNET_VAULT_KEY), v1Raw);
  const after = listWallets(store);
  assert.equal(after[0].id, PRIMARY_WALLET_ID);
  assert.equal(after[1].name, "Fee wallet");
  assert.equal(after[1].address, extra.record.address);
});

test("wallets: add makes the new one active, switch changes it, unknown active id falls back to first", async () => {
  const a = await keyVault();
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  const b = await keyVault("other-password");
  const added = addWallet(store, { name: "  Fee   wallet ", vault: b.record });
  assert.equal(added.name, "Fee wallet");
  assert.equal(activeWallet(store)?.address, b.record.address);
  setActiveWallet(store, PRIMARY_WALLET_ID);
  assert.equal(activeWallet(store)?.address, a.record.address);
  assert.throws(() => setActiveWallet(store, "nope"), /isn't on this device/);
  store.setItem(MAINNET_ACTIVE_KEY, "w_gone");
  assert.equal(activeWallet(store)?.id, PRIMARY_WALLET_ID);
});

test("wallets: each vault has its own password", async () => {
  const a = await keyVault("password-A");
  const b = await keyVault("password-B");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  addWallet(store, { name: "B", vault: b.record });
  const [wa, wb] = listWallets(store);
  assert.equal((await unlockVaultRecord(wb.vault!, "password-B", )).publicKey.toBase58(), b.record.address);
  await assert.rejects(unlockVaultRecord(wb.vault!, "password-A"), WrongPasswordError);
  assert.equal((await unlockVaultRecord(wa.vault!, "password-A")).publicKey.toBase58(), a.record.address);
});

test("wallets: duplicates are refused, the default name is numbered", async () => {
  const a = await keyVault();
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  assert.throws(() => addWallet(store, { name: "Again", vault: a.record }), /already on this device as "Mainnet Wallet"/);
  const b = await keyVault();
  assert.equal(addWallet(store, { name: "", vault: b.record }).name, "Wallet 2");
  assert.throws(() => addWallet(store, { name: "x", vault: b.record }), /already on this device as "Wallet 2"/);
});

test("wallets: max 10 per device", async () => {
  const store = fakeStore();
  for (let i = 0; i < MAX_MAINNET_WALLETS; i++) {
    const { record } = await keyVault();
    addWallet(store, { name: `W${i}`, vault: record });
  }
  assert.equal(listWallets(store).length, 10);
  assert.equal(canAddWallet(store), false);
  const { record } = await keyVault();
  assert.throws(() => addWallet(store, { name: "11th", vault: record }), /up to 10/);
  assert.equal(listWallets(store).length, 10);
});

test("wallets: remove deletes only that wallet; v1 only on its own typed removal", async () => {
  const a = await keyVault();
  const v1Raw = JSON.stringify(a.record);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: v1Raw });
  const b = await keyVault();
  const c = await keyVault();
  const wb = addWallet(store, { name: "B", vault: b.record });
  const wc = addWallet(store, { name: "C", vault: c.record });
  removeWallet(store, wb.id);
  assert.equal(store.getItem(MAINNET_VAULT_KEY), v1Raw);
  assert.deepEqual(listWallets(store).map((w) => w.name), ["Mainnet Wallet", "C"]);
  assert.equal(activeWallet(store)?.id, wc.id);
  // Removing the active one falls back to the first.
  removeWallet(store, wc.id);
  assert.equal(activeWallet(store)?.id, PRIMARY_WALLET_ID);
  assert.equal(store.getItem(MAINNET_VAULTS_KEY), null);
  assert.equal(store.getItem(MAINNET_VAULT_KEY), v1Raw);
  removeWallet(store, PRIMARY_WALLET_ID);
  assert.equal(store.getItem(MAINNET_VAULT_KEY), null);
  assert.equal(hasAnyMainnetWallet(store), false);
  assert.throws(() => removeWallet(store, "w_missing"), /isn't on this device/);
});

test("wallets: removing v1 keeps extra wallets usable", async () => {
  const a = await keyVault();
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  const b = await keyVault();
  addWallet(store, { name: "Fee wallet", vault: b.record });
  removeWallet(store, PRIMARY_WALLET_ID);
  assert.equal(activeWallet(store)?.name, "Fee wallet");
  assert.equal(hasAnyMainnetWallet(store), true);
});

test("wallets: broken entries are skipped but never dropped on write", async () => {
  const store = fakeStore({ [MAINNET_VAULTS_KEY]: JSON.stringify([{ id: "w_bad", name: "?", vault: { v: 9 } }]) });
  assert.equal(listWallets(store).length, 0);
  const { record } = await keyVault();
  addWallet(store, { name: "Ok", vault: record });
  const raw = JSON.parse(store.getItem(MAINNET_VAULTS_KEY)!) as Array<{ id: string }>;
  assert.equal(raw.length, 2);
  assert.equal(raw[0].id, "w_bad");
});

test("wallets: rename", async () => {
  const a = await keyVault();
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  const b = await keyVault();
  const wb = addWallet(store, { name: "B", vault: b.record });
  renameWallet(store, wb.id, "Fee wallet");
  renameWallet(store, PRIMARY_WALLET_ID, "Main");
  assert.deepEqual(listWallets(store).map((w) => w.name), ["Main", "Fee wallet"]);
});

test("import: base58 private key derives its own address (64-byte key and 32-byte seed)", () => {
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  assert.equal(importAddress(secret), kp.publicKey.toBase58());
  const seed = parseImportAs(base58Encode(kp.secretKey.slice(0, 32)), "key");
  assert.equal(importAddress(seed), kp.publicKey.toBase58());
  // Surrounding whitespace from a paste is fine.
  assert.equal(importAddress(parseImportAs(`  ${base58Encode(kp.secretKey)}\n`, "key")), kp.publicKey.toBase58());
});

test("import: the tabs refuse the wrong kind of secret", () => {
  const phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  assert.throws(() => parseImportAs(phrase, "key"), /Recovery phrase tab/);
  assert.throws(() => parseImportAs(base58Encode(Keypair.generate().secretKey), "phrase"), /Private key tab/);
  assert.throws(() => parseImportAs("[1,2,3]", "key"), /byte list/);
  assert.throws(() => parseImportAs("notbase58!!", "key"), /valid base58/);
  assert.throws(() => parseImportAs("", "key"), /Paste a base58/);
  assert.equal(parseImportAs(phrase, "phrase").kind, "mnemonic");
});

test("import: a private-key vault unlocks to the same address it previewed", async () => {
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const preview = importAddress(secret);
  const { record } = await createVaultRecord(secret, "fee-wallet-pw", FAST);
  assert.equal(record.address, preview);
  assert.equal(record.kind, "secretKey");
  assert.equal((await unlockVaultRecord(record, "fee-wallet-pw")).publicKey.toBase58(), preview);
  // Only ciphertext is stored.
  assert.ok(!JSON.stringify(record).includes(base58Encode(kp.secretKey)));
});

test("intent: the sandbox link hands off once", () => {
  assert.equal(takeMainnetImportRequest(), false);
  requestMainnetImport();
  assert.equal(takeMainnetImportRequest(), true);
  assert.equal(takeMainnetImportRequest(), false);
});
