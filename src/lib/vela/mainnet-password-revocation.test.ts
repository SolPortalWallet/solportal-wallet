// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit M12/M21: a password change/reset revokes the old password's legacy backup copies without
 * ever losing a wallet, a sealed wallet has no live legacy fallback, and ordinary unlock is
 * throttled. Throwaway keys only, fast PBKDF2 in fixtures (the app's 600k default is encryptVault's).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createVaultRecord, importAddress, newMnemonic, parseImportAs, unlockVaultRecord } from "@/lib/vela/mainnet-vault";
import { MAINNET_ACTIVE_KEY, MAINNET_VAULTS_KEY, addWallet, legacyVaultOps, listWallets, recoveryWalletOps, setActiveWallet } from "@/lib/vela/mainnet-wallets";
import {
  EXPORT_GUARD_KEY,
  MAINNET_KEYRING_KEY,
  MAINNET_RECOVERY_ARCHIVE_KEY,
  MAINNET_WALLETS_V2_KEY,
  PasswordLockedError,
  changeKeyringPassword,
  enableFaceId,
  migrateWallet,
  openSealed,
  readSealed,
  recoverKeyringWithSecret,
  resetPasswordWithMasterKey,
  sealSecret,
  startKeyring,
  unlockWithFaceId,
  unwrapWithPassword,
  writeSealed,
  type PrfAuthenticator,
} from "@/lib/vela/mainnet-keyring";
import { lock, setAcked, unlockWithPassword } from "@/lib/vela/mainnet";

const FAST = 1000;
const NEW_PW = "brand-new-password-123";

function fakeStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    failOn: undefined as ((key: string) => boolean) | undefined,
    crashed: false,
    crashOn: undefined as string | undefined,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem(k: string, v: string) {
      if (this.crashed) throw new Error("crashed");
      if (this.crashOn === k) {
        this.crashed = true;
        throw new Error("crashed");
      }
      if (this.failOn?.(k)) throw new Error("QuotaExceededError");
      m.set(k, String(v));
    },
    removeItem(k: string) {
      if (this.crashed) throw new Error("crashed");
      m.delete(k);
    },
  };
}
type FakeStore = ReturnType<typeof fakeStore>;

function mockAuth(): PrfAuthenticator {
  const prf = (salt: Uint8Array) => new Uint8Array(createHash("sha256").update("dev").update(salt).digest());
  return {
    rpId: () => "solportal.test",
    create: async (salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: prf(salt), prfEnabled: true }),
    get: async (_id, salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: prf(salt) }),
  };
}

async function legacy(pw: string) {
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, pw, FAST);
  return { record, secret };
}

/** A primary (password-A) + B migrated (password-B) + D waiting (password-D) + C MK-only. */
async function device() {
  const a = await legacy("password-A");
  const b = await legacy("password-B");
  const d = await legacy("password-D");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  addWallet(store, { name: "Bee", vault: b.record });
  addWallet(store, { name: "Dee", vault: d.record });
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  await migrateWallet(store, started.mk, listWallets(store).find((w) => w.address === b.record.address)!, "password-B");
  const cSecret = parseImportAs(newMnemonic(), "phrase");
  writeSealed(store, await sealSecret(started.mk, cSecret));
  addWallet(store, { name: "Cee", address: importAddress(cSecret), kind: "mnemonic" });
  store.setItem(MAINNET_ACTIVE_KEY, "primary");
  return { a, b, d, cSecret, store, mk: started.mk };
}

const legacyOf = (store: FakeStore, address: string) => listWallets(store).find((w) => w.address === address)!.vault!;
const snapshot = (store: FakeStore) => JSON.stringify([...store.map].sort(([x], [y]) => x.localeCompare(y)));

