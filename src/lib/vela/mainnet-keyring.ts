// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/*! spw-sig:a50cd07a118d6fd0d90813c4 */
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
 * - The legacy stores ("solportal.mainnet.vault.v1" and "solportal.mainnet.vaults.v1") are never
 *   deleted by this module; only the typed REMOVE flow deletes a wallet's copies. Audit M12: a
 *   password change/reset RE-ENCRYPTS each legacy backup it can prove it holds (sealed under MK,
 *   same kind, new copy decrypts back first) under the new password, so the old password stops
 *   opening it. A wallet still waiting for its old password, or whose sealed copy is a different
 *   kind (e.g. recovered by private key, phrase only in the backup), keeps its backup untouched:
 *   it is the only copy of that secret, and deleting it would be data loss.
 * - Never change the key names below. Unknown entries under MAINNET_WALLETS_V2_KEY are kept on write.
 */
import type { Keypair } from "@solana/web3.js";
import { keypairFromStored, secretKeyToBase58, type StoredSecret } from "../../../extension/src/shared/keys.ts";
import { decryptVault, encryptVault, fromB64, toB64, WrongPasswordError, type VaultBlob } from "../../../extension/src/shared/vault.ts";
import { LEGACY_MIN_PASSWORD, MIN_PASSWORD, type VaultRecord } from "@/lib/vela/mainnet-core";
import { RecoveryMismatchError, recoveryMatches, unlockVaultRecord, type ImportMode } from "@/lib/vela/mainnet-vault";
import { deriveMultichainAddresses, signDedustTradeFromPhrase, signGramStakingFromPhrase, signStonfiTradeFromPhrase, signTonClaimFundingFromPhrase, tonClaimSenderAddressFromPhrase, signTonConnectFromPhrase, signTonConnectTextFromPhrase, signBep20TransferFromPhrase, signBnbTransferFromPhrase, signBtcTransferFromPhrase, signErc20TransferFromPhrase, signEthSwapFromPhrase, signBnbClaimFundingFromPhrase, signBtcClaimFundingFromPhrase, signEthClaimFundingFromPhrase, signEthTransferFromPhrase, signTonJettonFromPhrase, signTonProofFromPhrase, signTonTransferFromPhrase, tonConnectAccountFromPhrase, type Bep20SendArgs, type BnbSendArgs, type BtcSendArgs, type DedustTradeArgs, type Erc20SendArgs, type EthSwapArgs, type SignedEthSwap, type BnbClaimFundingArgs, type BtcClaimFundingArgs, type EthClaimFundingArgs, type EthSendArgs, type SignedBnbClaimFunding, type SignedBtcClaimFunding, type SignedEthClaimFunding, type GramStakingArgs, type SignedBep20Transfer, type SignedBnbTransfer, type SignedBtcTransfer, type SignedErc20Transfer, type SignedEthTransfer, type SignedGramStaking, type MultichainAddresses, type SignedDedustTrade, type SignedTonTransfer, type TonConnectAccountInfo, type TonClaimFundingArgs, type TonConnectSignArgs, type TonJettonArgs, type TonSignDataTextReply, type TonProofReply, type TonTransferArgs, signBnbSwapFromPhrase, type BnbSwapArgs, type SignedBnbSwap } from "@/lib/vela/mainnet-multichain";
import {
  errName,
  FACE_ID_NO_PRF_MESSAGE,
  FACE_ID_UNSUPPORTED_KEY,
  FaceIdUnsupportedError,
} from "@/lib/vela/mainnet-faceid";
// Face ID support checks and messages live in mainnet-faceid.ts (no key code), so UI can load them up front.
export {
  FACE_ID_IOS_MESSAGE,
  FACE_ID_NO_PRF_MESSAGE,
  FACE_ID_UNSUPPORTED_KEY,
  FaceIdUnsupportedError,
  faceIdErrText,
  faceIdSupport,
  iosMajor,
  type FaceIdSupport,
} from "@/lib/vela/mainnet-faceid";
// Types only: this module is in the keystore chunk and must not load the wallet-list module
// (scripts/key-bundle.test.mjs). Wallet-list writes come in through RecoveryWalletOps.
import type { KeyValueStore, MainnetWallet } from "@/lib/vela/mainnet-wallets";

/** Never change these values. */
export const MAINNET_KEYRING_KEY = "solportal.mainnet.keyring.v1";
export const MAINNET_WALLETS_V2_KEY = "solportal.mainnet.wallets.v2";
/** "Turn on Face ID?" card dismissed. Safe to lose (the card shows again). */
export const FACE_ID_OFFER_KEY = "solportal.mainnet.faceid-offer.v1";

const FACE_ID_INFO = "solportal.mainnet.faceid.v1";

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

/** MK wrapped for Telegram Face ID / fingerprint. Ciphertext only; the device secret never lands here. */
export type TelegramFaceIdWrap = {
  v: 1;
  /** base64 32-byte HKDF salt */
  salt: string;
  iv: string;
  ct: string;
  createdAt: number;
};

export type KeyringRecord = {
  v: 1;
  createdAt: number;
  /** MK (base64) encrypted by the app password. */
  pw: VaultBlob;
  faceId?: FaceIdWrap;
  tgFaceId?: TelegramFaceIdWrap;
};

/** The record with any Telegram Face ID copy dropped: removing the wrap revokes it, token or not. */
function withoutTgFaceId(ring: KeyringRecord): KeyringRecord {
  if (!ring.tgFaceId) return ring;
  const { tgFaceId: _drop, ...rest } = ring;
  void _drop;
  return rest;
}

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
  // Migration re-wraps under an existing (possibly pre-M4, 8+ char) password; new ones are checked by the callers.
  if (password.length < LEGACY_MIN_PASSWORD) throw new Error(`Use at least ${LEGACY_MIN_PASSWORD} characters.`);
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


/* ---------------- revoking the old password's legacy backup copies (audit M12) ---------------- */

/**
 * The legacy-vault write a password change/reset may make, passed in by the caller
 * (mainnet-wallets.ts's legacyVaultOps) so this keystore module never loads the wallet-list module.
 */
export type LegacyVaultOps = {
  /** Every storage key `rewriteVault` may write (snapshotted for rollback). */
  keys: string[];
  /** Replaces one wallet's legacy vault with `record` (same id/address/kind checked there). */
  rewriteVault: (wallet: Pick<MainnetWallet, "id" | "address">, record: VaultRecord) => void;
};

/** Wallets whose legacy backups a password change/reset should try to revoke, plus the write. */
export type LegacyRevoke = { wallets: MainnetWallet[]; ops: LegacyVaultOps };

function snapshotKeys(store: KeyValueStore, keys: string[]): Map<string, string | null> {
  const snapshot = new Map<string, string | null>();
  for (const k of keys) snapshot.set(k, store.getItem(k));
  return snapshot;
}

function restoreKeys(store: KeyValueStore, snapshot: Map<string, string | null>): void {
  for (const [k, v] of snapshot) {
    try {
      if (v === null) store.removeItem(k);
      else store.setItem(k, v);
    } catch {
      /* best effort */
    }
  }
}

/**
 * `wallet`'s legacy vault re-encrypted under `next`, or null when it must stay as it is: no legacy
 * copy, or the secret in hand is a different kind than the backup (a private-key recovery must not
 * destroy the only copy of the phrase). The new blob is proved to decrypt back to the exact secret
 * before it is returned; PBKDF2 parameters are encryptVault's (600k in the app), never weakened.
 */
async function prepareLegacyRewrite(wallet: MainnetWallet, secret: StoredSecret, next: string, iterations?: number): Promise<VaultRecord | null> {
  if (!wallet.vault || secret.kind !== wallet.vault.kind) return null;
  const kp = keypairFromStored(secret);
  const matches = kp.publicKey.toBase58() === wallet.address && wallet.vault.address === wallet.address;
  kp.secretKey.fill(0);
  if (!matches) return null;
  const plain = JSON.stringify(secret);
  const blob = await encryptVault(plain, next, iterations);
  if ((await decryptVault(blob, next)) !== plain) throw new Error("Couldn't verify the new password. Nothing was changed.");
  return { ...wallet.vault, blob };
}

