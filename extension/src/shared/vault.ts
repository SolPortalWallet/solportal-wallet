// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Password vault. The secret is encrypted with AES-GCM-256; the key comes from the
 * password through PBKDF2-SHA256. Only ciphertext, salt and IV are ever stored
 * (chrome.storage.local). Plain WebCrypto, so it runs the same in the extension and
 * in Node tests.
 */
import { WrongPasswordError } from "./vault-error.ts";

export const PBKDF2_ITERATIONS = 600_000;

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

export async function encryptVault(
  plaintext: string,
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<VaultBlob> {
  if (!password) throw new Error("Password required");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)),
  );
  return { v: 1, kdf: "PBKDF2-SHA256", iterations, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptVault(blob: VaultBlob, password: string): Promise<string> {
  const key = await deriveKey(password, fromB64(blob.salt), blob.iterations);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(blob.iv) as BufferSource },
      key,
      fromB64(blob.ct) as BufferSource,
    );
    return new TextDecoder().decode(pt);
  } catch {
    throw new WrongPasswordError();
  }
}
