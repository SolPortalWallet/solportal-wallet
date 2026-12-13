// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Face ID (BiometricManager): a random device secret in Telegram's secure storage opens
 * a local wrap of the master key, and every other path fails closed to the password. Fake client,
 * throwaway keys, fast PBKDF2 in fixtures (the app's 600k default is encryptVault's).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY } from "@/lib/vela/mainnet-core";
import { createVaultRecord, parseImportAs } from "@/lib/vela/mainnet-vault";
import { listWallets, recoveryWalletOps } from "@/lib/vela/mainnet-wallets";
import { adaptBiometricManager, initBiometricManager, type RawBiometricManager } from "@/lib/telegram/biometric";
import { toB64 } from "../../../extension/src/shared/vault.ts";
import {
  EXPORT_GUARD_KEY,
  MAINNET_KEYRING_KEY,
  MAINNET_RECOVERY_ARCHIVE_KEY,
  TelegramFaceIdError,
  changeKeyringPassword,
  createKeyring,
  deleteKeyring,
  disableTelegramFaceId,
  enableTelegramFaceId,
  newMasterKey,
  readKeyring,
  recoverKeyringWithSecret,
  resetPasswordWithMasterKey,
  sealSecret,
  startKeyring,
  telegramFaceIdEnabled,
  unlockWithTelegramFaceId,
  unwrapWithPassword,
  writeSealed,
  type TelegramBiometricAuth,
} from "@/lib/vela/mainnet-keyring";

const FAST = 1000;
const PW = "solportal-password-1";
const NEW_PW = "brand-new-password-123";

function fakeStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}
type FakeStore = ReturnType<typeof fakeStore>;

/** A Telegram client that behaves like the real one: permission, one secure token, native prompt. */
function fakeClient(input: { type?: "face" | "finger" | "unknown"; granted?: boolean; grantOnAsk?: boolean } = {}) {
  const state = {
    requested: Boolean(input.granted),
    granted: Boolean(input.granted),
    token: "",
    prompts: 0,
    asks: 0,
    cancel: false,
    refuseToken: false,
    settings: 0,
  };
  const auth: TelegramBiometricAuth = {
    type: input.type ?? "face",
    accessRequested: () => state.requested,
    accessGranted: () => state.granted,
    tokenSaved: () => Boolean(state.token),
    requestAccess: async () => {
      state.asks++;
      state.requested = true;
      state.granted = input.grantOnAsk ?? true;
      return state.granted;
    },
    authenticate: async () => {
      state.prompts++;
      return state.cancel || !state.token ? null : state.token;
    },
    updateToken: async (token) => {
      if (state.refuseToken) return false;
      state.token = token;
      return true;
    },
    openSettings: () => void state.settings++,
  };
  return { auth, state };
}

async function device() {
  const store = fakeStore();
  const mk = newMasterKey();
  await createKeyring(store, mk, PW, FAST);
  return { store, mk };
}

const failure = (name: string) => (e: unknown) => e instanceof TelegramFaceIdError && e.failure === name;
const stored = (store: FakeStore) => JSON.stringify([...store.map]);

test("telegram face id: setup then unlock gives back the master key, password still works", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient();
  await enableTelegramFaceId(store, mk, auth);
  assert.equal(telegramFaceIdEnabled(store), true);
  assert.equal(state.asks, 1);
  assert.match(state.token, /^sp1\./);
  assert.deepEqual([...(await unlockWithTelegramFaceId(store, auth))], [...mk]);
  assert.deepEqual([...(await unwrapWithPassword(store, PW))], [...mk]);
});

test("telegram face id: no secret ever lands in local storage", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  const all = stored(store);
  assert.ok(!all.includes(state.token), "device token stored");
  assert.ok(!all.includes(state.token.slice(4)), "device secret stored");
  assert.ok(!all.includes(toB64(mk)), "raw master key stored");
  assert.ok(!all.includes(PW), "password stored");
  const wrap = readKeyring(store)!.tgFaceId!;
  assert.deepEqual(Object.keys(wrap).sort(), ["createdAt", "ct", "iv", "salt", "v"]);
});

test("telegram face id: locked, unverified and denied setup are refused before anything is stored", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient();
  await assert.rejects(enableTelegramFaceId(store, null, auth), failure("locked"));
  assert.equal(state.asks, 0, "locked setup must not even prompt");
  await assert.rejects(enableTelegramFaceId(store, mk, null), failure("unavailable")); // unverified launch
  const denied = fakeClient({ grantOnAsk: false });
  await assert.rejects(enableTelegramFaceId(store, mk, denied.auth), failure("denied"));
  const refused = fakeClient({ granted: true });
  refused.state.refuseToken = true;
  await assert.rejects(enableTelegramFaceId(store, mk, refused.auth), failure("refused"));
  assert.equal(telegramFaceIdEnabled(store), false);
  assert.deepEqual([...(await unwrapWithPassword(store, PW))], [...mk]);
});