/**
 * New legacy copies for every wallet whose secret MK provably holds (sealed copy opens under MK and
 * matches its address). Waiting wallets and sealed copies that don't open are skipped, untouched:
 * their backup is the only copy. All crypto runs here, before anything is written.
 */
async function prepareLegacyRewrites(store: KeyValueStore, mk: Uint8Array, legacy: LegacyRevoke | undefined, next: string, iterations?: number): Promise<{ wallet: MainnetWallet; record: VaultRecord }[]> {
  if (!legacy) return [];
  const out: { wallet: MainnetWallet; record: VaultRecord }[] = [];
  for (const wallet of legacy.wallets) {
    const sealed = wallet.vault ? sealedFor(store, wallet.address) : null;
    if (!sealed) continue;
    let secret: StoredSecret;
    try {
      secret = await openSealedSecret(mk, sealed);
    } catch {
      continue; // a copy MK can't open is never the proof needed to replace the backup
    }
    const record = await prepareLegacyRewrite(wallet, secret, next, iterations);
    if (record) out.push({ wallet, record });
  }
  return out;
}

/**
 * Changes the SolPortal password and revokes the old one (audit M12). MK is re-wrapped under the
 * new password and, when `legacy` is passed, every legacy backup MK provably holds is re-encrypted
 * under it too, so the old password (and any different per-wallet password of a migrated wallet)
 * no longer opens anything on this device. Waiting wallets keep their only copy, untouched.
 *
 * MK itself is NOT rotated: the Face ID wrap (its PRF output isn't available here), TON Connect
 * sessions and the claim-link device seal are all keyed by it, and a fresh MK would orphan them.
 * Anyone who already copied the old ciphertext AND knows the old password keeps that copy; no
 * on-device change can reach it. See the PR for the residual.
 *
 * Crash safety: all crypto first (every new copy decrypts back), then the legacy copies, and the
 * keyring LAST. A crash before the keyring write leaves the old password unlocking the keyring and
 * every sealed wallet; a thrown write rolls every touched key back byte for byte.
 */
export async function changeKeyringPassword(store: KeyValueStore, current: string, next: string, iterations?: number, legacy?: LegacyRevoke): Promise<void> {
  const ring = readKeyring(store);
  if (!ring) throw new Error("No SolPortal password is set on this device yet.");
  if (next.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  const mk = await unwrapWithPassword(store, current);
  try {
    const pw = await wrapWithPassword(mk, next, iterations);
    if ((await decryptVault(pw, next)) !== toB64(mk)) throw new Error("Couldn't verify the new password. Nothing was changed.");
    const rewrites = await prepareLegacyRewrites(store, mk, legacy, next, iterations);
    const snapshot = snapshotKeys(store, [MAINNET_KEYRING_KEY, ...(legacy?.ops.keys ?? [])]);
    try {
      for (const r of rewrites) legacy!.ops.rewriteVault(r.wallet, r.record);
      // Telegram Face ID turns off on a password change: its wrap is bound to the old password
      // copy (AAD below) and is dropped here, so an old wrap can never unlock after the change.
      // The Safari passkey wrap stays, as before. Turn Telegram Face ID back on from Security.
      writeKeyring(store, { ...withoutTgFaceId(ring), pw });
    } catch (error) {
      restoreKeys(store, snapshot);
      throw new Error(`${error instanceof Error ? error.message : "Couldn't save."} Nothing was changed.`);
    }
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

/** Decrypts a sealed wallet's stored secret (phrase or key). Callers check it against the address. */
async function openSealedSecret(mk: Uint8Array, sealed: SealedWallet): Promise<StoredSecret> {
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
  return JSON.parse(plain) as StoredSecret;
}

/** Decrypts a sealed wallet and refuses one whose key doesn't match its address. */
export async function openSealed(mk: Uint8Array, sealed: SealedWallet): Promise<Keypair> {
  const kp = keypairFromStored(await openSealedSecret(mk, sealed));
  if (kp.publicKey.toBase58() !== sealed.address) throw new Error("This wallet doesn't match its address. Nothing was changed.");
  return kp;
}

/**
 * The wallet's receive addresses on Ethereum / BNB Chain, Bitcoin and TON, derived on this device from
 * its recovery phrase (same phrase, standard paths: mainnet-multichain.ts). Only public addresses come
 * back; the decrypted phrase and every derived private key stay in this function and are dropped.
 * Null for a wallet imported from a private key (no phrase to derive from). Refuses a sealed entry
 * whose phrase doesn't derive its own Solana address.
 */
export async function sealedMultichainAddresses(mk: Uint8Array, sealed: SealedWallet): Promise<MultichainAddresses | null> {
  const secret = await openSealedSecret(mk, sealed);
  if (secret.kind !== "mnemonic") {
    secret.secretKey = "";
    return null;
  }
  const kp = keypairFromStored(secret);
  const matches = kp.publicKey.toBase58() === sealed.address;
  kp.secretKey.fill(0);
  if (!matches) throw new Error("This wallet doesn't match its address. Nothing was changed.");
  try {
    return deriveMultichainAddresses(secret.phrase);
  } finally {
    secret.phrase = "";
  }
}

/** Sign one TON transfer inside the keystore boundary. Private-key wallets have no TON key. */
export async function sealedSignTonTransfer(mk: Uint8Array, sealed: SealedWallet, args: TonTransferArgs): Promise<SignedTonTransfer> {
  const secret = await openSealedSecret(mk, sealed);
  if (secret.kind !== "mnemonic") {
    secret.secretKey = "";
    throw new Error("TON needs a recovery-phrase wallet. This private-key wallet has no TON key.");
  }
  const kp = keypairFromStored(secret);
  const matches = kp.publicKey.toBase58() === sealed.address;
  kp.secretKey.fill(0);
  if (!matches) throw new Error("This wallet doesn't match its address. Nothing was sent.");
  try { return await signTonTransferFromPhrase(secret.phrase, args); }
  finally { secret.phrase = ""; }
}

/** Sign GRAM claim funding (network-tagged legs) inside the keystore boundary. Same gates as native TON. */
export function sealedSignTonClaimFunding(mk: Uint8Array, sealed: SealedWallet, args: TonClaimFundingArgs): Promise<SignedTonTransfer> {
  return withSealedPhrase(mk, sealed, (phrase) => signTonClaimFundingFromPhrase(phrase, args));
}
/** Dedicated claim sender address inside the keystore boundary. */
export async function sealedTonClaimSenderAddress(mk: Uint8Array, sealed: SealedWallet, network: "mainnet" | "testnet"): Promise<string> {
  return withSealedPhrase(mk, sealed, async (phrase) => tonClaimSenderAddressFromPhrase(phrase, network));
}
/** Sign one USDT jetton transfer inside the keystore boundary. Same gates as native TON. */
export async function sealedSignTonJetton(mk: Uint8Array, sealed: SealedWallet, args: TonJettonArgs): Promise<SignedTonTransfer> {
  const secret = await openSealedSecret(mk, sealed);
  if (secret.kind !== "mnemonic") {
    secret.secretKey = "";
    throw new Error("TON needs a recovery-phrase wallet. This private-key wallet has no TON key.");
  }
  const kp = keypairFromStored(secret);
  const matches = kp.publicKey.toBase58() === sealed.address;
  kp.secretKey.fill(0);
  if (!matches) throw new Error("This wallet doesn't match its address. Nothing was sent.");
  try { return await signTonJettonFromPhrase(secret.phrase, args); }
  finally { secret.phrase = ""; }
}

/** Sign one native ETH transfer inside the keystore boundary (PR3). Same gates as TON. */
export function sealedSignEthTransfer(mk: Uint8Array, sealed: SealedWallet, args: EthSendArgs): Promise<SignedEthTransfer> {
  return withSealedPhrase(mk, sealed, async (phrase) => signEthTransferFromPhrase(phrase, args));
}

/** Sign ETH claim two-leg funding inside the keystore boundary (PR2). Same gates as ETH. */
export function sealedSignEthClaimFunding(mk: Uint8Array, sealed: SealedWallet, args: EthClaimFundingArgs): Promise<SignedEthClaimFunding> {
  return withSealedPhrase(mk, sealed, async (phrase) => signEthClaimFundingFromPhrase(phrase, args));
}

/** Sign BNB claim two-leg funding inside the keystore boundary (PR2). Same gates as ETH. */
export function sealedSignBnbClaimFunding(mk: Uint8Array, sealed: SealedWallet, args: BnbClaimFundingArgs): Promise<SignedBnbClaimFunding> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBnbClaimFundingFromPhrase(phrase, args));
}

/** Sign one pinned ERC-20 stable transfer inside the keystore boundary (PR4). Same gates as ETH. */
export function sealedSignErc20Transfer(mk: Uint8Array, sealed: SealedWallet, args: Erc20SendArgs): Promise<SignedErc20Transfer> {
  return withSealedPhrase(mk, sealed, async (phrase) => signErc20TransferFromPhrase(phrase, args));
}

/** Sign one ETH Uniswap swap (approve/swap/fee legs) inside the keystore boundary. Same gates as ETH. */
export function sealedSignEthSwap(mk: Uint8Array, sealed: SealedWallet, args: EthSwapArgs): Promise<SignedEthSwap> {
  return withSealedPhrase(mk, sealed, async (phrase) => signEthSwapFromPhrase(phrase, args));
}

/** Sign one native BNB transfer inside the keystore boundary (PR5). Same gates as ETH. */
export function sealedSignBnbTransfer(mk: Uint8Array, sealed: SealedWallet, args: BnbSendArgs): Promise<SignedBnbTransfer> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBnbTransferFromPhrase(phrase, args));
}

