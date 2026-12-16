// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createVaultRecord, parseImportAs, unlockVaultRecord } from "@/lib/vela/mainnet-vault";
import { MAINNET_VAULTS_KEY, PRIMARY_WALLET_ID, addWallet, listWallets } from "@/lib/vela/mainnet-wallets";
import { FaceIdUnsupportedError, MAINNET_KEYRING_KEY, MAINNET_WALLETS_V2_KEY, readKeyring, type PrfAuthenticator } from "@/lib/vela/mainnet-keyring";

const mem = new Map<string, string>();
const store = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
(globalThis as { localStorage?: unknown }).localStorage = store;

const m = await import("@/lib/vela/mainnet");
m.setAcked();

/** Throwaway keys only, never funded. */
async function legacy(pw: string) {
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, pw, 1000);
  return { record, secret, address: record.address };
}

/** Deterministic fake PRF: sha256(deviceSecret || salt), like a real authenticator's HMAC. */
function mockPrf(deviceSecret: string, opts: { prfAtCreate?: boolean; supported?: boolean } = {}): PrfAuthenticator & { gets: number } {
  const out = (salt: Uint8Array) => new Uint8Array(createHash("sha256").update(deviceSecret).update(salt).digest());
  const credId = new Uint8Array(createHash("sha256").update(`cred-${deviceSecret}`).digest()).slice(0, 16);
  const auth = {
    gets: 0,
    rpId: () => "solportal.test",
    async create(salt: Uint8Array) {
      if (opts.supported === false) return { credentialId: credId, prf: null, prfEnabled: false };
      return { credentialId: credId, prf: opts.prfAtCreate ? out(salt) : null, prfEnabled: true };
    },
    async get(_id: Uint8Array | null, salt: Uint8Array) {
      auth.gets++;
      return { credentialId: credId, prf: opts.supported === false ? null : out(salt) };
    },
  };
  return auth;
}

const addr = () => m.getSession()?.publicKey.toBase58() ?? null;

const first = await legacy("first-pass"); // "Mainnet Wallet" (v1)
const joe = await legacy("fee-pass-1"); // "Joe": a different password
const third = await legacy("first-pass"); // same password as the first
mem.set(MAINNET_VAULT_KEY, JSON.stringify(first.record));
const joeEntry = addWallet(store, { name: "Joe", vault: joe.record });
const thirdEntry = addWallet(store, { name: "Third", vault: third.record });
store.setItem("solportal.mainnet.active.v1", PRIMARY_WALLET_ID);
const v1Raw = mem.get(MAINNET_VAULT_KEY);
const extrasRaw = mem.get(MAINNET_VAULTS_KEY);

function legacyUntouched() {
  assert.equal(mem.get(MAINNET_VAULT_KEY), v1Raw, "v1 vault untouched");
  assert.ok(mem.get(MAINNET_VAULTS_KEY)!.startsWith(extrasRaw!.slice(0, -1)), "legacy extras untouched (only appended to)");
}

test("migration: the first unlock sets one password; same-password wallets move, the other waits", async () => {
  assert.equal(m.securityState().keyring, false);
  await assert.rejects(m.unlockWithPassword("nope-nope"), WrongPasswordError);
  assert.equal(mem.has(MAINNET_KEYRING_KEY), false, "a wrong password writes nothing");
  assert.equal(mem.has(MAINNET_WALLETS_V2_KEY), false);

  const out = await m.unlockWithPassword("first-pass");
  assert.equal(out.kind, "unlocked");
  assert.ok(out.kind === "unlocked" && out.started);
  if (out.kind === "unlocked" && out.started) {
    assert.deepEqual(out.started.migrated.sort(), [first.address, third.address].sort());
    assert.deepEqual(out.started.waiting, [joe.address]);
  }
  assert.equal(addr(), first.address);
  const sec = m.securityState();
  assert.equal(sec.keyring, true);
  assert.equal(sec.appUnlocked, true);
  assert.deepEqual(sec.waiting, [joe.address]);
  assert.equal(m.walletNeedsOldPassword(joe.address), true);
  legacyUntouched();
});

