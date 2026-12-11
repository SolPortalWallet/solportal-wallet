// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, WrongPasswordError } from "@/lib/vela/mainnet-core";
import {
  RECOVERY_KEY_MISMATCH,
  RECOVERY_PHRASE_MISMATCH,
  RecoveryMismatchError,
  createVaultRecord,
  importAddress,
  newMnemonic,
  parseImportAs,
  recoveryMatches,
  unlockVaultRecord,
  verifyRecoverySecret,
} from "@/lib/vela/mainnet-vault";
import { MAINNET_ACTIVE_KEY, MAINNET_VAULTS_KEY, PRIMARY_WALLET_ID, addWallet, listWallets, recoveryWalletOps, type MainnetWallet } from "@/lib/vela/mainnet-wallets";
import {
  FACE_ID_PENDING_KEY,
  MAINNET_KEYRING_KEY,
  MAINNET_RECOVERY_ARCHIVE_KEY,
  MAINNET_WALLETS_V2_KEY,
  RECOVERY_CONFIRM_WORD,
  RecoveryConfirmRequiredError,
  enableFaceId,
  migrateWallet,
  openSealed,
  planRecovery,
  readKeyring,
  readSealed,
  recoverKeyringWithSecret,
  resetPasswordWithMasterKey,
  sealSecret,
  sealedFor,
  startKeyring,
  unlockWithFaceId,
  unwrapWithPassword,
  walletStatus,
  writeSealed,
  type PrfAuthenticator,
  type RecoveryArchiveEntry,
} from "@/lib/vela/mainnet-keyring";

const FAST = 1000;
const NEW_PW = "brand-new-password-123";

type FakeStore = ReturnType<typeof fakeStore>;

function fakeStore(init: Record<string, string> = {}, failOn?: (key: string) => boolean) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    failOn,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem(k: string, v: string) {
      if (this.failOn?.(k)) throw new Error("QuotaExceededError");
      m.set(k, String(v));
    },
    removeItem: (k: string) => void m.delete(k),
  };
}

function snapshot(store: FakeStore): string {
  return JSON.stringify([...store.map].sort(([a], [b]) => a.localeCompare(b)));
}

function prf(deviceSecret: string, salt: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(deviceSecret).update(salt).digest());
}

function mockAuth(deviceSecret: string): PrfAuthenticator {
  return {
    rpId: () => "solportal.test",
    create: async (salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: prf(deviceSecret, salt), prfEnabled: true }),
    get: async (_id, salt) => ({ credentialId: new Uint8Array([1, 2, 3, 4]), prf: prf(deviceSecret, salt) }),
  };
}

async function legacy(pw: string) {
  const kp = Keypair.generate(); // throwaway, never funded
  const key = base58Encode(kp.secretKey);
  const secret = parseImportAs(key, "key");
  const { record } = await createVaultRecord(secret, pw, FAST);
  return { record, secret, key };
}

/**
 * A device after the one-password update:
 * - A: primary (v1 vault, password-A), sealed under MK, active.
 * - B: extra with its own legacy vault (password-B), migrated under MK.
 * - C: extra added while unlocked (mnemonic, MK only: no other copy).
 */
async function device() {
  const a = await legacy("password-A");
  const b = await legacy("password-B");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  addWallet(store, { name: "Bee", vault: b.record });
  const started = await startKeyring(store, listWallets(store), listWallets(store)[0], "password-A", FAST);
  await migrateWallet(store, started.mk, listWallets(store)[1], "password-B");
  const phrase = newMnemonic();
  const cSecret = parseImportAs(phrase, "phrase");
  const cAddress = importAddress(cSecret);
  writeSealed(store, await sealSecret(started.mk, cSecret, cAddress));
  addWallet(store, { name: "Cee", address: cAddress, kind: "mnemonic" });
  store.setItem(MAINNET_ACTIVE_KEY, PRIMARY_WALLET_ID);
  const [wa, wb, wc] = listWallets(store);
  return { a, b, phrase, cSecret, cAddress, store, mk: started.mk, wa, wb, wc };
}

function rawExtras(store: FakeStore): { id: string; vault?: unknown }[] {
  return JSON.parse(store.map.get(MAINNET_VAULTS_KEY) ?? "[]") as { id: string; vault?: unknown }[];
}