/** Sign one pinned BEP-20 stable transfer inside the keystore boundary (PR5). Same gates as ETH. */
export function sealedSignBep20Transfer(mk: Uint8Array, sealed: SealedWallet, args: Bep20SendArgs): Promise<SignedBep20Transfer> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBep20TransferFromPhrase(phrase, args));
}

/** Sign BNB PancakeSwap swap legs inside the keystore boundary. Same gates as ETH. */
export function sealedSignBnbSwap(mk: Uint8Array, sealed: SealedWallet, args: BnbSwapArgs): Promise<SignedBnbSwap> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBnbSwapFromPhrase(phrase, args));
}

/** Sign BTC claim one-transaction funding inside the keystore boundary (PR2). Same gates as ETH. */
export function sealedSignBtcClaimFunding(mk: Uint8Array, sealed: SealedWallet, args: BtcClaimFundingArgs): Promise<SignedBtcClaimFunding> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBtcClaimFundingFromPhrase(phrase, args));
}

/** Sign one native BTC transfer inside the keystore boundary (PR6). Same gates as ETH. */
export function sealedSignBtcTransfer(mk: Uint8Array, sealed: SealedWallet, args: BtcSendArgs): Promise<SignedBtcTransfer> {
  return withSealedPhrase(mk, sealed, async (phrase) => signBtcTransferFromPhrase(phrase, args));
}

/** The phrase gates every TON path shares: phrase wallet, phrase derives its own address, phrase dropped after. */
async function withSealedPhrase<T>(mk: Uint8Array, sealed: SealedWallet, fn: (phrase: string) => Promise<T>): Promise<T> {
  const secret = await openSealedSecret(mk, sealed);
  if (secret.kind !== "mnemonic") {
    secret.secretKey = "";
    throw new Error("TON needs a recovery-phrase wallet. This private-key wallet has no TON key.");
  }
  const kp = keypairFromStored(secret);
  const matches = kp.publicKey.toBase58() === sealed.address;
  kp.secretKey.fill(0);
  if (!matches) throw new Error("This wallet doesn't match its address. Nothing was sent.");
  try { return await fn(secret.phrase); }
  finally { secret.phrase = ""; }
}

/** TON Connect public account (raw address, public key, StateInit) inside the keystore boundary. */
export function sealedTonConnectAccount(mk: Uint8Array, sealed: SealedWallet): Promise<TonConnectAccountInfo> {
  return withSealedPhrase(mk, sealed, tonConnectAccountFromPhrase);
}
/** Sign one ton_proof inside the keystore boundary. Same gates as native TON. */
export function sealedSignTonProof(mk: Uint8Array, sealed: SealedWallet, args: { domain: string; payload: string; timestamp: number }): Promise<TonProofReply> {
  return withSealedPhrase(mk, sealed, (phrase) => signTonProofFromPhrase(phrase, args));
}
/** Sign one SignData text request inside the keystore boundary. Same gates as native TON. */
export function sealedSignTonConnectText(mk: Uint8Array, sealed: SealedWallet, args: { domain: string; text: string; timestamp: number; expectedAddress: string }): Promise<TonSignDataTextReply> {
  return withSealedPhrase(mk, sealed, (phrase) => signTonConnectTextFromPhrase(phrase, args));
}
/** Sign one first-party DeDust trade inside the keystore boundary. Same gates as native TON. */
export function sealedSignDedustTrade(mk: Uint8Array, sealed: SealedWallet, args: DedustTradeArgs): Promise<SignedDedustTrade> {
  return withSealedPhrase(mk, sealed, (phrase) => signDedustTradeFromPhrase(phrase, args));
}
export function sealedSignStonfiTrade(mk: Uint8Array, sealed: SealedWallet, args: DedustTradeArgs): Promise<SignedDedustTrade> {
  return withSealedPhrase(mk, sealed, (phrase) => signStonfiTradeFromPhrase(phrase, args));
}
/** Sign one GRAM staking message inside the keystore boundary. Same gates as native TON. */
export function sealedSignGramStaking(mk: Uint8Array, sealed: SealedWallet, args: GramStakingArgs): Promise<SignedGramStaking> {
  return withSealedPhrase(mk, sealed, (phrase) => signGramStakingFromPhrase(phrase, args));
}
/** Sign one TON Connect transaction inside the keystore boundary. Same gates as native TON. */
export function sealedSignTonConnect(mk: Uint8Array, sealed: SealedWallet, args: TonConnectSignArgs): Promise<SignedTonTransfer> {
  return withSealedPhrase(mk, sealed, (phrase) => signTonConnectFromPhrase(phrase, args));
}

/**
 * Seal a short local blob under MK (AES-256-GCM, the purpose string as associated data, so a
 * blob sealed for one purpose never opens as another). Used for TON Connect sessions, whose
 * per-session secrets must be readable only while SolPortal is unlocked.
 */
export async function sealBlob(mk: Uint8Array, purpose: string, plain: string): Promise<{ iv: string; ct: string }> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(mk, ["encrypt"]);
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(purpose) as BufferSource },
    key, enc.encode(plain) as BufferSource,
  ));
  return { iv: toB64(iv), ct: toB64(ct) };
}
export async function openBlob(mk: Uint8Array, purpose: string, blob: { iv: string; ct: string }): Promise<string> {
  const key = await aesKey(mk, ["decrypt"]);
  const pt = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(blob.iv) as BufferSource, additionalData: enc.encode(purpose) as BufferSource },
    key, fromB64(blob.ct) as BufferSource,
  );
  return dec.decode(pt);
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

/* ---------------- password check for export and password change ---------------- */

/**
 * Wrong-password guard for every password check: ordinary unlock (audit M21), the old-password
 * migration, adding a wallet, and the actions that must re-check even while unlocked (Show private
 * key / recovery phrase, Change password). EXPORT_MAX_TRIES wrong passwords in a row lock password
 * tries for EXPORT_LOCKOUT_MS, then tries resume: a legitimate user is delayed, never locked out,
 * and Face ID is unaffected. Stored as counts and a timestamp only (never a password or key), so a
 * reload doesn't reset it. Honest limit: someone who can clear this browser's storage or copy the
 * ciphertext can clear the count too; PBKDF2-SHA256 600k is what slows offline guessing.
 */
export const EXPORT_GUARD_KEY = "solportal.mainnet.export-guard.v1";
export const EXPORT_MAX_TRIES = 5;
export const EXPORT_LOCKOUT_MS = 60_000;

export type ExportGuardState = { v: 1; fails: number; lockedUntil: number };

