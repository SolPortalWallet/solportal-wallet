// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Per-claim take-back backup code: one grouped copy-paste code per claim link, easier to
 * keep than the encrypted recall-backup file (claim-recall-backup.ts, which stays the
 * advanced option). The code is BEARER-EQUIVALENT — it carries the full 32-byte claim
 * seed, so anyone holding it can take back or claim that link, exactly like the link
 * itself. It must never be logged, sent to a server or analytics, put in a URL, or shown
 * anywhere except the create screen and behind an explicit tap in the saved-links list.
 *
 * Format (no entropy truncated for prettiness):
 *   SPB1-XXXX-XXXX-…  Crockford base32, groups of four, 112 body characters
 *   body bytes = [version=1][network 1=mainnet 2=devnet][seed 32][claim address 32]
 *                + first 4 bytes of sha256(domain || payload) as checksum
 * The claim address rides along explicitly so restore can bind seed -> address and fail
 * closed on any mismatch, the same binding #478 import checks. A typo breaks the
 * checksum and parses to null; nothing is ever "repaired" into a different claim.
 */
import { PublicKey } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { claimKeypair, decodeClaimFragment, type ClaimNetwork } from "@/lib/vela/claim-link";
import type { ClaimLinkRecord, StoredClaimSecret } from "@/lib/vela/claim-store";

export const CLAIM_BACKUP_CODE_PREFIX = "SPB1";
const VERSION = 1;
const NET_BYTE: Record<ClaimNetwork, number> = { mainnet: 1, devnet: 2 };
const DOMAIN = new TextEncoder().encode("solportal.claim-backup-code.v1");
const PAYLOAD_BYTES = 2 + 32 + 32;
const BODY_BYTES = PAYLOAD_BYTES + 4;
const BODY_CHARS = (BODY_BYTES * 8) / 5; // 112, exact: no padding bits
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford: no I, L, O, U

export type ClaimBackupCode = { network: ClaimNetwork; seed: Uint8Array; claimAddress: string };

function checksum(payload: Uint8Array): Uint8Array {
  const input = new Uint8Array(DOMAIN.length + payload.length);
  input.set(DOMAIN);
  input.set(payload, DOMAIN.length);
  return sha256(input).slice(0, 4);
}

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Uint8Array | null {
  if (text.length !== BODY_CHARS) return null;
  const out = new Uint8Array(BODY_BYTES);
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const ch of text) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) return null;
    acc = (acc << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >>> bits) & 0xff;
    }
  }
  return at === BODY_BYTES && bits === 0 ? out : null;
}

/**
 * Builds the code for one claim. Throws on a seed/address mismatch: encoding a code that
 * restore would refuse (or worse, one bound to a different claim) is a programmer error,
 * never something to paper over.
 */
export function encodeClaimBackupCode(input: ClaimBackupCode): string {
  if (input.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  const derived = claimKeypair(input.seed).publicKey;
  if (derived.toBase58() !== input.claimAddress) throw new Error("Claim seed does not match the claim address.");
  const payload = new Uint8Array(PAYLOAD_BYTES);
  payload[0] = VERSION;
  payload[1] = NET_BYTE[input.network];
  payload.set(input.seed, 2);
  payload.set(derived.toBytes(), 34);
  const body = new Uint8Array(BODY_BYTES);
  body.set(payload);
  body.set(checksum(payload), PAYLOAD_BYTES);
  const grouped = base32Encode(body).replace(/(.{4})(?=.)/g, "$1-");
  return `${CLAIM_BACKUP_CODE_PREFIX}-${grouped}`;
}

/** Code for a stored/opened claim fragment, bound to its saved claim address. Null if either is off. */
export function claimBackupCodeFromFragment(fragment: string, claimAddress: string): string | null {
  const decoded = decodeClaimFragment(fragment);
  if (!decoded) return null;
  try {
    return encodeClaimBackupCode({ network: decoded.network, seed: decoded.seed, claimAddress });
  } catch {
    return null;
  }
}

/**
 * Strict parse: exact prefix, exact length, Crockford alphabet (case-insensitive, group
 * separators and the standard O->0 / I,L->1 aliases forgiven so a hand-copied code still
 * reads), version + network bytes known, checksum exact, and the seed must derive the
 * encoded claim address. Anything else is null — fail closed, no partial restore.
 */
export function parseClaimBackupCode(input: string | null | undefined): ClaimBackupCode | null {
  if (typeof input !== "string" || input.length > 512) return null;
  const compact = input.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (compact.length !== CLAIM_BACKUP_CODE_PREFIX.length + BODY_CHARS) return null;
  // Prefix digit takes the same I/L alias as the body; any other version digit refuses.
  if (!/^SPB[1IL]/.test(compact)) return null;
  const bodyText = compact.slice(CLAIM_BACKUP_CODE_PREFIX.length).replace(/O/g, "0").replace(/[IL]/g, "1");
  const body = base32Decode(bodyText);
  if (!body) return null;
  const payload = body.slice(0, PAYLOAD_BYTES);
  const expected = checksum(payload);
  let diff = 0;
  for (let i = 0; i < 4; i++) diff |= body[PAYLOAD_BYTES + i]! ^ expected[i]!;
  if (diff !== 0) return null;
  if (payload[0] !== VERSION) return null;
  const network: ClaimNetwork | null = payload[1] === NET_BYTE.mainnet ? "mainnet" : payload[1] === NET_BYTE.devnet ? "devnet" : null;
  if (!network) return null;
  const seed = payload.slice(2, 34);
  const addressBytes = payload.slice(34, 66);
  const derived = claimKeypair(seed).publicKey;
  const derivedBytes = derived.toBytes();
  let addressDiff = 0;
  for (let i = 0; i < 32; i++) addressDiff |= derivedBytes[i]! ^ addressBytes[i]!;
  if (addressDiff !== 0) return null;
  return { network, seed, claimAddress: new PublicKey(addressBytes).toBase58() };
}

/** True when pasted text carries the BNB SPN1 prefix (wrong-tab refusal). Prefix-only: no secp256k1 import in this module. */
export function isBnbClaimBackupCodeText(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPN[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/** True when pasted text carries the Ethereum SPE1 prefix (wrong-tab refusal). */
export function isEthClaimBackupCodeText(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPE[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/**
 * The saved record a restored code becomes. The caller seals the fragment first
 * (SolPortal-password seal, or device seal for an outside-wallet sender — mainnet is
 * never plain in localStorage, enforced again by claim-store) and passes it in; this
 * helper only shapes the record. Amount/token are not in the code, so the record is
 * marked restored with amount "0" as an explicit unknown, never a displayed balance.
 */
export function restoredClaimRecord(code: ClaimBackupCode, secret: StoredClaimSecret, createdAt: number): ClaimLinkRecord {
  return {
    v: 1,
    id: code.claimAddress,
    network: code.network,
    token: "SOL",
    amount: "0",
    handle: null,
    note: null,
    createdAt,
    claimAddress: code.claimAddress,
    ref: null,
    takenBack: false,
    restored: true,
    secret,
  };
}

/** True when pasted text carries the Bitcoin SPT1 prefix (wrong-tab refusal). */
export function isBtcClaimBackupCodeText(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPT[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}
