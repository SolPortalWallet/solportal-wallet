// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet wallet (beta): key-handling half of mainnet-core.ts. Import parsing (recovery phrase or
 * base58 key), address preview, and the v1 vault record (create, unlock). Loaded only behind a
 * dynamic import, in the separately built keystore chunk (scripts/key-bundle.mjs).
 *
 * Moved verbatim from mainnet-core.ts (audit M6); behaviour is unchanged.
 */
import type { Keypair } from "@solana/web3.js";
import {
  isValidMnemonic,
  keypairFromBase58,
  keypairFromStored,
  newMnemonic,
  normalizePhrase,
  type StoredSecret,
} from "../../../extension/src/shared/keys.ts";
import {
  decryptVault,
  encryptVault,
  WrongPasswordError,
} from "../../../extension/src/shared/vault.ts";
import { LEGACY_MIN_PASSWORD, type VaultRecord } from "@/lib/vela/mainnet-core";

export { WrongPasswordError, newMnemonic, type StoredSecret };

export function parseImport(input: string): StoredSecret {
  const t = input.trim();
  if (!t) throw new Error("Paste a recovery phrase or a private key.");
  const words = normalizePhrase(t).split(" ");
  if (words.length >= 12) {
    if (![12, 15, 18, 21, 24].includes(words.length))
      throw new Error("A recovery phrase has 12 or 24 words.");
    if (!isValidMnemonic(t))
      throw new Error("That recovery phrase isn't valid. Check the spelling and word order.");
    return { kind: "mnemonic", phrase: normalizePhrase(t) };
  }
  if (/\s/.test(t)) throw new Error("A recovery phrase has 12 or 24 words.");
  keypairFromBase58(t); // throws a readable error
  return { kind: "secretKey", secretKey: t };
}

export type ImportMode = "phrase" | "key";

/** Like parseImport, but for one tab: the phrase tab only takes a phrase, the key tab only a base58 key. */
export function parseImportAs(input: string, mode: ImportMode): StoredSecret {
  const t = input.trim();
  if (mode === "key") {
    if (!t) throw new Error("Paste a base58 private key.");
    if (/\s/.test(t))
      throw new Error("That looks like a recovery phrase. Use the Recovery phrase tab.");
    if (t.startsWith("["))
      throw new Error("Paste the base58 key (one long string), not the [1,2,3…] byte list.");
    try {
      keypairFromBase58(t);
    } catch {
      throw new Error(
        "That isn't a valid base58 private key. Copy it again from the wallet's Export private key screen.",
      );
    }
    return { kind: "secretKey", secretKey: t };
  }
  if (!t) throw new Error("Paste a recovery phrase.");
  const s = parseImport(t);
  if (s.kind !== "mnemonic")
    throw new Error("That looks like a private key. Use the Private key tab.");
  return s;
}

/** The public address an import would add, derived locally (shown so the user can confirm it before saving). */
export function importAddress(secret: StoredSecret): string {
  return keypairFromStored(secret).publicKey.toBase58();
}

export async function createVaultRecord(
  secret: StoredSecret,
  password: string,
  iterations?: number,
): Promise<{ record: VaultRecord; keypair: Keypair }> {
  if (password.length < LEGACY_MIN_PASSWORD)
    throw new Error(`Use at least ${LEGACY_MIN_PASSWORD} characters.`);
  const keypair = keypairFromStored(secret);
  const blob = await encryptVault(JSON.stringify(secret), password, iterations);
  return {
    record: {
      v: 1,
      address: keypair.publicKey.toBase58(),
      kind: secret.kind,
      createdAt: Date.now(),
      blob,
    },
    keypair,
  };
}

/** Decrypts and re-derives; refuses a vault whose key doesn't match its stored address. */
export async function unlockVaultRecord(record: VaultRecord, password: string): Promise<Keypair> {
  const plain = await decryptVault(record.blob, password);
  const keypair = keypairFromStored(JSON.parse(plain) as StoredSecret);
  if (keypair.publicKey.toBase58() !== record.address)
    throw new Error("This vault doesn't match its address. Nothing was changed.");
  return keypair;
}

/* ---------------- forgot password: does this phrase / key belong to the wallet? ---------------- */

export const RECOVERY_PHRASE_MISMATCH = "That phrase doesn't match this wallet";
export const RECOVERY_KEY_MISMATCH = "That private key doesn't match this wallet";

/** Thrown when a valid phrase or key derives a different address than the wallet being recovered. */
export class RecoveryMismatchError extends Error {
  constructor(mode: ImportMode) {
    super(mode === "key" ? RECOVERY_KEY_MISMATCH : RECOVERY_PHRASE_MISMATCH);
    this.name = "RecoveryMismatchError";
  }
}

/** True when `secret` derives exactly `expectedAddress` (same derivation as import). */
export function recoveryMatches(secret: StoredSecret, expectedAddress: string): boolean {
  if (!expectedAddress) return false;
  return importAddress(secret) === expectedAddress;
}

/**
 * Forgot password, step 1: parses the input exactly like the import tabs (parseImportAs), derives
 * the address the import flow would, and returns the secret only when it is `expectedAddress`.
 * Throws the import parser's readable errors, or RecoveryMismatchError. Stores and logs nothing.
 */
export function verifyRecoverySecret(input: string, mode: ImportMode, expectedAddress: string): StoredSecret {
  const secret = parseImportAs(input, mode);
  if (!recoveryMatches(secret, expectedAddress)) throw new RecoveryMismatchError(mode);
  return secret;
}
