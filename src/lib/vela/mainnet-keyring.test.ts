// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import { createVaultRecord, parseImportAs } from "@/lib/vela/mainnet-vault";
import { MAINNET_VAULTS_KEY, addWallet, listWallets } from "@/lib/vela/mainnet-wallets";
import {
  FACE_ID_NO_PRF_MESSAGE,
  FaceIdUnsupportedError,
  faceIdMarkedUnsupported,
  faceIdPending,
  webAuthnPrf,
  MAINNET_KEYRING_KEY,
  MAINNET_WALLETS_V2_KEY,
  changeKeyringPassword,
  disableFaceId,
  enableFaceId,
  faceIdErrText,
  iosMajor,
  migrateWallet,
  newMasterKey,
  openSealed,
  readKeyring,
  readSealed,
  sealSecret,
  startKeyring,
  unlockWithFaceId,
  unwrapWithPassword,
  unwrapWithPrf,
  walletStatus,
  wrapWithPrf,
  writeSealed,
  type PrfAuthenticator,
} from "@/lib/vela/mainnet-keyring";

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

async function legacy(pw: string) {
  const kp = Keypair.generate(); // throwaway, never funded
  const secret = parseImportAs(base58Encode(kp.secretKey), "key");
  const { record } = await createVaultRecord(secret, pw, FAST);
  return { record, secret };
}

function prf(deviceSecret: string, salt: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(deviceSecret).update(salt).digest());
}

function mockAuth(deviceSecret: string, supported = true): PrfAuthenticator {
  return {
    rpId: () => "solportal.test",
    create: async (salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: supported ? prf(deviceSecret, salt) : null, prfEnabled: supported }),
    get: async (_id, salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: supported ? prf(deviceSecret, salt) : null }),
  };
}

async function twoWallets() {
  const a = await legacy("password-A");
  const b = await legacy("password-B");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  addWallet(store, { name: "Joe", vault: b.record });
  return { a, b, store, v1: store.map.get(MAINNET_VAULT_KEY)!, extras: store.map.get(MAINNET_VAULTS_KEY)! };
}

test("keyring: storage keys are frozen", () => {
  assert.equal(MAINNET_KEYRING_KEY, "solportal.mainnet.keyring.v1");
  assert.equal(MAINNET_WALLETS_V2_KEY, "solportal.mainnet.wallets.v2");
});

test("migration: two wallets on different passwords both end up under MK; legacy stores untouched; addresses verified", async () => {
  const { a, b, store, v1, extras } = await twoWallets();
  const [wa, wb] = listWallets(store);
  const started = await startKeyring(store, listWallets(store), wa, "password-A", FAST);
  assert.deepEqual(started.migrated, [a.record.address]);
  assert.deepEqual(started.waiting, [b.record.address]);
  assert.equal(started.keypair.publicKey.toBase58(), a.record.address);
  assert.equal(walletStatus(store, wa), "ready");
  assert.equal(walletStatus(store, wb), "needs-old-password");

  await assert.rejects(migrateWallet(store, started.mk, wb, "password-A"), WrongPasswordError);
  assert.equal(walletStatus(store, wb), "needs-old-password", "a wrong old password writes nothing");
  const kb = await migrateWallet(store, started.mk, wb, "password-B");
  assert.equal(kb.publicKey.toBase58(), b.record.address);

  // A fresh unlock with the app password opens both, each verified against its address.
  const mk = await unwrapWithPassword(store, "password-A");
  const sealed = readSealed(store);
  assert.deepEqual(sealed.map((s) => s.address).sort(), [a.record.address, b.record.address].sort());
  for (const s of sealed) assert.equal((await openSealed(mk, s)).publicKey.toBase58(), s.address);
  await assert.rejects(unwrapWithPassword(store, "password-B"), WrongPasswordError);

  assert.equal(store.map.get(MAINNET_VAULT_KEY), v1, "v1 byte-for-byte");
  assert.equal(store.map.get(MAINNET_VAULTS_KEY), extras, "vaults.v1 byte-for-byte");
});

test("migration: a wrong password writes nothing; same-password wallets move together", async () => {
  const { store } = await twoWallets();
  const before = JSON.stringify([...store.map]);
  await assert.rejects(startKeyring(store, listWallets(store), listWallets(store)[0], "nope-nope", FAST), WrongPasswordError);
  assert.equal(JSON.stringify([...store.map]), before);

  const a = await legacy("same-pass");
  const b = await legacy("same-pass");
  const s2 = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  addWallet(s2, { name: "B", vault: b.record });
  const started = await startKeyring(s2, listWallets(s2), listWallets(s2)[1], "same-pass", FAST);
  assert.deepEqual(started.migrated, [b.record.address, a.record.address]);
  assert.deepEqual(started.waiting, []);
});

