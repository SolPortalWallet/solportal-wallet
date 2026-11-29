/**
 * One SolPortal password for every Mainnet Wallet (Phantom-style), plus Face ID unlock.
 * Pure logic over a KeyValueStore and WebCrypto, so the unit tests run it with a fake store.
 *
 * MODEL
 * - A random 256-bit master key (MK) protects every wallet secret. MK itself is only ever stored
 *   wrapped: (a) by the app password (PBKDF2-SHA256 600k -> AES-GCM, the same vault format as
 *   before) and optionally (b) by a Face ID passkey's WebAuthn PRF output (HKDF-SHA256 -> AES-GCM).
 * - Each wallet's secret is sealed under MK (AES-GCM, the address as associated data) in
 *   MAINNET_WALLETS_V2_KEY. A sealed entry is written only after it decrypts back to the same address.
 *
 * STORAGE CONTRACT
 * - The legacy stores ("solportal.mainnet.vault.v1" and "solportal.mainnet.vaults.v1") are NEVER
 *   rewritten or deleted by this module. They stay on the device, read-only, as a backup that the
 *   old per-wallet passwords still open. Only the typed REMOVE flow deletes a wallet's copies.
 * - Never change the key names below. Unknown entries under MAINNET_WALLETS_V2_KEY are kept on write.
 */
import type { Keypair } from "@solana/web3.js";
import { keypairFromStored, type StoredSecret } from "../../../extension/src/shared/keys.ts";
import { decryptVault, encryptVault, fromB64, toB64, WrongPasswordError, type VaultBlob } from "../../../extension/src/shared/vault.ts";
import { MIN_PASSWORD, unlockVaultRecord } from "@/lib/vela/mainnet-core";
import type { KeyValueStore, MainnetWallet } from "@/lib/vela/mainnet-wallets";

/** Never change these values. */
export const MAINNET_KEYRING_KEY = "solportal.mainnet.keyring.v1";
export const MAINNET_WALLETS_V2_KEY = "solportal.mainnet.wallets.v2";
/** "Turn on Face ID?" card dismissed. Safe to lose (the card shows again). */
export const FACE_ID_OFFER_KEY = "solportal.mainnet.faceid-offer.v1";

const FACE_ID_INFO = "solportal.mainnet.faceid.v1";
export const FACE_ID_IOS_MESSAGE = "Face ID unlock needs iOS 18 or later. Your password still works.";

export type FaceIdWrap = {
  v: 1;
  /** base64 WebAuthn credential id */
  credentialId: string;
  /** base64 32-byte PRF input (also the HKDF salt) */
  prfSalt: string;
  iv: string;
  ct: string;
  rpId: string;
  createdAt: number;
};

export type KeyringRecord = {
  v: 1;
  createdAt: number;
  /** MK (base64) encrypted by the app password. */
  pw: VaultBlob;
  faceId?: FaceIdWrap;
};

export type SealedWallet = {
  v: 2;
  address: string;
  kind: StoredSecret["kind"];
  iv: string;
  ct: string;
  at: number;
};

/* ---------------- master key ---------------- */

export function newMasterKey(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(32));
}

export function wipe(bytes: Uint8Array | null | undefined): void {
  bytes?.fill(0);
}

async function aesKey(raw: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error("Bad key length.");
  return globalThis.crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, usage);
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/* ---------------- keyring (MK wrapped by password / Face ID) ---------------- */

