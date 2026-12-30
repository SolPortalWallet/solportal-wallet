// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Password vault. The secret is encrypted with AES-GCM-256; the key comes from the
 * password through PBKDF2-SHA256. Only ciphertext, salt and IV are ever stored
 * (chrome.storage.local). Plain WebCrypto, so it runs the same in the extension and
 * in Node tests.
 */
import { WrongPasswordError } from "./vault-error.ts";

export const PBKDF2_ITERATIONS = 600_000;
/**
 * Audit L4: stored KDF parameters are unauthenticated until decryption succeeds, so a
 * tampered blob must not hang unlock. Iterations are capped well above the shipped
 * 600k (headroom for a future raise) and the blob shape is checked before any PBKDF2
 * work. A lowered iteration count cannot weaken an existing ciphertext — it was
 * encrypted under the original count, so decryption simply fails.
 */
export const PBKDF2_MAX_ITERATIONS = 2_000_000;
export const VAULT_DAMAGED_MESSAGE = "This wallet's saved data is damaged or was changed, so SolPortal won't try to unlock it. Restore from your recovery phrase or private key.";

export type VaultBlob = {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string; // base64
  iv: string; // base64
  ct: string; // base64 (AES-GCM ciphertext + tag)
};

export { WrongPasswordError };

export function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

export function fromB64(value: string): Uint8Array {
  const s = atob(value);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function checkedBlob(blob: VaultBlob): { salt: Uint8Array; iv: Uint8Array; ct: Uint8Array } {
  const bad = () => { throw new Error(VAULT_DAMAGED_MESSAGE); };
  if (!blob || typeof blob !== "object" || blob.v !== 1 || blob.kdf !== "PBKDF2-SHA256") bad();
  if (!Number.isSafeInteger(blob.iterations) || blob.iterations < 1 || blob.iterations > PBKDF2_MAX_ITERATIONS) bad();
  let salt: Uint8Array, iv: Uint8Array, ct: Uint8Array;
  try {
    salt = fromB64(blob.salt); iv = fromB64(blob.iv); ct = fromB64(blob.ct);
  } catch { return bad(); }
  if (salt.length < 16 || salt.length > 64 || iv.length !== 12 || ct.length < 17 || ct.length > 65_536) bad();
  return { salt, iv, ct };
}

export async function encryptVault(
  plaintext: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultBlob> {
  if (!password) throw new Error("Password required");
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS)
    throw new Error(VAULT_DAMAGED_MESSAGE);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)),
  );
  return { v: 1, kdf: "PBKDF2-SHA256", iterations, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptVault(blob: VaultBlob, password: string): Promise<string> {
  const { salt, iv, ct } = checkedBlob(blob);
  const key = await deriveKey(password, salt, blob.iterations);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ct as BufferSource,
    );
    return new TextDecoder().decode(pt);
  } catch {
    throw new WrongPasswordError();
  }
}