test("migration: a sealed copy left by an interrupted attempt (other MK) is re-sealed, not trusted", async () => {
  const { a, b, store } = await twoWallets();
  writeSealed(store, await sealSecret(newMasterKey(), b.secret));
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  assert.deepEqual(started.waiting, [b.record.address]);
  assert.equal(readSealed(store).length, 2, "stale entry kept until the real migration replaces it");
  await migrateWallet(store, started.mk, listWallets(store)[1], "password-B");
  assert.equal(readSealed(store).length, 2);
  for (const s of readSealed(store)) assert.equal((await openSealed(started.mk, s)).publicKey.toBase58(), s.address);
  void a;
});

test("sealed store: unknown entries survive writes; a sealed entry is bound to its address", async () => {
  const store = fakeStore({ [MAINNET_WALLETS_V2_KEY]: JSON.stringify([{ v: 9, future: true }]) });
  const mk = newMasterKey();
  const { secret, record } = await legacy("x-password");
  const sealed = await sealSecret(mk, secret);
  writeSealed(store, sealed);
  assert.ok(store.map.get(MAINNET_WALLETS_V2_KEY)!.includes('"future":true'));
  assert.equal(sealed.address, record.address);
  await assert.rejects(openSealed(mk, { ...sealed, address: Keypair.generate().publicKey.toBase58() }), /couldn't be opened/);
  await assert.rejects(openSealed(newMasterKey(), sealed), /couldn't be opened/);
  await assert.rejects(sealSecret(mk, secret, Keypair.generate().publicKey.toBase58()), /don't match/);
});

test("change password: old one stops working, MK and Face ID copy unchanged", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  await enableFaceId(store, started.mk, mockAuth("dev"));
  const sealedBefore = store.map.get(MAINNET_WALLETS_V2_KEY);
  await assert.rejects(changeKeyringPassword(store, "password-B", "new-password", FAST), WrongPasswordError);
  await changeKeyringPassword(store, "password-A", "new-password", FAST);
  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  const mk = await unwrapWithPassword(store, "new-password");
  assert.deepEqual([...mk], [...started.mk]);
  assert.equal(store.map.get(MAINNET_WALLETS_V2_KEY), sealedBefore);
  assert.ok(readKeyring(store)?.faceId);
  assert.deepEqual([...(await unlockWithFaceId(store, mockAuth("dev")))], [...started.mk]);
});

test("Face ID: PRF wrap/unwrap, wrong device fails, off deletes the copy, unsupported stores nothing", async () => {
  const mk = newMasterKey();
  const salt = new Uint8Array(32).fill(7);
  const wrap = await wrapWithPrf(mk, prf("dev", salt), new Uint8Array([9]), salt, "solportal.test");
  assert.deepEqual([...(await unwrapWithPrf(wrap, prf("dev", salt)))], [...mk]);
  await assert.rejects(unwrapWithPrf(wrap, prf("other", salt)), /didn't match/);
  await assert.rejects(unwrapWithPrf(wrap, new Uint8Array(16)), FaceIdUnsupportedError);

  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  await assert.rejects(enableFaceId(store, started.mk, mockAuth("old-ios", false)), FaceIdUnsupportedError);
  assert.equal(readKeyring(store)?.faceId, undefined);
  await assert.rejects(unlockWithFaceId(store, mockAuth("dev")), /off/);
  await enableFaceId(store, started.mk, mockAuth("dev"));
  assert.equal(readKeyring(store)?.faceId?.rpId, "solportal.test");
  disableFaceId(store);
  assert.equal(readKeyring(store)?.faceId, undefined);
  assert.deepEqual([...(await unwrapWithPassword(store, "password-A"))], [...started.mk], "password copy stays");
});

test("Face ID support helpers", () => {
  assert.equal(iosMajor("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"), 17);
  assert.equal(iosMajor("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1_1 like Mac OS X) AppleWebKit/605.1.15"), 18);
  assert.equal(iosMajor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), null);
  const cancel = new Error("x");
  cancel.name = "NotAllowedError";
  assert.match(faceIdErrText(cancel), /cancelled/);
  assert.match(faceIdErrText(new FaceIdUnsupportedError()), /iOS 18/);
  const exists = new Error("x");
  exists.name = "InvalidStateError";
  assert.match(faceIdErrText(exists), /already/);
  const rp = new Error("x");
  rp.name = "SecurityError";
  assert.match(faceIdErrText(rp), /domain/);
});

/* ---- iOS 18 WebAuthn behaviour (mocked navigator.credentials) ---- */

type Call = { kind: "create" | "get"; options: CredentialCreationOptions | CredentialRequestOptions };

function fakeCred(id: number[], ext: unknown) {
  return { rawId: new Uint8Array(id).buffer, getClientExtensionResults: () => ext };
}

function prfOf(options: CredentialCreationOptions | CredentialRequestOptions): Uint8Array {
  const first = (options.publicKey as { extensions?: { prf?: { eval?: { first?: ArrayBuffer } } } }).extensions?.prf?.eval?.first;
  assert.ok(first instanceof ArrayBuffer, "PRF eval.first is a plain ArrayBuffer");
  assert.equal(first.byteLength, 32);
  return prf("iphone", new Uint8Array(first));
}

/** Installs a fake window/navigator.credentials. `onCreate`/`onGet` decide each ceremony's result. */
function fakeWebAuthn(opts: { onCreate?: (o: CredentialCreationOptions) => Promise<unknown>; onGet?: (o: CredentialRequestOptions) => Promise<unknown> }) {
  const calls: Call[] = [];
  const g = globalThis as unknown as { window?: unknown; navigator?: unknown };
  const prev = { window: g.window, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  const credentials = {
    create: (o: CredentialCreationOptions) => {
      calls.push({ kind: "create", options: o });
      return opts.onCreate ? opts.onCreate(o) : Promise.reject(new Error("no create"));
    },
    get: (o: CredentialRequestOptions) => {
      calls.push({ kind: "get", options: o });
      return opts.onGet ? opts.onGet(o) : Promise.reject(new Error("no get"));
    },
  };
  g.window = { location: { hostname: "solportal.test" } };
  Object.defineProperty(globalThis, "navigator", { value: { credentials }, configurable: true, writable: true });
  return {
    calls,
    restore() {
      g.window = prev.window;
      if (prev.navigator) Object.defineProperty(globalThis, "navigator", prev.navigator);
      else delete (globalThis as { navigator?: unknown }).navigator;
    },
  };
}

test("Face ID setup: create() is called synchronously in the tap, with iOS-compatible options", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const w = fakeWebAuthn({ onCreate: (o) => Promise.resolve(fakeCred([5, 6], { prf: { enabled: true, results: { first: prfOf(o) } } })) });
  try {
    const p = enableFaceId(store, started.mk, webAuthnPrf());
    // Nothing awaited yet: the WebAuthn call must already have happened (Safari user activation).
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].kind, "create");
    const pk = (w.calls[0].options as CredentialCreationOptions).publicKey!;
    assert.deepEqual(pk.rp, { id: "solportal.test", name: "SolPortal" });
    assert.ok(pk.user.id instanceof ArrayBuffer && pk.user.id.byteLength === 16);
    assert.deepEqual(pk.pubKeyCredParams.map((x) => x.alg), [-7, -257]);
    assert.equal(pk.authenticatorSelection?.authenticatorAttachment, "platform");
    assert.equal(pk.authenticatorSelection?.residentKey, "required");
    assert.equal(pk.authenticatorSelection?.userVerification, "required");
    assert.equal(pk.timeout, 60000);
    assert.equal(pk.attestation, "none");
    assert.equal(await p, "on");
    assert.ok(readKeyring(store)?.faceId);
    assert.equal(faceIdPending(store), false);
  } finally {
    w.restore();
  }
});