export function readKeyring(store: KeyValueStore): KeyringRecord | null {
  try {
    const raw = store.getItem(MAINNET_KEYRING_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<KeyringRecord>;
    if (r && r.v === 1 && r.pw && typeof r.pw.ct === "string") return r as KeyringRecord;
    return null;
  } catch {
    return null;
  }
}

export function hasKeyring(store: KeyValueStore): boolean {
  try {
    return store.getItem(MAINNET_KEYRING_KEY) !== null;
  } catch {
    return false;
  }
}

function writeKeyring(store: KeyValueStore, record: KeyringRecord): void {
  const json = JSON.stringify(record);
  store.setItem(MAINNET_KEYRING_KEY, json);
  if (store.getItem(MAINNET_KEYRING_KEY) !== json) throw new Error("This browser wouldn't save your password (private mode?).");
}

async function wrapWithPassword(mk: Uint8Array, password: string, iterations?: number): Promise<VaultBlob> {
  if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  return encryptVault(toB64(mk), password, iterations);
}

/** Creates the keyring. Refuses to overwrite one that exists (that would orphan the wallets sealed under it). */
export async function createKeyring(store: KeyValueStore, mk: Uint8Array, password: string, iterations?: number): Promise<KeyringRecord> {
  if (hasKeyring(store)) throw new Error("A SolPortal password is already set on this device.");
  const record: KeyringRecord = { v: 1, createdAt: Date.now(), pw: await wrapWithPassword(mk, password, iterations) };
  // Prove it opens before it is stored.
  const back = await decryptVault(record.pw, password);
  if (back !== toB64(mk)) throw new Error("Couldn't verify the new password. Nothing was changed.");
  writeKeyring(store, record);
  return record;
}

/** MK from the app password. Throws WrongPasswordError. */
export async function unwrapWithPassword(store: KeyValueStore, password: string): Promise<Uint8Array> {
  const ring = readKeyring(store);
  if (!ring) throw new Error("No SolPortal password is set on this device yet.");
  const mk = fromB64(await decryptVault(ring.pw, password));
  if (mk.length !== 32) throw new Error("The password record is damaged. Nothing was changed.");
  return mk;
}

/** Re-wraps MK with a new password. Wallet secrets and the Face ID copy are untouched. */
export async function changeKeyringPassword(store: KeyValueStore, current: string, next: string, iterations?: number): Promise<void> {
  const ring = readKeyring(store);
  if (!ring) throw new Error("No SolPortal password is set on this device yet.");
  const mk = await unwrapWithPassword(store, current);
  try {
    const pw = await wrapWithPassword(mk, next, iterations);
    if ((await decryptVault(pw, next)) !== toB64(mk)) throw new Error("Couldn't verify the new password. Nothing was changed.");
    writeKeyring(store, { ...ring, pw });
  } finally {
    wipe(mk);
  }
}

/** Removes the keyring. Only for the explicit removal of the LAST wallet on the device. */
export function deleteKeyring(store: KeyValueStore): void {
  store.removeItem(MAINNET_KEYRING_KEY);
}

/* ---------------- wallet secrets sealed under MK ---------------- */

function readRawSealed(store: KeyValueStore): unknown[] {
  try {
    const raw = store.getItem(MAINNET_WALLETS_V2_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function parseSealed(item: unknown): SealedWallet | null {
  if (!item || typeof item !== "object") return null;
  const s = item as Partial<SealedWallet>;
  if (s.v !== 2 || typeof s.address !== "string" || typeof s.iv !== "string" || typeof s.ct !== "string") return null;
  return s as SealedWallet;
}

export function readSealed(store: KeyValueStore): SealedWallet[] {
  return readRawSealed(store)
    .map(parseSealed)
    .filter((s): s is SealedWallet => s !== null);
}

export function sealedFor(store: KeyValueStore, address: string): SealedWallet | null {
  return readSealed(store).find((s) => s.address === address) ?? null;
}

function writeRawSealed(store: KeyValueStore, list: unknown[]): void {
  const json = JSON.stringify(list);
  store.setItem(MAINNET_WALLETS_V2_KEY, json);
  if (store.getItem(MAINNET_WALLETS_V2_KEY) !== json) throw new Error("This browser wouldn't save the wallet (private mode?).");
}

/** Insert or replace the entry for this address; everything else (unknown entries too) stays. */
export function writeSealed(store: KeyValueStore, sealed: SealedWallet): void {
  const raw = readRawSealed(store).filter((item) => parseSealed(item)?.address !== sealed.address);
  writeRawSealed(store, [...raw, sealed]);
}

/** Only from the typed REMOVE flow. */
export function removeSealed(store: KeyValueStore, address: string): void {
  const raw = readRawSealed(store);
  const next = raw.filter((item) => parseSealed(item)?.address !== address);
  if (next.length === raw.length) return;
  if (next.length === 0) store.removeItem(MAINNET_WALLETS_V2_KEY);
  else writeRawSealed(store, next);
}

/** Decrypts a sealed wallet and refuses one whose key doesn't match its address. */
export async function openSealed(mk: Uint8Array, sealed: SealedWallet): Promise<Keypair> {
  const key = await aesKey(mk, ["decrypt"]);
  let plain: string;
  try {
    const pt = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(sealed.iv) as BufferSource, additionalData: enc.encode(sealed.address) as BufferSource },
      key,
      fromB64(sealed.ct) as BufferSource,
    );
    plain = dec.decode(pt);
  } catch {
    throw new Error("This wallet couldn't be opened with your SolPortal password. Nothing was changed.");
  }
  const kp = keypairFromStored(JSON.parse(plain) as StoredSecret);
  if (kp.publicKey.toBase58() !== sealed.address) throw new Error("This wallet doesn't match its address. Nothing was changed.");
  return kp;
}

/** Encrypts a secret under MK and proves it decrypts back to the same address before returning it. */
export async function sealSecret(mk: Uint8Array, secret: StoredSecret, expectedAddress?: string): Promise<SealedWallet> {
  const address = keypairFromStored(secret).publicKey.toBase58();
  if (expectedAddress && address !== expectedAddress) throw new Error("Key and wallet don't match. Nothing was saved.");
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(mk, ["encrypt"]);
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(address) as BufferSource },
      key,
      enc.encode(JSON.stringify(secret)) as BufferSource,
    ),
  );
  const sealed: SealedWallet = { v: 2, address, kind: secret.kind, iv: toB64(iv), ct: toB64(ct), at: Date.now() };
  const check = await openSealed(mk, sealed);
  check.secretKey.fill(0);
  return sealed;
}