function archive(store: FakeStore): RecoveryArchiveEntry[] {
  return JSON.parse(store.map.get(MAINNET_RECOVERY_ARCHIVE_KEY) ?? "[]") as RecoveryArchiveEntry[];
}

test("recovery: archive key is frozen", () => {
  assert.equal(MAINNET_RECOVERY_ARCHIVE_KEY, "solportal.mainnet.recovery-archive.v1");
  assert.equal(RECOVERY_CONFIRM_WORD, "REMOVE");
});

test("match check: the right phrase or key matches, a wrong (but valid) one doesn't", async () => {
  const { a, phrase, cAddress } = await device();
  assert.equal(recoveryMatches(a.secret, a.record.address), true);
  assert.equal(recoveryMatches(parseImportAs(phrase, "phrase"), cAddress), true);
  assert.equal(recoveryMatches(a.secret, cAddress), false);
  assert.equal(recoveryMatches(a.secret, ""), false);

  assert.deepEqual(verifyRecoverySecret(a.key, "key", a.record.address), a.secret);
  assert.deepEqual(verifyRecoverySecret(`  ${phrase}  `, "phrase", cAddress), { kind: "mnemonic", phrase });
  assert.throws(() => verifyRecoverySecret(a.key, "key", cAddress), (e: Error) => e instanceof RecoveryMismatchError && e.message === RECOVERY_KEY_MISMATCH);
  assert.throws(() => verifyRecoverySecret(newMnemonic(), "phrase", cAddress), (e: Error) => e instanceof RecoveryMismatchError && e.message === RECOVERY_PHRASE_MISMATCH);
  // Wrong tab / garbage: the import parser's own errors, not a mismatch.
  assert.throws(() => verifyRecoverySecret(phrase, "key", cAddress), /Recovery phrase tab/);
  assert.throws(() => verifyRecoverySecret("not a real phrase at all one two three four five six", "phrase", cAddress), /isn't valid/);
});

test("mismatch: a phrase/key for another wallet writes nothing (both paths)", async () => {
  const { a, b, store, wa, mk } = await device();
  const before = snapshot(store);
  await assert.rejects(
    recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: b.secret, mode: "key", newPassword: NEW_PW, confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST }),
    (e: Error) => e instanceof RecoveryMismatchError && e.message === RECOVERY_KEY_MISMATCH,
  );
  assert.equal(snapshot(store), before);
  await assert.rejects(resetPasswordWithMasterKey(store, mk, { active: wa, secret: b.secret, mode: "key", newPassword: NEW_PW, iterations: FAST }), RecoveryMismatchError);
  assert.equal(snapshot(store), before);
  void a;
});

test("confirm: missing or wrong REMOVE writes nothing; too-short password writes nothing", async () => {
  const { a, store, wa } = await device();
  const before = snapshot(store);
  for (const confirm of ["", "remove", "REMOVE ", "Remove", "DELETE"]) {
    await assert.rejects(
      recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, confirm, ops: recoveryWalletOps(store), iterations: FAST }),
      (e: Error) => e instanceof RecoveryConfirmRequiredError && e.count === 2,
    );
    assert.equal(snapshot(store), before, `confirm=${JSON.stringify(confirm)} wrote something`);
  }
  await assert.rejects(
    recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: a.secret, mode: "key", newPassword: "short", confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST }),
    /at least/,
  );
  assert.equal(snapshot(store), before);
});

test("confirm: a lone wallet needs no REMOVE", async () => {
  const a = await legacy("password-A");
  const store = fakeStore({ [MAINNET_VAULT_KEY]: JSON.stringify(a.record) });
  const [wa] = listWallets(store);
  await startKeyring(store, listWallets(store), wa, "password-A", FAST);
  const out = await recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, confirm: "", ops: recoveryWalletOps(store), iterations: FAST });
  assert.deepEqual(out.removed, []);
  assert.deepEqual(out.kept, []);
  assert.equal(out.keypair.publicKey.toBase58(), a.record.address);
  await unwrapWithPassword(store, NEW_PW);
});