test("switch: no password while unlocked; a waiting wallet takes its old password once, then joins", async () => {
  await m.switchWallet(thirdEntry.id);
  assert.equal(addr(), third.address, "opened with the master key, no password");

  await m.switchWallet(joeEntry.id);
  assert.equal(m.getSession(), null, "Joe still needs its old password");
  assert.equal(m.securityState().appUnlocked, true);
  await assert.rejects(m.migrateActiveWallet("first-pass"), WrongPasswordError);
  assert.deepEqual(m.securityState().waiting, [joe.address], "a failed attempt changes nothing");
  await m.migrateActiveWallet("fee-pass-1");
  assert.equal(addr(), joe.address);
  assert.deepEqual(m.securityState().waiting, []);
  legacyUntouched();

  // Both legacy wallets now sit under the master key: one unlock opens all, addresses verified on open.
  m.lock();
  assert.equal(m.getSession(), null);
  assert.equal(m.securityState().appUnlocked, false, "lock wipes the master key");
  const out = await m.unlockWithPassword("first-pass"); // Joe is active: the app password opens him now
  assert.equal(out.kind, "unlocked");
  assert.equal(addr(), joe.address);
  for (const w of listWallets(store)) {
    await m.switchWallet(w.id);
    assert.equal(addr(), w.address, `${w.name} opens without a password`);
  }
});

test("audit M12: an old per-wallet password no longer unlocks a wallet sealed under the keyring", async () => {
  m.lock();
  await m.switchWallet(joeEntry.id);
  await assert.rejects(m.unlockWithPassword("fee-pass-1"), WrongPasswordError, "no live legacy fallback once sealed");
  assert.equal(m.getSession(), null);
  assert.equal(m.securityState().appUnlocked, false);
  await m.switchWallet(PRIMARY_WALLET_ID);
  m.lock();
});

test("add: a new wallet needs no new password and is sealed under the master key", async () => {
  await m.unlockWithPassword("first-pass");
  const kp = Keypair.generate();
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const w = await m.addMainnetWallet("Fresh", secret);
  assert.equal(addr(), kp.publicKey.toBase58());
  assert.equal(w.vault, null, "no per-wallet password vault");
  assert.equal(listWallets(store).find((x) => x.id === w.id)?.kind, "secretKey");
  await assert.rejects(m.addMainnetWallet("Again", secret), /already on this device/);
  legacyUntouched();

  m.lock();
  await assert.rejects(m.addMainnetWallet("Locked", parseImportAs(base58Encode(Keypair.generate().secretKey), "key")), /SolPortal password/);
  await assert.rejects(m.unlockWithPassword("fee-pass-1"), WrongPasswordError, "Fresh has no old password");
  await m.unlockWithPassword("first-pass");
  assert.equal(addr(), kp.publicKey.toBase58());
  await m.switchWallet(PRIMARY_WALLET_ID);
  await m.switchWallet(w.id);
  assert.equal(addr(), kp.publicKey.toBase58());
});

test("change password: rewraps the master key and revokes the legacy backups (audit M12)", async () => {
  const sealedBefore = mem.get(MAINNET_WALLETS_V2_KEY);
  await assert.rejects(m.changeAppPassword("wrong-pass", "brand-new-pass"), WrongPasswordError);
  await assert.rejects(m.changeAppPassword("first-pass", "short"), /at least 12/);
  await assert.rejects(m.changeAppPassword("first-pass", "elevenchars"), /at least 12/, "M4: new passwords need 12+");
  await m.changeAppPassword("first-pass", "brand-new-pass");
  assert.equal(mem.get(MAINNET_WALLETS_V2_KEY), sealedBefore, "wallet secrets untouched");
  m.lock();
  await assert.rejects(m.unlockWithPassword("first-pass"), WrongPasswordError, "active wallet is MK-only, so the old app password no longer opens it");
  await m.unlockWithPassword("brand-new-pass");
  await m.switchWallet(joeEntry.id);
  assert.equal(addr(), joe.address);
  // The legacy backups are the same wallets under the new password, at full PBKDF2 strength;
  // the old app and per-wallet passwords open none of them.
  for (const [address, oldPw] of [[first.address, "first-pass"], [joe.address, "fee-pass-1"], [third.address, "first-pass"]] as const) {
    const vault = listWallets(store).find((w) => w.address === address)!.vault!;
    assert.equal(vault.blob.iterations, 600_000);
    assert.equal((await unlockVaultRecord(vault, "brand-new-pass")).publicKey.toBase58(), address);
    await assert.rejects(unlockVaultRecord(vault, oldPw), WrongPasswordError);
  }
});

