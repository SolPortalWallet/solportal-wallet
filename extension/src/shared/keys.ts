// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/*! spw-sig:c847599183d2a613bdcda418 */
/**
 * Real key material: BIP39 (English, 12 words) + SLIP-0010 ed25519 derivation on the
 * Solana path m/44'/501'/0'/0' (same as Phantom / Solflare / solana-keygen --derivation-path).
 * Never uses the web app's DEMO wordlist in src/lib/vela/crypto.ts.
 */
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { HDKey } from "micro-ed25519-hdkey";
import { Keypair } from "@solana/web3.js";
import { base58Decode, base58Encode } from "../../../src/lib/vela/crypto.ts";
import { normalizePhrase } from "./phrase.ts";

export const SOLANA_PATH = "m/44'/501'/0'/0'";

export type StoredSecret = { kind: "mnemonic"; phrase: string } | { kind: "secretKey"; secretKey: string };

export { normalizePhrase };

export function newMnemonic(): string {
  return generateMnemonic(wordlist, 128); // 12 words
}

export function isValidMnemonic(phrase: string): boolean {
  return validateMnemonic(normalizePhrase(phrase), wordlist);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function keypairFromMnemonic(phrase: string, path = SOLANA_PATH): Keypair {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const node = HDKey.fromMasterSeed(toHex(seed)).derive(path);
  return Keypair.fromSeed(node.privateKey);
}

/** Accepts a base58 64-byte secret key (Phantom export format) or a 32-byte seed. */
export function keypairFromBase58(value: string): Keypair {
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(value.trim());
  } catch {
    throw new Error("Not a base58 private key");
  }
  if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
  if (bytes.length === 32) return Keypair.fromSeed(bytes);
  throw new Error("Private key must be 64 bytes (or a 32-byte seed)");
}

export function keypairFromStored(secret: StoredSecret): Keypair {
  return secret.kind === "mnemonic" ? keypairFromMnemonic(secret.phrase) : keypairFromBase58(secret.secretKey);
}

export function secretKeyToBase58(kp: Keypair): string {
  return base58Encode(kp.secretKey);
}