/** Too many wrong passwords: try again in `retryInMs`. */
export class PasswordLockedError extends Error {
  readonly retryInMs: number;
  constructor(retryInMs: number) {
    super(`Too many wrong passwords. Try again in ${Math.max(1, Math.ceil(retryInMs / 1000))} seconds.`);
    this.name = "PasswordLockedError";
    this.retryInMs = retryInMs;
  }
}

/** A wrong password, with how many tries are left before the lockout. */
export class WrongPasswordTriesError extends WrongPasswordError {
  readonly triesLeft: number;
  constructor(triesLeft: number) {
    super();
    this.name = "WrongPasswordError";
    this.triesLeft = triesLeft;
  }
}

export function readExportGuard(store: KeyValueStore): ExportGuardState {
  try {
    const raw = store.getItem(EXPORT_GUARD_KEY);
    if (!raw) return { v: 1, fails: 0, lockedUntil: 0 };
    const g = JSON.parse(raw) as Partial<ExportGuardState>;
    const fails = Number.isFinite(g.fails) ? Math.max(0, Math.floor(g.fails as number)) : 0;
    const lockedUntil = Number.isFinite(g.lockedUntil) ? (g.lockedUntil as number) : 0;
    return { v: 1, fails, lockedUntil };
  } catch {
    return { v: 1, fails: 0, lockedUntil: 0 };
  }
}

function writeExportGuard(store: KeyValueStore, state: ExportGuardState): void {
  try {
    if (state.fails === 0 && state.lockedUntil === 0) store.removeItem(EXPORT_GUARD_KEY);
    else store.setItem(EXPORT_GUARD_KEY, JSON.stringify(state));
  } catch {
    /* private mode: the in-page flow still counts below */
  }
}

/** Milliseconds left on the lockout (0 when not locked). A clock moved back shortens it to the max. */
export function passwordLockRemaining(store: KeyValueStore, now: number = Date.now()): number {
  const { lockedUntil } = readExportGuard(store);
  if (lockedUntil <= now) return 0;
  return Math.min(lockedUntil - now, EXPORT_LOCKOUT_MS);
}

/**
 * One password check at a time in this page, in arrival order (the extension background has
 * the same queue in password-guard.ts; kept local here so the keystore chunk loads no new
 * module). A failed attempt never blocks the ones queued behind it.
 */
let passwordAttemptTail: Promise<void> = Promise.resolve();
function queuePasswordAttempt<T>(run: () => Promise<T>): Promise<T> {
  const result = passwordAttemptTail.then(run);
  passwordAttemptTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Runs `check` (which throws WrongPasswordError on a wrong password) under the guard. Locked: throws
 * PasswordLockedError without running it. Wrong: counts it and throws WrongPasswordTriesError, or
 * PasswordLockedError on the last try. Right: clears the count. Other errors pass through, uncounted.
 */
export async function withPasswordGuard<T>(store: KeyValueStore, check: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  // Serialized, never just button-disabled: this page's attempts queue in arrival order,
  // and a Web Lock (where the browser has one) extends that to other tabs of this origin,
  // so every check reads the guard the previous check wrote. No caller nests this guard.
  return queuePasswordAttempt(async () => {
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks) {
      let started = false;
      try {
        return await locks.request("solportal.password-guard", () => {
          started = true;
          return withPasswordGuardInner(store, check, now);
        });
      } catch (error) {
        // A webview whose lock request itself fails falls back to this page's queue;
        // once the check started, its verdict (or error) is never re-run.
        if (started) throw error;
      }
    }
    return withPasswordGuardInner(store, check, now);
  });
}

async function withPasswordGuardInner<T>(store: KeyValueStore, check: () => Promise<T>, now: () => number): Promise<T> {
  const left = passwordLockRemaining(store, now());
  if (left > 0) throw new PasswordLockedError(left);
  try {
    const result = await check();
    // Monotonic even without Web Locks: a pause another tab wrote during this check stands.
    if (passwordLockRemaining(store, now()) === 0) writeExportGuard(store, { v: 1, fails: 0, lockedUntil: 0 });
    return result;
  } catch (error) {
    if (!(error instanceof WrongPasswordError)) throw error;
    const state = readExportGuard(store);
    const stillLocked = passwordLockRemaining(store, now());
    if (stillLocked > 0) throw new PasswordLockedError(stillLocked);
    const fails = (state.lockedUntil > 0 ? 0 : state.fails) + 1;
    if (fails >= EXPORT_MAX_TRIES) {
      writeExportGuard(store, { v: 1, fails: 0, lockedUntil: now() + EXPORT_LOCKOUT_MS });
      throw new PasswordLockedError(EXPORT_LOCKOUT_MS);
    }
    writeExportGuard(store, { v: 1, fails, lockedUntil: 0 });
    throw new WrongPasswordTriesError(EXPORT_MAX_TRIES - fails);
  }
}

/** What Show private key / Show recovery phrase displays. Never store, log or send it. */
export type RevealedSecret = {
  address: string;
  /** base58 of the 64-byte secret key (seed + public key): the Phantom / Solflare import format. */
  privateKey: string;
  /** The 12/24-word phrase, only for a wallet created or imported from a phrase. */
  phrase: string | null;
};

/**
 * Decrypts one wallet's secret with the password typed right now, never with the key or master key
 * already in memory, and never with Face ID. A wallet sealed under the SolPortal password needs that
 * password (an old per-wallet password is not accepted here or at unlock, audit M12); a wallet still waiting to move (legacy vault only) needs its own password.
 * Throws WrongPasswordError for a wrong password. Refuses a secret that doesn't match the address.
 */
export async function revealWalletSecret(store: KeyValueStore, wallet: Pick<MainnetWallet, "address" | "vault">, password: string): Promise<RevealedSecret> {
  if (!password) throw new WrongPasswordError();
  const sealed = hasKeyring(store) ? sealedFor(store, wallet.address) : null;
  let secret: StoredSecret;
  if (sealed) {
    const mk = await unwrapWithPassword(store, password);
    try {
      secret = await openSealedSecret(mk, sealed);
    } finally {
      wipe(mk);
    }
  } else if (wallet.vault) {
    secret = JSON.parse(await decryptVault(wallet.vault.blob, password)) as StoredSecret;
  } else {
    throw new Error("This wallet can't be opened on this device.");
  }
  const kp = keypairFromStored(secret);
  try {
    if (kp.publicKey.toBase58() !== wallet.address) throw new Error("This wallet doesn't match its address. Nothing is shown.");
    return { address: wallet.address, privateKey: secretKeyToBase58(kp), phrase: secret.kind === "mnemonic" ? secret.phrase : null };
  } finally {
    // web3.js hands out copies of secretKey; wipe the bytes it keeps (best effort, as in mainnet.ts).
    (kp as unknown as { _keypair?: { secretKey?: Uint8Array } })._keypair?.secretKey?.fill(0);
  }
}

/* ---------------- forgot password (recovery phrase / private key) ---------------- */

/**
 * Where a forgot-password reset puts the only copies it cannot carry over (audit M12): when a
 * wallet exists only under the forgotten password and the user typed REMOVE, its sealed copy and
 * the old keyring record that opens it, as an append-only list. The active and kept wallets are
 * NOT archived (they live on under the new password or their own backup), so a reset that removes
 * nothing archives nothing and the forgotten password opens nothing left on the device. Nothing
 * here is ever read back into the live keyring by this module. Archives written by older versions
 * are left alone (they may hold an only copy). Never change this value.
 */
export const MAINNET_RECOVERY_ARCHIVE_KEY = "solportal.mainnet.recovery-archive.v1";

/** The exact text the user types to accept losing password access to the other wallets. */
export const RECOVERY_CONFIRM_WORD = "REMOVE";

export type RecoveryArchiveEntry = {
  v: 1;
  at: number;
  reason: "forgot-password";
  /** The keyring record as it was (null when the device had none yet). */
  keyring: KeyringRecord | null;
  /** The removed wallets' sealed copies only (older versions archived every sealed entry). */
  sealed: SealedWallet[];
  /** Wallets taken off the wallet list by this reset (ids/names/addresses only, no secrets). */
  removed: { id: string; name: string; address: string }[];
};