test("reset without Face ID: active backup re-encrypted (old password revoked), kept copy byte for byte; archive holds only the removed wallet; new password opens active", async () => {
  const { a, b, store, wa, wb, wc, cAddress, mk: oldMk } = await device();
  await enableFaceId(store, oldMk, mockAuth("dev"));
  const v1 = store.map.get(MAINNET_VAULT_KEY);
  const oldRingRaw = store.map.get(MAINNET_KEYRING_KEY)!;
  const oldSealed = readSealed(store);
  assert.equal(oldSealed.length, 3);
  const legacyEntryB = JSON.stringify(rawExtras(store).find((e) => e.id === wb.id));

  const out = await recoverKeyringWithSecret(store, {
    wallets: listWallets(store),
    active: wa,
    secret: a.secret,
    mode: "key",
    newPassword: NEW_PW,
    confirm: RECOVERY_CONFIRM_WORD,
    ops: recoveryWalletOps(store),
    iterations: FAST,
  });

  // Audit M12: the active wallet's v1 backup is the same wallet under the NEW password; the
  // forgotten password no longer opens it. A kept wallet's only copy stays byte for byte.
  assert.notEqual(store.map.get(MAINNET_VAULT_KEY), v1);
  const v1Now = JSON.parse(store.map.get(MAINNET_VAULT_KEY)!);
  assert.equal(v1Now.address, a.record.address);
  assert.equal(v1Now.kind, a.record.kind);
  assert.equal((await unlockVaultRecord(v1Now, NEW_PW)).publicKey.toBase58(), a.record.address);
  await assert.rejects(unlockVaultRecord(v1Now, "password-A"), WrongPasswordError);
  assert.equal(JSON.stringify(rawExtras(store).find((e) => e.id === wb.id)), legacyEntryB, "B's own vault entry byte for byte");

  // Wallet list: A and B kept, C (no other copy) removed.
  assert.deepEqual(
    listWallets(store).map((w) => w.address),
    [a.record.address, b.record.address],
  );
  assert.deepEqual(out.removed, [cAddress]);
  assert.deepEqual(out.kept, [b.record.address]);
  assert.equal(out.faceIdWasOn, true);
  assert.equal(store.map.get(MAINNET_ACTIVE_KEY), PRIMARY_WALLET_ID);

  // Archive: only the removed wallet's only copy, with the old record that opens it. The active
  // and kept wallets are not archived, so the forgotten password reaches nothing else.
  const arc = archive(store);
  assert.equal(arc.length, 1);
  assert.equal(arc[0].reason, "forgot-password");
  assert.equal(JSON.stringify(arc[0].keyring), oldRingRaw);
  assert.deepEqual(arc[0].sealed, oldSealed.filter((e) => e.address === cAddress));
  assert.deepEqual(arc[0].removed, [{ id: wc.id, name: wc.name, address: cAddress }]);
  assert.ok(!JSON.stringify(arc[0]).includes(a.key), "no plain secret in the archive");
  // The removed copy still opens with the OLD password (that is the point of keeping it).
  const oldBlob = arc[0].keyring!.pw;
  const archivedStore = fakeStore({ [MAINNET_KEYRING_KEY]: JSON.stringify({ v: 1, createdAt: 1, pw: oldBlob }) });
  const archivedMk = await unwrapWithPassword(archivedStore, "password-A");
  for (const s of arc[0].sealed) assert.equal((await openSealed(archivedMk, s)).publicKey.toBase58(), s.address);

  // New password opens the active wallet; the forgotten one doesn't. Face ID is off.
  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  const newMk = await unwrapWithPassword(store, NEW_PW);
  assert.deepEqual([...newMk], [...out.mk]);
  assert.equal(readSealed(store).length, 1);
  assert.equal((await openSealed(newMk, sealedFor(store, a.record.address)!)).publicKey.toBase58(), a.record.address);
  assert.equal(out.keypair.publicKey.toBase58(), a.record.address);
  assert.equal(readKeyring(store)?.faceId, undefined);
  assert.equal(store.map.has(FACE_ID_PENDING_KEY), false);

  // B asks for its own old password once, and then lives under the new MK.
  const [, wb2] = listWallets(store);
  assert.equal(walletStatus(store, wb2), "needs-old-password");
  await migrateWallet(store, newMk, wb2, "password-B");
  assert.equal(walletStatus(store, wb2), "ready");
  assert.equal(JSON.parse(store.map.get(MAINNET_VAULT_KEY)!).address, a.record.address);
});