test("Face ID: wraps the master key with a mocked PRF output; password stays the fallback", async () => {
  const device = mockPrf("device-A");
  assert.equal(await m.turnOnFaceId(device), "needs-finish", "iOS 18: create gives no PRF output");
  assert.equal(device.gets, 0, "no get() without a second tap");
  assert.equal(m.securityState().faceIdPending, true);
  assert.equal(await m.turnOnFaceId(device), "on");
  assert.equal(m.securityState().faceId, true);
  assert.equal(m.securityState().faceIdPending, false);
  assert.equal(device.gets, 1, "Safari-style: PRF output comes from the first get");
  m.lock();
  const out = await m.unlockWithFaceIdNow(device);
  assert.equal(out.kind, "unlocked");
  assert.equal(addr(), joe.address);

  m.lock();
  await assert.rejects(m.unlockWithFaceIdNow(mockPrf("other-device")), /didn't match/);
  assert.equal(m.getSession(), null);
  await m.unlockWithPassword("brand-new-pass");
  assert.equal(addr(), joe.address, "password works with Face ID on");

  // Change password keeps the Face ID copy.
  await m.changeAppPassword("brand-new-pass", "third-pass-99");
  m.lock();
  await m.unlockWithFaceIdNow(device);
  assert.equal(addr(), joe.address);

  m.turnOffFaceId();
  assert.equal(readKeyring(store)?.faceId, undefined, "turn off deletes the wrapped copy");
  m.lock();
  await assert.rejects(m.unlockWithFaceIdNow(device), /off/);
  await m.unlockWithPassword("third-pass-99");
  assert.equal(addr(), joe.address);
});

test("Face ID: PRF unsupported (older iOS) -> nothing stored, password only", async () => {
  await assert.rejects(m.turnOnFaceId(mockPrf("old-iphone", { supported: false })), FaceIdUnsupportedError);
  assert.equal(m.securityState().faceId, false);
  m.lock();
  await assert.rejects(m.unlockWithFaceIdNow(mockPrf("old-iphone")), /off/);
  await m.unlockWithPassword("third-pass-99");
  assert.equal(addr(), joe.address);
  // PRF output at creation (some authenticators) also works.
  assert.equal(await m.turnOnFaceId(mockPrf("device-B", { prfAtCreate: true })), "on");
  m.lock();
  await m.unlockWithFaceIdNow(mockPrf("device-B"));
  assert.equal(addr(), joe.address);
});

test("idle lock wipes the master key and the wallet key", () => {
  assert.ok(m.getSession());
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + m.IDLE_LOCK_MS + 1000;
    assert.equal(m.lockIfIdle(), true);
    assert.equal(m.getSession(), null);
    assert.equal(m.securityState().appUnlocked, false);
  } finally {
    Date.now = realNow;
  }
});

test("remove: deletes one wallet's copies only; the last one clears the password record", async () => {
  m.removeWalletFromDevice(joeEntry.id);
  assert.equal(listWallets(store).some((w) => w.address === joe.address), false);
  assert.equal(mem.get(MAINNET_WALLETS_V2_KEY)!.includes(joe.address), false);
  assert.equal(JSON.parse(mem.get(MAINNET_VAULT_KEY)!).address, first.address, "v1 still the same wallet (re-encrypted by the password changes)");
  await m.unlockWithPassword("third-pass-99");
  for (const w of listWallets(store)) {
    await m.switchWallet(w.id);
    assert.equal(addr(), w.address);
  }
  for (const w of listWallets(store)) m.removeWalletFromDevice(w.id);
  assert.equal(mem.has(MAINNET_KEYRING_KEY), false);
  assert.equal(mem.has(MAINNET_WALLETS_V2_KEY), false);

  // New user: the first wallet asks for the app password once.
  const kp = Keypair.generate();
  await m.createFirstWallet(parseImportAs(base58Encode(kp.secretKey), "key"), "new-user-pass");
  assert.equal(addr(), kp.publicKey.toBase58());
  assert.equal(m.securityState().keyring, true);
  assert.equal(mem.has(MAINNET_VAULT_KEY), false, "new wallets don't create a per-wallet vault");
  m.lock();
  await m.unlockWithPassword("new-user-pass");
  assert.equal(addr(), kp.publicKey.toBase58());
  m.lock();
});