export type RecoveryOther = {
  id: string;
  name: string;
  address: string;
  /**
   * true: it has its own legacy password vault, which this reset never touches. It stays on the
   * device and asks for that old password once ("needs-old-password"), or can be re-imported.
   * false: it exists only under the forgotten SolPortal password, so it is taken off the wallet list
   * (its sealed copy goes to the recovery archive). It comes back only by importing its phrase/key.
   */
  keepsOldCopy: boolean;
};

export type RecoveryPlan = {
  /** Every wallet except the one being recovered. None of them opens with the new password. */
  others: RecoveryOther[];
  /** True when `others` is non-empty: the user must type RECOVERY_CONFIRM_WORD. */
  needsConfirm: boolean;
};

/** Pure: what a password reset by recovery phrase (no master key available) does to each other wallet. */
export function planRecovery(wallets: MainnetWallet[], activeAddress: string): RecoveryPlan {
  const others = wallets
    .filter((w) => w.address !== activeAddress)
    // The primary wallet always has its v1 vault; treat it as kept no matter what, so it is never removed.
    .map((w) => ({ id: w.id, name: w.name, address: w.address, keepsOldCopy: w.primary || w.vault !== null }));
  return { others, needsConfirm: others.length > 0 };
}

/** The other wallets would lose password access and the user didn't type REMOVE. Nothing was changed. */
export class RecoveryConfirmRequiredError extends Error {
  readonly count: number;
  constructor(count: number) {
    super(`Type ${RECOVERY_CONFIRM_WORD} to confirm. ${count} other wallet${count === 1 ? "" : "s"} won't open with your new password.`);
    this.name = "RecoveryConfirmRequiredError";
    this.count = count;
  }
}

function readArchive(store: KeyValueStore): unknown[] {
  try {
    const raw = store.getItem(MAINNET_RECOVERY_ARCHIVE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * The wallet-list writes a recovery makes, passed in by the caller (mainnet-wallets.ts's
 * recoveryWalletOps) so this keystore module never loads the wallet-list module.
 */
export type RecoveryWalletOps = {
  /** Every storage key `removeWallet` and `setActive` may write (snapshotted for rollback). */
  keys: string[];
  /** Deletes one wallet's entry (never called for the primary wallet). */
  removeWallet: (id: string) => void;
  setActive: (id: string) => void;
  /** Re-encrypts the ACTIVE wallet's legacy copy under the new password (audit M12), when offered. */
  rewriteVault?: (wallet: Pick<MainnetWallet, "id" | "address">, record: VaultRecord) => void;
};

/** Every key a recovery may write (a function: FACE_ID_PENDING_KEY is declared further down). */
function recoveryTouchedKeys(ops: RecoveryWalletOps): string[] {
  return [...new Set([MAINNET_KEYRING_KEY, MAINNET_WALLETS_V2_KEY, MAINNET_RECOVERY_ARCHIVE_KEY, FACE_ID_PENDING_KEY, ...ops.keys])];
}

export type RecoveryResult = {
  mk: Uint8Array;
  keypair: Keypair;
  /** Other wallets still on the device that now need their old password once. */
  kept: string[];
  /** Other wallets taken off the wallet list (sealed copy kept in the recovery archive). */
  removed: string[];
  /** Face ID was on before the reset (it is off now). */
  faceIdWasOn: boolean;
};

/**
 * Forgot password without Face ID: a NEW master key, the active wallet re-sealed under it from the
 * verified phrase/key, and the new password wrapping it. Face ID ends up off.
 *
 * Safety:
 * - Refuses (RecoveryMismatchError) unless `secret` derives `active.address`. Nothing is written.
 * - Refuses (RecoveryConfirmRequiredError) when other wallets exist and `confirm` isn't exactly REMOVE.
 * - Never deletes a legacy vault. The ACTIVE wallet's own legacy copy is re-encrypted under the
 *   new password when the verified secret is the same kind (audit M12), after the new keyring is
 *   saved; every other wallet's backup is untouched (a kept wallet still needs its old password).
 * - Only removed wallets' sealed copies (with the old keyring that opens them) go to the recovery
 *   archive; a reset that removes nothing archives nothing.
 * - Only wallets with no copy other than the forgotten-password one are taken off the list, and only
 *   after REMOVE. The primary wallet is never removed.
 * - All crypto runs first; the storage writes then run back to back, and on any failure every key
 *   touched is restored to its exact previous value.
 */
export async function recoverKeyringWithSecret(
  store: KeyValueStore,
  input: {
    wallets: MainnetWallet[];
    active: MainnetWallet;
    secret: StoredSecret;
    mode: ImportMode;
    newPassword: string;
    confirm: string;
    ops: RecoveryWalletOps;
    iterations?: number;
  },
): Promise<RecoveryResult> {
  const { wallets, active, secret, mode, newPassword, confirm, ops, iterations } = input;
  if (!recoveryMatches(secret, active.address)) throw new RecoveryMismatchError(mode);
  if (newPassword.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  const plan = planRecovery(wallets, active.address);
  if (plan.needsConfirm && confirm !== RECOVERY_CONFIRM_WORD) throw new RecoveryConfirmRequiredError(plan.others.length);

  const oldRing = readKeyring(store);
  const oldSealed = readSealed(store);
  const primaryIds = new Set(wallets.filter((w) => w.primary).map((w) => w.id));
  const toRemove = plan.others.filter((o) => !o.keepsOldCopy && !primaryIds.has(o.id));

  // Crypto first, nothing written yet.
  const mk = newMasterKey();
  let keypair: Keypair;
  let record: KeyringRecord;
  let sealed: SealedWallet;
  let legacyRewrite: VaultRecord | null = null;
  try {
    sealed = await sealSecret(mk, secret, active.address);
    const pw = await wrapWithPassword(mk, newPassword, iterations);
    if ((await decryptVault(pw, newPassword)) !== toB64(mk)) throw new Error("Couldn't verify the new password. Nothing was changed.");
    record = { v: 1, createdAt: Date.now(), pw };
    keypair = await openSealed(mk, sealed);
    legacyRewrite = ops.rewriteVault ? await prepareLegacyRewrite(active, secret, newPassword, iterations) : null;
  } catch (error) {
    wipe(mk);
    throw error;
  }

  const snapshot = snapshotKeys(store, recoveryTouchedKeys(ops));
  try {
    // Audit M12: archive only the removed wallets' only copies, never the active/kept ones.
    const removedSealed = oldSealed.filter((entry) => toRemove.some((o) => o.address === entry.address));
    if (removedSealed.length > 0) {
      const entry: RecoveryArchiveEntry = {
        v: 1,
        at: Date.now(),
        reason: "forgot-password",
        // Never archive the Telegram Face ID copy: a reset revokes it, removed wallets included.
        keyring: oldRing ? withoutTgFaceId(oldRing) : oldRing,
        sealed: removedSealed,
        removed: toRemove.map(({ id, name, address }) => ({ id, name, address })),
      };
      const json = JSON.stringify([...readArchive(store), entry]);
      store.setItem(MAINNET_RECOVERY_ARCHIVE_KEY, json);
      if (store.getItem(MAINNET_RECOVERY_ARCHIVE_KEY) !== json) throw new Error("This browser wouldn't save the backup copy (private mode?).");
    }
    // Unknown entries are kept; parsed old-MK entries are replaced by the new one (removed
    // wallets' copies are in the archive above; kept wallets live on in their legacy backup).
    const unknown = readRawSealed(store).filter((item) => parseSealed(item) === null);
    writeRawSealed(store, [...unknown, sealed]);
    writeKeyring(store, record);
    // After the new keyring: a crash here leaves the new password working live, with only the
    // offline backup still on the forgotten password (the live legacy fallback is off once sealed).
    if (legacyRewrite) ops.rewriteVault!(active, legacyRewrite);
    store.removeItem(FACE_ID_PENDING_KEY);
    for (const o of toRemove) ops.removeWallet(o.id);
    ops.setActive(active.id);
  } catch (error) {
    restoreKeys(store, snapshot);
    keypair.secretKey.fill(0);
    wipe(mk);
    throw new Error(`${error instanceof Error ? error.message : "Couldn't save."} Nothing was changed.`);
  }
  return {
    mk,
    keypair,
    kept: plan.others.filter((o) => o.keepsOldCopy).map((o) => o.address),
    removed: toRemove.map((o) => o.address),
    faceIdWasOn: Boolean(oldRing?.faceId || oldRing?.tgFaceId),
  };
}

/**
 * Forgot password WITH Face ID: the master key came from Face ID, so nothing is lost. Checks the
 * phrase/key against the active wallet, checks that MK really opens that wallet's sealed copy, then
 * re-wraps the SAME master key under the new password (MK is not rotated: Face ID, TON Connect
 * sessions and the claim-link seal are keyed by it). Audit M12: legacy backups MK provably holds
 * are re-encrypted under the new password too, keyring last, rollback on a thrown write; waiting
 * wallets keep their only copy. Every wallet and the Face ID copy stay. Throws on any mismatch.
 */
export async function resetPasswordWithMasterKey(
  store: KeyValueStore,
  mk: Uint8Array,
  input: { active: Pick<MainnetWallet, "address">; secret: StoredSecret; mode: ImportMode; newPassword: string; iterations?: number; legacy?: LegacyRevoke },
): Promise<void> {
  const { active, secret, mode, newPassword, iterations, legacy } = input;
  if (!recoveryMatches(secret, active.address)) throw new RecoveryMismatchError(mode);
  if (newPassword.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  const ring = readKeyring(store);
  if (!ring) throw new Error("No SolPortal password is set on this device yet.");
  const sealed = sealedFor(store, active.address);
  if (!sealed) throw new Error("This wallet isn't under your SolPortal password yet. Reset without Face ID instead.");
  (await openSealed(mk, sealed)).secretKey.fill(0); // throws if MK isn't this keyring's
  const pw = await wrapWithPassword(mk, newPassword, iterations);
  if ((await decryptVault(pw, newPassword)) !== toB64(mk)) throw new Error("Couldn't verify the new password. Nothing was changed.");
  const rewrites = await prepareLegacyRewrites(store, mk, legacy, newPassword, iterations);
  const snapshot = snapshotKeys(store, [MAINNET_KEYRING_KEY, ...(legacy?.ops.keys ?? [])]);
  try {
    for (const r of rewrites) legacy!.ops.rewriteVault(r.wallet, r.record);
    // Same rule as a password change: the Telegram Face ID copy is revoked, not carried over.
    writeKeyring(store, { ...withoutTgFaceId(readKeyring(store) ?? ring), pw });
  } catch (error) {
    restoreKeys(store, snapshot);
    throw new Error(`${error instanceof Error ? error.message : "Couldn't save."} Nothing was changed.`);
  }
}

/* ---------------- Face ID (WebAuthn PRF) ---------------- */

/** The WebAuthn calls, behind an interface so tests can mock the PRF output. */
export type PrfAuthenticator = {
  /**
   * Creates a platform passkey; returns its id and the PRF output if the authenticator gave one at
   * creation. `prfEnabled` is false when the passkey can't do PRF at all.
   */
  create(prfSalt: Uint8Array): Promise<{ credentialId: Uint8Array; prf: Uint8Array | null; prfEnabled: boolean }>;
  /**
   * Face ID prompt for that passkey (or, with null, any SolPortal passkey on this device); returns
   * the credential used and its PRF output (null when PRF isn't supported).
   */
  get(credentialId: Uint8Array | null, prfSalt: Uint8Array): Promise<{ credentialId: Uint8Array; prf: Uint8Array | null }>;
  rpId(): string;
};

/** A passkey was made but its PRF output still needs a Face ID prompt (a second tap on iOS). */
export const FACE_ID_PENDING_KEY = "solportal.mainnet.faceid-pending.v1";

type FaceIdPending = { v: 1; credentialId: string | null; prfSalt: string; rpId: string; createdAt: number };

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

/** Audit L3: a wiped (zeroed) or wrong-length master key is a locked session, never wrap material. */
export function assertLiveMasterKey(mk: Uint8Array): void {
  if (!mk || mk.length !== 32 || mk.every((b) => b === 0))
    throw new Error("SolPortal locked itself. Unlock with your password, then turn on Face ID.");
}

export async function wrapWithPrf(mk: Uint8Array, prf: Uint8Array, credentialId: Uint8Array, prfSalt: Uint8Array, rpId: string): Promise<FaceIdWrap> {
  assertLiveMasterKey(mk);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await prfKey(prf, prfSalt);
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, mk as BufferSource));
  return { v: 1, credentialId: toB64(credentialId), prfSalt: toB64(prfSalt), iv: toB64(iv), ct: toB64(ct), rpId, createdAt: Date.now() };
}

export async function unwrapWithPrf(wrap: FaceIdWrap, prf: Uint8Array): Promise<Uint8Array> {
  const key = await prfKey(prf, fromB64(wrap.prfSalt));
  try {
    const mk = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(wrap.iv) as BufferSource }, key, fromB64(wrap.ct) as BufferSource));
    if (mk.length !== 32 || mk.every((b) => b === 0)) throw new Error("bad");
    return mk;
  } catch {
    throw new Error("Face ID didn't match this device's saved unlock. Use your password.");
  }
}