test("telegram face id: cancel, revoked permission, foreign and wrong tokens fail closed", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  state.cancel = true;
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("cancelled"));
  state.cancel = false;
  state.granted = false;
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("denied"));
  state.granted = true;
  const real = state.token;
  state.token = "someone-elses-token";
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
  state.token = "sp1." + toB64(newMasterKey());
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
  state.token = real;
  await assert.rejects(unlockWithTelegramFaceId(store, null), failure("unavailable"));
  // Biometric failures never spend or reset password tries.
  assert.equal(store.map.has(EXPORT_GUARD_KEY), false);
  assert.deepEqual([...(await unwrapWithPassword(store, PW))], [...mk]);
});

test("telegram face id: damaged wrap and a swapped password copy never open", async () => {
  const { store, mk } = await device();
  const { auth } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  const ring = readKeyring(store)!;
  const damaged = { ...ring, tgFaceId: { ...ring.tgFaceId!, ct: toB64(new Uint8Array(48)) } };
  store.setItem(MAINNET_KEYRING_KEY, JSON.stringify(damaged));
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
  store.setItem(MAINNET_KEYRING_KEY, JSON.stringify({ ...ring, tgFaceId: { v: 1, salt: "!!", iv: "x", ct: "y", createdAt: 1 } }));
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
  // Same wrap, different password ciphertext (the AAD): stale, not an unlock.
  const other = await device();
  store.setItem(MAINNET_KEYRING_KEY, JSON.stringify({ ...ring, pw: readKeyring(other.store)!.pw }));
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
});

test("telegram face id: a double tap is one prompt", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  state.prompts = 0; // setup's confirmation prompt already happened
  const slow: TelegramBiometricAuth = {
    ...auth,
    authenticate: async (reason) => {
      await new Promise((r) => setTimeout(r, 20));
      return auth.authenticate(reason);
    },
  };
  const [a, b] = await Promise.all([unlockWithTelegramFaceId(store, slow), unlockWithTelegramFaceId(store, slow)]);
  assert.equal(state.prompts, 1);
  assert.deepEqual([...a], [...mk]);
  assert.deepEqual([...b], [...mk]);
});

test("telegram face id: off deletes the wrap first, then the token; a refused token removal still revokes", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  assert.equal(await disableTelegramFaceId(store, auth), true);
  assert.equal(telegramFaceIdEnabled(store), false);
  assert.equal(state.token, "");
  await enableTelegramFaceId(store, mk, auth);
  state.refuseToken = true;
  assert.equal(await disableTelegramFaceId(store, auth), false);
  assert.equal(telegramFaceIdEnabled(store), false);
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("unavailable"));
});

test("telegram face id: password change revokes it, and a reinserted old wrap stays dead", async () => {
  const { store, mk } = await device();
  const { auth } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  const oldWrap = readKeyring(store)!.tgFaceId!;
  await changeKeyringPassword(store, PW, NEW_PW, FAST);
  assert.equal(telegramFaceIdEnabled(store), false);
  const ring = readKeyring(store)!;
  store.setItem(MAINNET_KEYRING_KEY, JSON.stringify({ ...ring, tgFaceId: oldWrap }));
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("stale"));
  assert.deepEqual([...(await unwrapWithPassword(store, NEW_PW))], [...mk]);
});

test("telegram face id: wipe (last wallet removed) leaves nothing to unlock", async () => {
  const { store, mk } = await device();
  const { auth } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  deleteKeyring(store);
  assert.equal(telegramFaceIdEnabled(store), false);
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("unavailable"));
});

test("telegram face id: idle lock wiping the session mid-prompt never wraps zeros", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient();
  const locking: TelegramBiometricAuth = {
    ...auth,
    requestAccess: async (reason) => {
      const granted = await auth.requestAccess(reason);
      mk.fill(0); // the idle lock, wiping the session array in place under the native prompt
      return granted;
    },
  };
  await assert.rejects(enableTelegramFaceId(store, mk, locking), failure("locked"));
  assert.equal(telegramFaceIdEnabled(store), false);
  assert.equal(state.token, "");
  await assert.rejects(enableTelegramFaceId(store, new Uint8Array(32), auth), failure("locked"));
});

test("telegram face id: setup needs one real biometric confirmation", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ granted: true });
  state.cancel = true;
  await assert.rejects(enableTelegramFaceId(store, mk, auth), failure("cancelled"));
  assert.equal(telegramFaceIdEnabled(store), false);
  assert.equal(state.token, "", "unconfirmed secret left in Telegram");
});

test("telegram face id: fingerprint wording on fingerprint devices", async () => {
  const { store, mk } = await device();
  const { auth, state } = fakeClient({ type: "finger", granted: true });
  await enableTelegramFaceId(store, mk, auth);
  state.cancel = true;
  await assert.rejects(unlockWithTelegramFaceId(store, auth), /Fingerprint was cancelled/);
});