test("change password: old and per-wallet passwords revoked, waiting wallet untouched, Face ID and sealed stay", async () => {
  const { a, b, d, store, mk } = await device();
  await enableFaceId(store, mk, mockAuth());
  const sealedBefore = store.map.get(MAINNET_WALLETS_V2_KEY);
  const dBefore = JSON.stringify(legacyOf(store, d.record.address));
  await changeKeyringPassword(store, "password-A", NEW_PW, FAST, { wallets: listWallets(store), ops: legacyVaultOps(store) });

  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  assert.deepEqual([...(await unwrapWithPassword(store, NEW_PW))], [...mk]);
  for (const [wallet, oldPw] of [[a, "password-A"], [b, "password-B"]] as const) {
    const vault = legacyOf(store, wallet.record.address);
    assert.equal((await unlockVaultRecord(vault, NEW_PW)).publicKey.toBase58(), wallet.record.address, "backup opens with the new password");
    await assert.rejects(unlockVaultRecord(vault, oldPw), WrongPasswordError);
    assert.equal(vault.blob.iterations, FAST, "fixture iterations carried through, never weakened by the rewrite");
  }
  assert.equal(JSON.stringify(legacyOf(store, d.record.address)), dBefore, "waiting wallet's only copy byte for byte");
  assert.equal((await unlockVaultRecord(legacyOf(store, d.record.address), "password-D")).publicKey.toBase58(), d.record.address);
  assert.equal(store.map.get(MAINNET_WALLETS_V2_KEY), sealedBefore);
  assert.deepEqual([...(await unlockWithFaceId(store, mockAuth()))], [...mk], "Face ID still works (MK not rotated)");
  assert.equal(listWallets(store).length, 4);
});

test("change password: a thrown write rolls back byte for byte; the old password still works", async () => {
  for (const failKey of [MAINNET_VAULT_KEY, MAINNET_VAULTS_KEY, MAINNET_KEYRING_KEY]) {
    const { store, mk } = await device();
    const before = snapshot(store);
    store.failOn = (k) => k === failKey;
    await assert.rejects(
      changeKeyringPassword(store, "password-A", NEW_PW, FAST, { wallets: listWallets(store), ops: legacyVaultOps(store) }),
      /Nothing was changed/,
      failKey,
    );
    store.failOn = undefined;
    assert.equal(snapshot(store), before, `rollback after ${failKey}`);
    assert.deepEqual([...(await unwrapWithPassword(store, "password-A"))], [...mk]);
  }
});

test("change password: a crash before the keyring write loses nothing (old password still unlocks everything)", async () => {
  const { a, store, mk } = await device();
  store.crashOn = MAINNET_KEYRING_KEY; // legacy copies written, then the process dies
  await assert.rejects(changeKeyringPassword(store, "password-A", NEW_PW, FAST, { wallets: listWallets(store), ops: legacyVaultOps(store) }));
  store.crashed = false;
  store.crashOn = undefined;
  assert.deepEqual([...(await unwrapWithPassword(store, "password-A"))], [...mk], "keyring still on the old password");
  for (const s of readSealed(store)) assert.equal((await openSealed(mk, s)).publicKey.toBase58(), s.address);
  assert.equal(listWallets(store).length, 4);
  assert.equal(legacyOf(store, a.record.address).address, a.record.address);
});

test("Face ID reset: legacy backups revoked too, every wallet and Face ID stay", async () => {
  const { a, b, d, store, mk } = await device();
  await enableFaceId(store, mk, mockAuth());
  const dBefore = JSON.stringify(legacyOf(store, d.record.address));
  await resetPasswordWithMasterKey(store, mk, {
    active: listWallets(store)[0],
    secret: a.secret,
    mode: "key",
    newPassword: NEW_PW,
    iterations: FAST,
    legacy: { wallets: listWallets(store), ops: legacyVaultOps(store) },
  });
  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  await assert.rejects(unlockVaultRecord(legacyOf(store, a.record.address), "password-A"), WrongPasswordError);
  await assert.rejects(unlockVaultRecord(legacyOf(store, b.record.address), "password-B"), WrongPasswordError);
  assert.equal((await unlockVaultRecord(legacyOf(store, b.record.address), NEW_PW)).publicKey.toBase58(), b.record.address);
  assert.equal(JSON.stringify(legacyOf(store, d.record.address)), dBefore);
  assert.equal(store.map.has(MAINNET_RECOVERY_ARCHIVE_KEY), false);
  assert.deepEqual([...(await unlockWithFaceId(store, mockAuth()))], [...mk]);
});