export function faceIdEnabled(store: KeyValueStore): boolean {
  return Boolean(readKeyring(store)?.faceId);
}

function readPending(store: KeyValueStore): FaceIdPending | null {
  try {
    const raw = store.getItem(FACE_ID_PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as FaceIdPending;
    return p && p.v === 1 && typeof p.prfSalt === "string" ? p : null;
  } catch {
    return null;
  }
}

/** True when a passkey exists and one more Face ID tap finishes the setup. */
export function faceIdPending(store: KeyValueStore): boolean {
  return readPending(store) !== null;
}

export function faceIdMarkedUnsupported(store: KeyValueStore): boolean {
  return store.getItem(FACE_ID_UNSUPPORTED_KEY) === "1";
}

export type FaceIdSetupResult = "on" | "needs-finish";

async function storeWrap(store: KeyValueStore, mk: Uint8Array, prf: Uint8Array, credentialId: Uint8Array, salt: Uint8Array, rpId: string): Promise<void> {
  // The idle lock can wipe the session array in place while the passkey prompt is up.
  assertLiveMasterKey(mk);
  const ring = readKeyring(store);
  if (!ring) throw new Error("Set your SolPortal password first.");
  try {
    const wrap = await wrapWithPrf(mk, prf, credentialId, salt, rpId);
    const back = await unwrapWithPrf(wrap, prf);
    const same = back.length === mk.length && back.every((b, i) => b === mk[i]);
    wipe(back);
    if (!same) throw new Error("Couldn't verify Face ID. Nothing was changed.");
    writeKeyring(store, { ...(readKeyring(store) ?? ring), faceId: wrap });
    store.removeItem(FACE_ID_PENDING_KEY);
  } finally {
    wipe(prf);
  }
}

function markUnsupported(store: KeyValueStore): never {
  store.removeItem(FACE_ID_PENDING_KEY);
  store.setItem(FACE_ID_UNSUPPORTED_KEY, "1");
  throw new FaceIdUnsupportedError(FACE_ID_NO_PRF_MESSAGE);
}

/**
 * Turns Face ID on, in one or two taps. Must be called straight from the tap, with nothing awaited
 * before it: WebKit only allows navigator.credentials.create()/get() inside the user gesture, so
 * the WebAuthn call is the first thing that runs (all inputs are synchronous) and the master key is
 * wrapped only after it returns.
 * - First tap: creates the passkey. If it already gave the PRF output, Face ID is on ("on").
 *   iOS 18 usually gives only prf.enabled; the passkey is remembered and "needs-finish" comes back,
 *   because the get() that reads the PRF output needs a fresh tap.
 * - Next tap (pending passkey): get() on that passkey, wrap, "on".
 * - A passkey that already exists (InvalidStateError) is reused through get() on the next tap.
 * Nothing is written to the keyring unless the copy unwraps back to MK.
 */
export function enableFaceId(store: KeyValueStore, mk: Uint8Array, auth: PrfAuthenticator): Promise<FaceIdSetupResult> {
  try { assertLiveMasterKey(mk); } catch (e) { return Promise.reject(e); }
  const ring = readKeyring(store);
  if (!ring) return Promise.reject(new Error("Set your SolPortal password first."));
  const pending = readPending(store);
  if (pending) {
    const salt = fromB64(pending.prfSalt);
    const wantId = pending.credentialId ? fromB64(pending.credentialId) : null;
    return auth.get(wantId, salt).then(async (got) => {
      if (!got.prf) markUnsupported(store);
      await storeWrap(store, mk, got.prf, got.credentialId, salt, auth.rpId());
      return "on" as const;
    });
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const rpId = auth.rpId();
  const remember = (credentialId: Uint8Array | null) =>
    store.setItem(FACE_ID_PENDING_KEY, JSON.stringify({ v: 1, credentialId: credentialId ? toB64(credentialId) : null, prfSalt: toB64(salt), rpId, createdAt: Date.now() } satisfies FaceIdPending));
  return auth.create(salt).then(
    async (created): Promise<FaceIdSetupResult> => {
      if (created.prf) {
        await storeWrap(store, mk, created.prf, created.credentialId, salt, rpId);
        return "on";
      }
      if (!created.prfEnabled) markUnsupported(store);
      remember(created.credentialId);
      return "needs-finish";
    },
    (error: unknown): FaceIdSetupResult => {
      if (errName(error) === "InvalidStateError") {
        remember(null); // reuse the passkey that is already there, on the next tap
        return "needs-finish";
      }
      throw error;
    },
  );
}

/** Forgets a half-finished setup (the passkey itself stays in iPhone Settings → Passwords). */
export function cancelFaceIdSetup(store: KeyValueStore): void {
  store.removeItem(FACE_ID_PENDING_KEY);
}

/** MK from Face ID. Throws when Face ID is off, cancelled, or the passkey gives no PRF output. */
export async function unlockWithFaceId(store: KeyValueStore, auth: PrfAuthenticator): Promise<Uint8Array> {
  const wrap = readKeyring(store)?.faceId;
  if (!wrap) throw new Error("Face ID unlock is off.");
  // First await is the WebAuthn call itself, so it stays inside the tap's user activation.
  const { prf } = await auth.get(fromB64(wrap.credentialId), fromB64(wrap.prfSalt));
  if (!prf) throw new FaceIdUnsupportedError(FACE_ID_NO_PRF_MESSAGE);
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

/* ---------------- Telegram Face ID (BiometricManager) ---------------- */

/**
 * Face ID / fingerprint inside Telegram, where passkeys don't exist. Telegram's BiometricManager
 * keeps one app-supplied token in device secure storage and hands it back only after the native
 * biometric prompt (Bot API 7.2+). The token here is a random 256-bit device secret, nothing
 * else: never the password, phrase, private key or master key. On this device we store only MK
 * wrapped under a key HKDF-derived from that secret (domain-separated, random salt), with the
 * keyring's creation time and current password ciphertext as associated data — so the wrap opens
 * for this keyring under this password copy and nothing else, and any password change, reset or
 * wipe that drops or replaces either revokes it on this device (the token is removed best-effort
 * too, mainnet.ts). Residual, same as the old password: MK is not rotated, so a keyring copy
 * taken BEFORE the change, restored whole, plus the biometric prompt would still open it. No
 * on-device change can reach a copy already taken.
 *
 * Trust, plainly: the Telegram client holds the device secret and decides when to release it, and
 * script running in this page (XSS) could ask for the prompt like the app can. That is the same
 * page-trust the password already has; biometrics remove password typing, they are not a second
 * factor and never replace the password, which always works.
 *
 * The client itself is behind this interface (src/lib/telegram/biometric.ts adapts the SDK and
 * hands one out only for a server-verified launch), so tests drive a fake and the keystore chunk
 * loads no Telegram code.
 */
export type TelegramBiometricAuth = {
  type: "face" | "finger" | "unknown";
  accessRequested(): boolean;
  accessGranted(): boolean;
  tokenSaved(): boolean;
  requestAccess(reason: string): Promise<boolean>;
  /** The saved token after the native prompt, or null on cancel / failure / no answer. */
  authenticate(reason: string): Promise<string | null>;
  updateToken(token: string): Promise<boolean>;
  openSettings(): void;
};

export type TelegramFaceIdFailure = "unavailable" | "locked" | "denied" | "cancelled" | "stale" | "refused";

export class TelegramFaceIdError extends Error {
  readonly failure: TelegramFaceIdFailure;
  constructor(failure: TelegramFaceIdFailure, message: string) {
    super(message);
    this.name = "TelegramFaceIdError";
    this.failure = failure;
  }
}

const TG_FACE_ID_INFO = "solportal.mainnet.telegram-faceid.v1";
const TG_TOKEN_PREFIX = "sp1.";

function tgLabel(auth: TelegramBiometricAuth): string {
  return auth.type === "finger" ? "Fingerprint" : auth.type === "face" ? "Face ID" : "Biometrics";
}

function tgAad(ring: KeyringRecord): Uint8Array {
  return enc.encode(`${TG_FACE_ID_INFO}|${ring.createdAt}|${ring.pw.ct}`);
}

async function tgKey(secret: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  if (secret.length !== 32) throw new TelegramFaceIdError("stale", "Face ID didn't match this device's saved unlock. Use your password.");
  const base = await globalThis.crypto.subtle.importKey("raw", secret as BufferSource, "HKDF", false, ["deriveKey"]);
  return globalThis.crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: enc.encode(TG_FACE_ID_INFO) as BufferSource },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function wrapForTelegram(ring: KeyringRecord, mk: Uint8Array, secret: Uint8Array): Promise<TelegramFaceIdWrap> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await tgKey(secret, salt);
  const ct = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: tgAad(ring) as BufferSource }, key, mk as BufferSource),
  );
  return { v: 1, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct), createdAt: Date.now() };
}