/** One real wallet under the keyring, for the reset paths. */
async function walletDevice() {
  const kp = Keypair.generate(); // throwaway, never funded
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, PW, FAST);
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(record) });
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0]!, PW, FAST);
  return { store, mk: started.mk, secret, active: listWallets(store)[0]! };
}

test("telegram face id: forgot-password reset with the master key revokes it", async () => {
  const { store, mk, secret, active } = await walletDevice();
  const { auth } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  await resetPasswordWithMasterKey(store, mk, { active, secret, mode: "key", newPassword: NEW_PW, iterations: FAST });
  assert.equal(telegramFaceIdEnabled(store), false);
  assert.deepEqual([...(await unwrapWithPassword(store, NEW_PW))], [...mk]);
});

test("telegram face id: forgot-password recovery turns it off and never archives the copy", async () => {
  const { store, mk, secret, active } = await walletDevice();
  // A second MK-only wallet, so recovery archives its only copy with the old keyring.
  const other = parseImportAs(base58Encode(Keypair.generate().secretKey), "key");
  writeSealed(store, await sealSecret(mk, other));
  const { addWallet, } = await import("@/lib/vela/mainnet-wallets");
  const { importAddress } = await import("@/lib/vela/mainnet-vault");
  addWallet(store, { name: "Other", address: importAddress(other), kind: "secretKey" });
  const { auth } = fakeClient({ granted: true });
  await enableTelegramFaceId(store, mk, auth);
  const out = await recoverKeyringWithSecret(store, {
    wallets: listWallets(store),
    active,
    secret,
    mode: "key",
    newPassword: NEW_PW,
    confirm: "REMOVE",
    ops: recoveryWalletOps(store),
    iterations: FAST,
  });
  assert.equal(out.faceIdWasOn, true);
  assert.equal(telegramFaceIdEnabled(store), false);
  const archive = store.map.get(MAINNET_RECOVERY_ARCHIVE_KEY) ?? "";
  assert.ok(archive.length > 0, "removed wallet should be archived");
  assert.ok(!archive.includes("tgFaceId"), "archived keyring kept the Telegram Face ID copy");
  await assert.rejects(unlockWithTelegramFaceId(store, auth), failure("unavailable"));
});

/* ---------------- SDK adapter ---------------- */

function rawManager(input: Partial<RawBiometricManager> = {}): RawBiometricManager {
  const m: RawBiometricManager = {
    isInited: true,
    isBiometricAvailable: true,
    biometricType: "face",
    isAccessRequested: true,
    isAccessGranted: true,
    isBiometricTokenSaved: true,
    init: (cb) => cb?.(),
    requestAccess: (_p, cb) => cb?.(true),
    authenticate: (_p, cb) => cb?.(true, "sp1.token"),
    updateBiometricToken: (_t, cb) => cb?.(true),
    openSettings: () => undefined,
    ...input,
  };
  return m;
}

test("biometric adapter: callbacks, cancels, SDK throws and old clients", async () => {
  const ok = adaptBiometricManager(rawManager());
  assert.equal(ok.type, "face");
  assert.equal(await ok.authenticate("Unlock"), "sp1.token");
  assert.equal(await ok.updateToken(""), true);

  const cancelled = adaptBiometricManager(rawManager({ authenticate: (_p, cb) => cb?.(false, null) }));
  assert.equal(await cancelled.authenticate("Unlock"), null);

  const throwing = adaptBiometricManager(
    rawManager({
      authenticate: () => { throw new Error("WebAppBiometricManagerBiometricAccessNotGranted"); },
      requestAccess: () => { throw new Error("WebAppBiometricManagerBiometricsNotAvailable"); },
      updateBiometricToken: () => { throw new Error("WebAppBiometricManagerTokenUpdateRequested"); },
      openSettings: () => { throw new Error("nope"); },
    }),
  );
  assert.equal(await throwing.authenticate("Unlock"), null);
  assert.equal(await throwing.requestAccess("Unlock"), false);
  assert.equal(await throwing.updateToken("x"), false);
  throwing.openSettings(); // never throws

  assert.equal(adaptBiometricManager(rawManager({ biometricType: "finger" })).type, "finger");
  assert.equal(adaptBiometricManager(rawManager({ biometricType: "retina" })).type, "unknown");
  assert.equal(await initBiometricManager(rawManager()), true);
  assert.equal(await initBiometricManager(rawManager({ isBiometricAvailable: false })), false);
  // Below Bot API 7.2 the SDK's init() never calls back and never inits: bounded, then refused.
  const old = rawManager({ isInited: false, isBiometricAvailable: false, init: () => undefined });
  const started = Date.now();
  assert.equal(await initBiometricManager(old), false);
  assert.ok(Date.now() - started < 6_000);
});