test("Face ID setup on iOS 18: create gives only prf.enabled, a second tap runs get() and finishes", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const w = fakeWebAuthn({
    onCreate: () => Promise.resolve(fakeCred([7, 7, 7], { prf: { enabled: true } })),
    onGet: (o) => Promise.resolve(fakeCred([7, 7, 7], { prf: { results: { first: prfOf(o) } } })),
  });
  try {
    assert.equal(await enableFaceId(store, started.mk, webAuthnPrf()), "needs-finish");
    assert.equal(w.calls.length, 1, "no get() without a fresh tap");
    assert.equal(readKeyring(store)?.faceId, undefined);
    assert.equal(faceIdPending(store), true);

    const p = enableFaceId(store, started.mk, webAuthnPrf()); // second tap
    assert.equal(w.calls.length, 2, "get() called synchronously in the second tap");
    const req = (w.calls[1].options as CredentialRequestOptions).publicKey!;
    assert.equal(req.userVerification, "required");
    assert.equal(req.rpId, "solportal.test");
    assert.deepEqual([...new Uint8Array(req.allowCredentials![0].id as ArrayBuffer)], [7, 7, 7]);
    assert.equal(await p, "on");
    assert.equal(faceIdPending(store), false);

    // Unlock: get() also runs synchronously, and opens the same MK.
    const u = unlockWithFaceId(store, webAuthnPrf());
    assert.equal(w.calls.length, 3);
    assert.deepEqual([...(await u)], [...started.mk]);
  } finally {
    w.restore();
  }
});