test("reset: unknown entries in the sealed list survive; a reset that removes nothing archives nothing", async () => {
  const { a, store, wa } = await device();
  const raw = JSON.parse(store.map.get(MAINNET_WALLETS_V2_KEY)!) as unknown[];
  store.map.set(MAINNET_WALLETS_V2_KEY, JSON.stringify([{ v: 9, future: true }, ...raw]));
  await recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST });
  assert.ok(store.map.get(MAINNET_WALLETS_V2_KEY)!.includes('"future":true'));
  await recoverKeyringWithSecret(store, { wallets: listWallets(store), active: listWallets(store)[0], secret: a.secret, mode: "key", newPassword: "another-password-456", confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST });
  const arc = archive(store);
  assert.equal(arc.length, 1, "the second reset removed nothing, so it archived nothing (audit M12)");
  await unwrapWithPassword(store, "another-password-456");
  await assert.rejects(unwrapWithPassword(store, NEW_PW), WrongPasswordError);
});

test("reset from a non-primary wallet (phrase): primary is never removed", async () => {
  const { a, b, store, wc, phrase, cAddress } = await device();
  const v1 = store.map.get(MAINNET_VAULT_KEY);
  store.setItem(MAINNET_ACTIVE_KEY, wc.id);
  const secret = verifyRecoverySecret(phrase, "phrase", cAddress);
  const out = await recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wc, secret, mode: "phrase", newPassword: NEW_PW, confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST });
  assert.deepEqual(out.removed, []);
  assert.deepEqual(out.kept.sort(), [a.record.address, b.record.address].sort());
  assert.deepEqual(
    listWallets(store).map((w) => w.address),
    [a.record.address, b.record.address, cAddress],
  );
  assert.equal(store.map.get(MAINNET_VAULT_KEY), v1);
  assert.equal(store.map.get(MAINNET_ACTIVE_KEY), wc.id);
  const mk = await unwrapWithPassword(store, NEW_PW);
  assert.equal((await openSealed(mk, sealedFor(store, cAddress)!)).publicKey.toBase58(), cAddress);
});

test("plan: the primary wallet always counts as kept, even without a parsed vault", () => {
  const addr = () => Keypair.generate().publicKey.toBase58();
  const wallets: MainnetWallet[] = [
    { id: PRIMARY_WALLET_ID, name: "P", address: addr(), kind: "secretKey", vault: null, primary: true },
    { id: "w_mk", name: "M", address: addr(), kind: "mnemonic", vault: null, primary: false },
    { id: "w_act", name: "A", address: addr(), kind: "mnemonic", vault: null, primary: false },
  ];
  const plan = planRecovery(wallets, wallets[2].address);
  assert.equal(plan.needsConfirm, true);
  assert.deepEqual(
    plan.others.map((o) => [o.id, o.keepsOldCopy]),
    [
      [PRIMARY_WALLET_ID, true],
      ["w_mk", false],
    ],
  );
  assert.deepEqual(planRecovery([wallets[2]], wallets[2].address), { others: [], needsConfirm: false });
});

test("failed save rolls back every key byte for byte", async () => {
  for (const failKey of [MAINNET_RECOVERY_ARCHIVE_KEY, MAINNET_WALLETS_V2_KEY, MAINNET_KEYRING_KEY, MAINNET_VAULT_KEY, MAINNET_VAULTS_KEY, MAINNET_ACTIVE_KEY]) {
    const { a, store, wa, mk } = await device();
    await enableFaceId(store, mk, mockAuth("dev"));
    const before = snapshot(store);
    store.failOn = (k) => k === failKey;
    await assert.rejects(
      recoverKeyringWithSecret(store, { wallets: listWallets(store), active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, confirm: RECOVERY_CONFIRM_WORD, ops: recoveryWalletOps(store), iterations: FAST }),
      /Nothing was changed/,
      `failing ${failKey}`,
    );
    store.failOn = undefined;
    assert.equal(snapshot(store), before, `rollback after failing ${failKey}`);
    // The forgotten password and Face ID still work exactly as before.
    assert.deepEqual([...(await unwrapWithPassword(store, "password-A"))], [...mk]);
    assert.deepEqual([...(await unlockWithFaceId(store, mockAuth("dev")))], [...mk]);
  }
});