/** MK from a Telegram wrap and device secret. Any damage, swap or stale copy fails the same plain way. */
export async function unwrapTelegramFaceId(ring: KeyringRecord, wrap: TelegramFaceIdWrap, secret: Uint8Array): Promise<Uint8Array> {
  const stale = () => new TelegramFaceIdError("stale", "Face ID didn't match this device's saved unlock. Use your password, then turn Face ID off and on again.");
  let salt: Uint8Array, iv: Uint8Array, ct: Uint8Array;
  try {
    if (!wrap || wrap.v !== 1) throw new Error("bad");
    salt = fromB64(wrap.salt);
    iv = fromB64(wrap.iv);
    ct = fromB64(wrap.ct);
  } catch {
    throw stale();
  }
  if (salt.length !== 32 || iv.length !== 12 || ct.length !== 48) throw stale();
  const key = await tgKey(secret, salt);
  try {
    const mk = new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: tgAad(ring) as BufferSource }, key, ct as BufferSource),
    );
    if (mk.length !== 32 || mk.every((b) => b === 0)) throw new Error("bad");
    return mk;
  } catch {
    throw stale();
  }
}

/** A Telegram Face ID copy exists (even a damaged one, so Security can still turn it off). */
export function telegramFaceIdEnabled(store: KeyValueStore): boolean {
  return Boolean(readKeyring(store)?.tgFaceId);
}

/** One biometric prompt at a time, whatever the taps do: a double tap joins the first call. */
let tgInFlight: { name: string; call: Promise<unknown> } | null = null;
function tgOnce<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (tgInFlight?.name === name) return tgInFlight.call as Promise<T>;
  if (tgInFlight) return tgInFlight.call.catch(() => undefined).then(() => tgOnce(name, run));
  const call = run().finally(() => {
    if (tgInFlight?.call === call) tgInFlight = null;
  });
  tgInFlight = { name, call };
  return call;
}

/**
 * Turns Telegram Face ID on. `auth` is null unless this is a server-verified Telegram launch with
 * biometrics, and `mk` is passed only for a session the password unlocked (mainnet.ts) — locked,
 * Face-ID-only and unverified sessions are refused here, before any prompt. Explicit tap only:
 * nothing in this module ever prompts on load.
 *
 * Order: permission, wrap proved to open back to MK, token into Telegram's secure storage, wrap
 * stored last. A crash before the last step leaves Face ID off and setup can simply run again
 * (a fresh secret overwrites the token). A refused local write removes the token again.
 */