test("Face ID setup: prf.enabled false hides the feature and stores nothing", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const w = fakeWebAuthn({ onCreate: () => Promise.resolve(fakeCred([1], { prf: { enabled: false } })) });
  try {
    await assert.rejects(enableFaceId(store, started.mk, webAuthnPrf()), (e: Error) => e instanceof FaceIdUnsupportedError && e.message === FACE_ID_NO_PRF_MESSAGE);
    assert.equal(readKeyring(store)?.faceId, undefined);
    assert.equal(faceIdPending(store), false);
    assert.equal(faceIdMarkedUnsupported(store), true);
  } finally {
    w.restore();
  }
});

test("Face ID setup: InvalidStateError reuses the existing passkey through get() on the next tap", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const exists = new Error("exists");
  exists.name = "InvalidStateError";
  const w = fakeWebAuthn({
    onCreate: () => Promise.reject(exists),
    onGet: (o) => Promise.resolve(fakeCred([9, 9], { prf: { results: { first: prfOf(o) } } })),
  });
  try {
    assert.equal(await enableFaceId(store, started.mk, webAuthnPrf()), "needs-finish");
    assert.equal(await enableFaceId(store, started.mk, webAuthnPrf()), "on");
    const req = (w.calls[1].options as CredentialRequestOptions).publicKey!;
    assert.deepEqual(req.allowCredentials, [], "discoverable: any SolPortal passkey");
    assert.equal(readKeyring(store)?.faceId?.credentialId, Buffer.from([9, 9]).toString("base64"));
    assert.deepEqual([...(await unlockWithFaceId(store, webAuthnPrf()))], [...started.mk]);
  } finally {
    w.restore();
  }
});

test("Face ID setup: a cancelled prompt (NotAllowedError) changes nothing", async () => {
  const { store } = await twoWallets();
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  const cancel = new Error("cancel");
  cancel.name = "NotAllowedError";
  const w = fakeWebAuthn({ onCreate: () => Promise.reject(cancel) });
  try {
    await assert.rejects(enableFaceId(store, started.mk, webAuthnPrf()), (e: Error) => /cancelled/.test(faceIdErrText(e)));
    assert.equal(faceIdPending(store), false);
    assert.equal(readKeyring(store)?.faceId, undefined);
  } finally {
    w.restore();
  }
});

test("wallet list: entries sealed under the master key parse; legacy entries keep their vault", async () => {
  const { a, store } = await twoWallets();
  const kp = Keypair.generate();
  addWallet(store, { name: "New", address: kp.publicKey.toBase58(), kind: "mnemonic" });
  const list = listWallets(store);
  assert.deepEqual(
    list.map((w) => [w.name, w.vault ? "vault" : "mk", w.kind]),
    [
      ["Mainnet Wallet", "vault", "secretKey"],
      ["Joe", "vault", "secretKey"],
      ["New", "mk", "mnemonic"],
    ],
  );
  assert.throws(() => addWallet(store, { name: "Dup", address: a.record.address, kind: "secretKey" }), /already on this device/);
  // An entry with a bad address is skipped but never dropped on write.
  const raw = JSON.parse(store.map.get(MAINNET_VAULTS_KEY)!) as unknown[];
  store.map.set(MAINNET_VAULTS_KEY, JSON.stringify([...raw, { id: "w_bad", name: "Bad", address: "not-an-address", store: "mk" }]));
  assert.equal(listWallets(store).length, 3);
  addWallet(store, { name: "Another", address: Keypair.generate().publicKey.toBase58(), kind: "secretKey" });
  assert.ok(store.map.get(MAINNET_VAULTS_KEY)!.includes("w_bad"));
});