/* ---------------- migration ---------------- */

export type WalletLockStatus = "ready" | "needs-old-password";

/** "ready" when the wallet is sealed under MK; "needs-old-password" for a legacy wallet still waiting. */
export function walletStatus(store: KeyValueStore, wallet: Pick<MainnetWallet, "address">): WalletLockStatus {
  return sealedFor(store, wallet.address) ? "ready" : "needs-old-password";
}

async function legacySecret(wallet: MainnetWallet, password: string): Promise<{ secret: StoredSecret; keypair: Keypair }> {
  if (!wallet.vault) throw new Error("This wallet has no old password.");
  // unlockVaultRecord verifies the address; decrypt once more for the plain secret to re-seal.
  const keypair = await unlockVaultRecord(wallet.vault, password);
  const secret = JSON.parse(await decryptVault(wallet.vault.blob, password)) as StoredSecret;
  return { secret, keypair };
}

/**
 * Moves one legacy wallet under MK with its old password. The legacy vault is only read.
 * The sealed copy is written only after it decrypts back to the wallet's address.
 */
export async function migrateWallet(store: KeyValueStore, mk: Uint8Array, wallet: MainnetWallet, oldPassword: string): Promise<Keypair> {
  const { secret, keypair } = await legacySecret(wallet, oldPassword);
  const sealed = await sealSecret(mk, secret, wallet.address);
  writeSealed(store, sealed);
  const back = sealedFor(store, wallet.address);
  if (!back) throw new Error("Couldn't save the wallet. Its old password still works.");
  const reopened = await openSealed(mk, back);
  reopened.secretKey.fill(0);
  return keypair;
}

export type KeyringStart = {
  mk: Uint8Array;
  keypair: Keypair;
  /** addresses now sealed under MK (the unlocked wallet first) */
  migrated: string[];
  /** addresses that still need their old password once */
  waiting: string[];
};

/**
 * First unlock after the update: the password that opens `active` becomes the app password.
 * Creates MK, seals `active`, then tries the same password on every other legacy wallet; those
 * with a different password stay waiting (still usable with their old password).
 * Throws WrongPasswordError (and writes nothing) when the password doesn't open `active`.
 */
export async function startKeyring(
  store: KeyValueStore,
  wallets: MainnetWallet[],
  active: MainnetWallet,
  password: string,
  iterations?: number,
): Promise<KeyringStart> {
  if (hasKeyring(store)) throw new Error("A SolPortal password is already set on this device.");
  const first = await legacySecret(active, password); // throws WrongPasswordError before anything is written
  const mk = newMasterKey();
  writeSealed(store, await sealSecret(mk, first.secret, active.address));
  await createKeyring(store, mk, password, iterations);
  const migrated = [active.address];
  const waiting: string[] = [];
  for (const w of wallets) {
    if (w.address === active.address) continue;
    // A sealed copy left by an earlier, interrupted attempt is under a different MK: only trust one that opens.
    const existing = sealedFor(store, w.address);
    if (existing) {
      try {
        (await openSealed(mk, existing)).secretKey.fill(0);
        migrated.push(w.address);
        continue;
      } catch {
        /* re-seal below from the legacy vault */
      }
    }
    if (!w.vault) {
      waiting.push(w.address);
      continue;
    }
    try {
      const kp = await migrateWallet(store, mk, w, password);
      kp.secretKey.fill(0);
      migrated.push(w.address);
    } catch {
      waiting.push(w.address);
    }
  }
  return { mk, keypair: first.keypair, migrated, waiting };
}