export function enableTelegramFaceId(store: KeyValueStore, mk: Uint8Array | null, auth: TelegramBiometricAuth | null): Promise<void> {
  return tgOnce("enable", async () => {
    if (!auth) throw new TelegramFaceIdError("unavailable", "Face ID isn't available here. Your password still works.");
    const label = tgLabel(auth);
    if (!mk || mk.length !== 32 || mk.every((b) => b === 0))
      throw new TelegramFaceIdError("locked", `Unlock with your SolPortal password first, then turn on ${label}.`);
    const ring = readKeyring(store);
    if (!ring) throw new TelegramFaceIdError("locked", "Set your SolPortal password first.");
    if (!auth.accessGranted()) {
      const granted = await auth.requestAccess(`Use ${label} to unlock SolPortal on this device.`);
      if (!granted)
        throw new TelegramFaceIdError("denied", `${label} permission was declined. Your password still works.`);
    }
    // The idle lock can wipe the session array in place while the native prompt is up: a master
    // key that went to zeros mid-setup is a locked session, never something to wrap.
    if (mk.every((b) => b === 0))
      throw new TelegramFaceIdError("locked", `SolPortal locked itself. Unlock with your password, then turn on ${label}.`);
    const secret = globalThis.crypto.getRandomValues(new Uint8Array(32));
    try {
      const wrap = await wrapForTelegram(ring, mk, secret);
      const back = await unwrapTelegramFaceId(ring, wrap, secret);
      const same = back.length === mk.length && back.every((b, i) => b === mk[i]);
      wipe(back);
      if (!same) throw new TelegramFaceIdError("refused", `Couldn't verify ${label}. Nothing was changed.`);
      if (!(await auth.updateToken(TG_TOKEN_PREFIX + toB64(secret))))
        throw new TelegramFaceIdError("refused", `Telegram wouldn't save ${label} unlock. Nothing was changed.`);
      // Prove the prompt itself before calling it on: one real biometric check, token must match.
      if ((await auth.authenticate(`Confirm ${label} unlock for SolPortal.`)) !== TG_TOKEN_PREFIX + toB64(secret)) {
        await auth.updateToken("").catch(() => false);
        throw new TelegramFaceIdError("cancelled", `${label} wasn't confirmed. Nothing was changed.`);
      }
      if (mk.every((b) => b === 0)) {
        await auth.updateToken("").catch(() => false);
        throw new TelegramFaceIdError("locked", `SolPortal locked itself. Unlock with your password, then turn on ${label}.`);
      }
      try {
        // Re-read: the password copy the wrap is bound to must still be the stored one.
        const now = readKeyring(store);
        if (!now || now.createdAt !== ring.createdAt || now.pw.ct !== ring.pw.ct)
          throw new TelegramFaceIdError("stale", "Your password changed while setting up. Nothing was changed.");
        writeKeyring(store, { ...now, tgFaceId: wrap });
      } catch (error) {
        await auth.updateToken("").catch(() => false); // no wrap, no reason to leave the secret behind
        throw error;
      }
    } finally {
      wipe(secret);
    }
  });
}

/**
 * MK from Telegram Face ID. Cancel, denial, a revoked permission, a foreign or damaged token and
 * a stale wrap all fail closed to the password; the wrong-password guard is untouched either way
 * (biometrics neither spend nor reset password tries, so they can't be used to dodge the pause).
 */
export function unlockWithTelegramFaceId(store: KeyValueStore, auth: TelegramBiometricAuth | null): Promise<Uint8Array> {
  return tgOnce("unlock", async () => {
    if (!auth) throw new TelegramFaceIdError("unavailable", "Face ID isn't available here. Use your password.");
    const label = tgLabel(auth);
    const ring = readKeyring(store);
    const wrap = ring?.tgFaceId;
    if (!ring || !wrap) throw new TelegramFaceIdError("unavailable", `${label} unlock is off. Use your password.`);
    if (!auth.accessGranted())
      throw new TelegramFaceIdError("denied", `${label} permission is off in Telegram. Use your password.`);
    const token = await auth.authenticate(`Unlock SolPortal with ${label}.`);
    if (!token) throw new TelegramFaceIdError("cancelled", `${label} was cancelled. Use your password, or try again.`);
    let secret: Uint8Array;
    try {
      if (!token.startsWith(TG_TOKEN_PREFIX)) throw new Error("bad");
      secret = fromB64(token.slice(TG_TOKEN_PREFIX.length));
    } catch {
      throw new TelegramFaceIdError("stale", "Face ID didn't match this device's saved unlock. Use your password, then turn Face ID off and on again.");
    }
    try {
      return await unwrapTelegramFaceId(ring, wrap, secret);
    } finally {
      wipe(secret);
    }
  });
}

/**
 * Turns Telegram Face ID off. The local wrap goes first — that alone revokes it — then the token
 * is removed from Telegram's secure storage best-effort. Returns whether the client confirmed
 * the token removal, so the UI can say exactly what happened.
 */
export function disableTelegramFaceId(store: KeyValueStore, auth: TelegramBiometricAuth | null): Promise<boolean> {
  return tgOnce("disable", async () => {
    const ring = readKeyring(store);
    if (ring?.tgFaceId) writeKeyring(store, withoutTgFaceId(ring));
    if (!auth) return false;
    return auth.updateToken("").catch(() => false);
  });
}

/* ---------------- WebAuthn in the browser ---------------- */


type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } } };

function prfBytes(r: PrfResults | undefined): Uint8Array | null {
  const first = r?.prf?.results?.first;
  if (!first) return null;
  return first instanceof ArrayBuffer ? new Uint8Array(first.slice(0)) : new Uint8Array(first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength));
}

/** A standalone ArrayBuffer copy (WebKit is happiest with plain ArrayBuffers in WebAuthn options). */
function ab(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function rand(n: number): ArrayBuffer {
  return ab(globalThis.crypto.getRandomValues(new Uint8Array(n)));
}

/**
 * Real WebAuthn: platform authenticator, discoverable passkey, userVerification required, rp id =
 * this host. Both calls build their options synchronously and call navigator.credentials straight
 * away (no await before it) so Safari keeps the tap's user activation.
 */
export function webAuthnPrf(): PrfAuthenticator {
  const rpId = () => window.location.hostname;
  return {
    rpId,
    create(prfSalt) {
      const options: CredentialCreationOptions = {
        publicKey: {
          rp: { id: rpId(), name: "SolPortal" },
          user: { id: rand(16), name: "SolPortal Mainnet Wallet", displayName: "SolPortal Mainnet Wallet" },
          challenge: rand(32),
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", requireResidentKey: true, userVerification: "required" },
          attestation: "none",
          timeout: 60_000,
          extensions: { prf: { eval: { first: ab(prfSalt) } } } as AuthenticationExtensionsClientInputs,
        },
      };
      return navigator.credentials.create(options).then((c) => {
        const cred = c as PublicKeyCredential | null;
        if (!cred) throw namedError("NotAllowedError", "Face ID was cancelled.");
        const ext = cred.getClientExtensionResults() as PrfResults;
        const prf = prfBytes(ext);
        return { credentialId: new Uint8Array(cred.rawId), prf, prfEnabled: prf !== null || ext.prf?.enabled === true };
      });
    },
    get(credentialId, prfSalt) {
      const options: CredentialRequestOptions = {
        publicKey: {
          challenge: rand(32),
          rpId: rpId(),
          allowCredentials: credentialId ? [{ type: "public-key", id: ab(credentialId), transports: ["internal", "hybrid"] }] : [],
          userVerification: "required",
          timeout: 60_000,
          extensions: { prf: { eval: { first: ab(prfSalt) } } } as AuthenticationExtensionsClientInputs,
        },
      };
      return navigator.credentials.get(options).then((c) => {
        const cred = c as PublicKeyCredential | null;
        if (!cred) throw namedError("NotAllowedError", "Face ID was cancelled.");
        return { credentialId: new Uint8Array(cred.rawId), prf: prfBytes(cred.getClientExtensionResults() as PrfResults) };
      });
    },
  };
}

function namedError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}


export { WrongPasswordError };