test("forgot password by phrase, lone wallet: no archive, forgotten password opens nothing", async () => {
  const phrase = newMnemonic();
  const secret = parseImportAs(phrase, "phrase");
  const { record } = await createVaultRecord(secret, "password-A", FAST);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(record) });
  await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const out = await recoverKeyringWithSecret(store, {
    wallets: listWallets(store),
    active: listWallets(store)[0],
    secret,
    mode: "phrase",
    newPassword: NEW_PW,
    confirm: "",
    ops: recoveryWalletOps(store),
    iterations: FAST,
  });
  assert.equal(out.keypair.publicKey.toBase58(), record.address);
  assert.equal(store.map.has(MAINNET_RECOVERY_ARCHIVE_KEY), false, "nothing removed, nothing archived");
  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  await assert.rejects(unlockVaultRecord(legacyOf(store, record.address), "password-A"), WrongPasswordError);
  assert.equal((await unlockVaultRecord(legacyOf(store, record.address), NEW_PW)).publicKey.toBase58(), record.address);
});

test("forgot by private key: the phrase backup is never destroyed (kind mismatch stays untouched)", async () => {
  const phrase = newMnemonic();
  const secret = parseImportAs(phrase, "phrase");
  const { record, keypair } = await createVaultRecord(secret, "password-A", FAST);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(record) });
  await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const v1 = store.map.get(MAINNET_VAULT_KEY);
  await recoverKeyringWithSecret(store, {
    wallets: listWallets(store),
    active: listWallets(store)[0],
    secret: parseImportAs(base58Encode(keypair.secretKey), "key"),
    mode: "key",
    newPassword: NEW_PW,
    confirm: "",
    ops: recoveryWalletOps(store),
    iterations: FAST,
  });
  assert.equal(store.map.get(MAINNET_VAULT_KEY), v1, "only copy of the phrase kept");
  await unwrapWithPassword(store, NEW_PW);
});

function useStore(store: FakeStore) {
  lock();
  (globalThis as { localStorage?: unknown }).localStorage = store;
  setAcked();
}

test("unlock: a sealed wallet has no legacy fallback; a waiting wallet still opens with its old password", async () => {
  const { b, d, store } = await device();
  useStore(store);
  // B is sealed: its old per-wallet password must not unlock live, even before any password change.
  setActiveWallet(store, listWallets(store).find((w) => w.address === b.record.address)!.id);
  await assert.rejects(unlockWithPassword("password-B"), WrongPasswordError);
  assert.equal((await unlockWithPassword("password-A")).kind, "unlocked");
  lock();
  // D is waiting (only copy is its legacy vault): the old password still opens just it.
  setActiveWallet(store, listWallets(store).find((w) => w.address === d.record.address)!.id);
  assert.equal((await unlockWithPassword("password-D")).kind, "legacy-only");
  lock();
});

test("unlock: legacy-only device still migrates on first unlock", async () => {
  const a = await legacy("password-A");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  useStore(store);
  const out = await unlockWithPassword("password-A");
  assert.equal(out.kind, "unlocked");
  lock();
  assert.equal((await unlockWithPassword("password-A")).kind, "unlocked");
  lock();
});

test("unlock throttle: 5 wrong pause tries, correct password waits, then works and clears the count", async () => {
  const { store } = await device();
  useStore(store);
  for (let i = 0; i < 4; i++) await assert.rejects(unlockWithPassword("wrong-password"), WrongPasswordError);
  await assert.rejects(unlockWithPassword("wrong-password"), PasswordLockedError);
  await assert.rejects(unlockWithPassword("password-A"), PasswordLockedError, "paused even for the right password");
  // A minute passes (stored timestamp only); nobody is locked out for good.
  const guard = JSON.parse(store.map.get(EXPORT_GUARD_KEY)!);
  store.map.set(EXPORT_GUARD_KEY, JSON.stringify({ ...guard, lockedUntil: Date.now() - 1 }));
  assert.equal((await unlockWithPassword("password-A")).kind, "unlocked");
  assert.equal(store.map.has(EXPORT_GUARD_KEY), false, "success clears the count");
  lock();
});