/* ---------------- Face ID (WebAuthn PRF) ---------------- */

/** The WebAuthn calls, behind an interface so tests can mock the PRF output. */
export type PrfAuthenticator = {
  /** Creates a platform passkey; returns its id and the PRF output if the authenticator gave one at creation. */
  create(prfSalt: Uint8Array): Promise<{ credentialId: Uint8Array; prf: Uint8Array | null; prfEnabled: boolean }>;
  /** Face ID prompt for that passkey; returns the PRF output (null when PRF isn't supported). */
  get(credentialId: Uint8Array, prfSalt: Uint8Array): Promise<Uint8Array | null>;
  rpId(): string;
};

export class FaceIdUnsupportedError extends Error {
  constructor(message = FACE_ID_IOS_MESSAGE) {
    super(message);
    this.name = "FaceIdUnsupportedError";
  }
}

async function prfKey(prf: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  if (prf.length < 32) throw new FaceIdUnsupportedError();
  const base = await globalThis.crypto.subtle.importKey("raw", prf as BufferSource, "HKDF", false, ["deriveKey"]);
  return globalThis.crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: enc.encode(FACE_ID_INFO) as BufferSource },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function wrapWithPrf(mk: Uint8Array, prf: Uint8Array, credentialId: Uint8Array, prfSalt: Uint8Array, rpId: string): Promise<FaceIdWrap> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await prfKey(prf, prfSalt);
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, mk as BufferSource));
  return { v: 1, credentialId: toB64(credentialId), prfSalt: toB64(prfSalt), iv: toB64(iv), ct: toB64(ct), rpId, createdAt: Date.now() };
}

export async function unwrapWithPrf(wrap: FaceIdWrap, prf: Uint8Array): Promise<Uint8Array> {
  const key = await prfKey(prf, fromB64(wrap.prfSalt));
  try {
    const mk = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(wrap.iv) as BufferSource }, key, fromB64(wrap.ct) as BufferSource));
    if (mk.length !== 32) throw new Error("bad");
    return mk;
  } catch {
    throw new Error("Face ID didn't match this device's saved unlock. Use your password.");
  }
}

export function faceIdEnabled(store: KeyValueStore): boolean {
  return Boolean(readKeyring(store)?.faceId);
}

/**
 * Turns Face ID on: creates a passkey, takes its PRF output and stores MK wrapped by it (a second
 * copy next to the password one). Nothing is written unless the copy unwraps back to MK.
 */
export async function enableFaceId(store: KeyValueStore, mk: Uint8Array, auth: PrfAuthenticator): Promise<void> {
  const ring = readKeyring(store);
  if (!ring) throw new Error("Set your SolPortal password first.");
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const created = await auth.create(salt);
  let prf = created.prf;
  if (!prf) {
    if (!created.prfEnabled) throw new FaceIdUnsupportedError();
    prf = await auth.get(created.credentialId, salt); // Safari returns the PRF output on the first get
  }
  if (!prf) throw new FaceIdUnsupportedError();
  const wrap = await wrapWithPrf(mk, prf, created.credentialId, salt, auth.rpId());
  const back = await unwrapWithPrf(wrap, prf);
  const same = back.length === mk.length && back.every((b, i) => b === mk[i]);
  wipe(back);
  wipe(prf);
  if (!same) throw new Error("Couldn't verify Face ID. Nothing was changed.");
  const latest = readKeyring(store) ?? ring;
  writeKeyring(store, { ...latest, faceId: wrap });
}

/** MK from Face ID. Throws when Face ID is off, cancelled, or the passkey gives no PRF output. */
export async function unlockWithFaceId(store: KeyValueStore, auth: PrfAuthenticator): Promise<Uint8Array> {
  const wrap = readKeyring(store)?.faceId;
  if (!wrap) throw new Error("Face ID unlock is off.");
  const prf = await auth.get(fromB64(wrap.credentialId), fromB64(wrap.prfSalt));
  if (!prf) throw new FaceIdUnsupportedError();
  try {
    return await unwrapWithPrf(wrap, prf);
  } finally {
    wipe(prf);
  }
}