test("Face ID path: every wallet, every sealed copy and Face ID stay; new password opens all; old one doesn't", async () => {
  const { a, b, store, wa, cAddress, mk: oldMk } = await device();
  await enableFaceId(store, oldMk, mockAuth("dev"));
  const ringBefore = readKeyring(store)!;
  const sealedBefore = store.map.get(MAINNET_WALLETS_V2_KEY);
  const extrasBefore = store.map.get(MAINNET_VAULTS_KEY);
  const v1 = store.map.get(MAINNET_VAULT_KEY);

  const mk = await unlockWithFaceId(store, mockAuth("dev"));
  await resetPasswordWithMasterKey(store, mk, { active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, iterations: FAST });

  assert.equal(store.map.get(MAINNET_WALLETS_V2_KEY), sealedBefore);
  assert.equal(store.map.get(MAINNET_VAULTS_KEY), extrasBefore);
  assert.equal(store.map.get(MAINNET_VAULT_KEY), v1);
  assert.equal(store.map.has(MAINNET_RECOVERY_ARCHIVE_KEY), false);
  const ring = readKeyring(store)!;
  assert.deepEqual(ring.faceId, ringBefore.faceId, "Face ID copy unchanged");
  assert.equal(ring.createdAt, ringBefore.createdAt);
  assert.deepEqual(listWallets(store).map((w) => w.address), [a.record.address, b.record.address, cAddress]);

  await assert.rejects(unwrapWithPassword(store, "password-A"), WrongPasswordError);
  const viaPw = await unwrapWithPassword(store, NEW_PW);
  assert.deepEqual([...viaPw], [...oldMk]);
  for (const s of readSealed(store)) assert.equal((await openSealed(viaPw, s)).publicKey.toBase58(), s.address);
  assert.deepEqual([...(await unlockWithFaceId(store, mockAuth("dev")))], [...oldMk]);
});

test("Face ID path: a master key that isn't this keyring's, or a wallet not under MK, writes nothing", async () => {
  const { a, store, wa, mk } = await device();
  await enableFaceId(store, mk, mockAuth("dev"));
  const before = snapshot(store);
  const wrongMk = new Uint8Array(32).fill(3);
  await assert.rejects(resetPasswordWithMasterKey(store, wrongMk, { active: wa, secret: a.secret, mode: "key", newPassword: NEW_PW, iterations: FAST }), /couldn't be opened/);
  assert.equal(snapshot(store), before);
  await assert.rejects(resetPasswordWithMasterKey(store, mk, { active: wa, secret: a.secret, mode: "key", newPassword: "short", iterations: FAST }), /at least/);
  assert.equal(snapshot(store), before);

  // A wallet still waiting for its old password has no sealed copy: refuse, nothing written.
  const d = await legacy("password-D");
  addWallet(store, { name: "Dee", vault: d.record });
  const wd = listWallets(store).find((w) => w.address === d.record.address)!;
  const before2 = snapshot(store);
  await assert.rejects(resetPasswordWithMasterKey(store, mk, { active: wd, secret: d.secret, mode: "key", newPassword: NEW_PW, iterations: FAST }), /isn't under your SolPortal password/);
  assert.equal(snapshot(store), before2);
});

test("wallet ops: the primary wallet can't be removed through a reset; the key list covers what they write", async () => {
  const { store, wb } = await device();
  const ops = recoveryWalletOps(store);
  assert.deepEqual(ops.keys.sort(), [MAINNET_ACTIVE_KEY, MAINNET_VAULT_KEY, MAINNET_VAULTS_KEY].sort());
  const v1 = store.map.get(MAINNET_VAULT_KEY);
  assert.throws(() => ops.removeWallet(PRIMARY_WALLET_ID), /never removed/);
  assert.equal(store.map.get(MAINNET_VAULT_KEY), v1);
  assert.throws(() => ops.setActive("w_nope"), /isn't on this device/);
  ops.setActive(wb.id);
  assert.equal(store.map.get(MAINNET_ACTIVE_KEY), wb.id);
});