/** Deletes the Face ID copy of MK. The password copy stays. */
export function disableFaceId(store: KeyValueStore): void {
  const ring = readKeyring(store);
  if (!ring?.faceId) return;
  const { faceId: _drop, ...rest } = ring;
  void _drop;
  writeKeyring(store, rest);
}

/* ---------------- WebAuthn in the browser ---------------- */

export type FaceIdSupport = { ok: true } | { ok: false; reason: string };

/** iOS major version from the user agent, or null off iOS. */
export function iosMajor(ua: string): number | null {
  if (!/iPhone|iPad|iPod/.test(ua)) return null;
  const m = /OS (\d+)[_.]\d/.exec(ua);
  return m ? Number(m[1]) : null;
}

type ClientCaps = Record<string, boolean>;
type PKC = typeof PublicKeyCredential & {
  getClientCapabilities?: () => Promise<ClientCaps>;
};

/** Feature check before showing "Turn on Face ID". Never throws. */
export async function faceIdSupport(): Promise<FaceIdSupport> {
  try {
    if (typeof window === "undefined" || !window.isSecureContext || !("PublicKeyCredential" in window) || !navigator.credentials) {
      return { ok: false, reason: "Face ID unlock isn't available in this browser. Your password still works." };
    }
    const ios = iosMajor(navigator.userAgent);
    if (ios !== null && ios < 18) return { ok: false, reason: FACE_ID_IOS_MESSAGE };
    const pkc = window.PublicKeyCredential as PKC;
    if (typeof pkc.getClientCapabilities === "function") {
      const caps = await pkc.getClientCapabilities().catch(() => ({}) as ClientCaps);
      if (caps["extension:prf"] === false) return { ok: false, reason: FACE_ID_IOS_MESSAGE };
    }
    const uv = await pkc.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
    if (!uv) return { ok: false, reason: "Set up Face ID and a passcode on this iPhone first. Your password still works." };
    return { ok: true };
  } catch {
    return { ok: false, reason: "Face ID unlock isn't available here. Your password still works." };
  }
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } } };

function prfBytes(r: PrfResults | undefined): Uint8Array | null {
  const first = r?.prf?.results?.first;
  if (!first) return null;
  return first instanceof ArrayBuffer ? new Uint8Array(first.slice(0)) : new Uint8Array(first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength));
}

/** Real WebAuthn: platform authenticator, userVerification required, rp id = this host. */
export function webAuthnPrf(): PrfAuthenticator {
  const rpId = () => window.location.hostname;
  return {
    rpId,
    async create(prfSalt) {
      const cred = (await navigator.credentials.create({
        publicKey: {
          rp: { id: rpId(), name: "SolPortal" },
          user: { id: globalThis.crypto.getRandomValues(new Uint8Array(16)), name: "SolPortal Mainnet Wallet", displayName: "SolPortal Mainnet Wallet" },
          challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
          attestation: "none",
          timeout: 60_000,
          extensions: { prf: { eval: { first: prfSalt } } } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
      if (!cred) throw new Error("Face ID was cancelled.");
      const ext = cred.getClientExtensionResults() as PrfResults;
      return { credentialId: new Uint8Array(cred.rawId), prf: prfBytes(ext), prfEnabled: ext.prf?.enabled === true || prfBytes(ext) !== null };
    },
    async get(credentialId, prfSalt) {
      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
          rpId: rpId(),
          allowCredentials: [{ type: "public-key", id: credentialId as BufferSource, transports: ["internal"] }],
          userVerification: "required",
          timeout: 60_000,
          extensions: { prf: { eval: { first: prfSalt } } } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
      if (!cred) throw new Error("Face ID was cancelled.");
      return prfBytes(cred.getClientExtensionResults() as PrfResults);
    },
  };
}

/** Readable line for a Face ID failure (cancel, timeout, unsupported). */
export function faceIdErrText(error: unknown): string {
  if (error instanceof FaceIdUnsupportedError) return error.message;
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return "Face ID was cancelled or timed out. Use your password, or try again.";
  if (name === "InvalidStateError") return "Face ID is already set up for SolPortal on this device. Try again.";
  if (name === "SecurityError") return "Face ID can't be used on this address. Use your password.";
  const msg = error instanceof Error ? error.message : String(error);
  return msg.length > 160 ? `${msg.slice(0, 160)}…` : msg;
}

export { WrongPasswordError };
