// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Per-link BNB take-back backup code: the BNB Chain twin of the Solana
 * SPB1 code (claim-backup-code.ts) and SPE1 Ethereum code, with its own SPN1 prefix and
 * domain-separated checksum so neither tab can open the other's code.
 * The code is BEARER-EQUIVALENT — it carries the full 32-byte envelope
 * private key, so anyone holding it can take back or claim that link,
 * exactly like the link itself. It must never be logged, sent to a
 * server or analytics, put in a URL, or shown anywhere except the
 * create screen and behind an explicit tap in the dispatch list.
 *
 * Format (no entropy truncated for prettiness):
 *   SPN1-XXXX-XXXX-…  Crockford base32, groups of four, 144 body chars
 *   body bytes = [version=1][chain 56=BNB Chain][private key 32]
 *                [envelope address 20][sender address 20]
 *                [amountWei u64 BE][expiry unix seconds u32 BE]
 *                + first 4 bytes of sha256(domain || payload)
 * Envelope + sender ride along explicitly: restore binds key ->
 * envelope and fails closed on mismatch, and take-back needs the
 * sender destination without asking the user to type it (a typed
 * destination invites wrong-destination take-back). Amount + expiry
 * are encoded so a restored dispatch shows the exact sealed amount;
 * expiry stays a take-back reminder only, never an auto-return.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { decodeBnbClaimFragment, isBnbClaimKey } from "@/lib/vela/bnb-claim-link";
import type { BnbClaimRecord, BnbClaimSecret } from "@/lib/vela/bnb-claim-store";

export const BNB_CLAIM_BACKUP_CODE_PREFIX = "SPN1";
const VERSION = 1;
const CHAIN_BNB_CHAIN = 56;
const DOMAIN = new TextEncoder().encode("solportal.bnb-claim-backup-code.v1");
const PAYLOAD_BYTES = 2 + 32 + 20 + 20 + 8 + 4; // 86
const BODY_BYTES = PAYLOAD_BYTES + 4; // 90
const BODY_CHARS = (BODY_BYTES * 8) / 5; // 144, exact: no padding bits
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford: no I, L, O, U
/** Same sealed-amount bounds the store validator enforces (0.001–0.2 BNB). */
const MIN_AMOUNT_WEI = 1_000_000_000_000_000n;
const MAX_AMOUNT_WEI = 200_000_000_000_000_000n;
/** Expiry sanity: not before 2025, not more than ~13 months out. Past is fine. */
const MIN_EXPIRY_UNIX = 1_735_689_600; // 2025-01-01T00:00:00Z
const MAX_EXPIRY_AHEAD_SECONDS = 400 * 24 * 60 * 60;

export type BnbClaimBackupCode = {
  privateKey: Uint8Array;
  envelopeAddress: string;
  senderAddress: string;
  amountWei: bigint;
  expiresAt: number; // ms
};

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

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function addressBytes(address: string): Uint8Array | null {
  if (!ADDRESS.test(address)) return null;
  const out = new Uint8Array(20);
  for (let i = 0; i < 20; i++) out[i] = parseInt(address.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

function bytesToAddress(bytes: Uint8Array): string {
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Envelope address a private key derives (keccak of the uncompressed pubkey). */
function derivedEnvelopeBytes(privateKey: Uint8Array): Uint8Array {
  const pub = secp256k1.getPublicKey(privateKey, false); // 65 bytes, 0x04 prefix
  return keccak_256(pub.subarray(1)).subarray(12);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/**
 * Builds the code for one BNB claim link. Throws on any mismatch:
 * encoding a code restore would refuse (or worse, one bound to a
 * different envelope) is a programmer error, never papered over.
 */
export function encodeBnbClaimBackupCode(input: BnbClaimBackupCode): string {
  if (!isBnbClaimKey(input.privateKey)) throw new Error("Claim key must be a valid 32-byte secp256k1 key.");
  const envelope = addressBytes(input.envelopeAddress);
  const sender = addressBytes(input.senderAddress);
  if (!envelope || /^0x0+$/.test(input.envelopeAddress)) throw new Error("Envelope address is not valid.");
  if (!sender || /^0x0+$/.test(input.senderAddress)) throw new Error("Sender address is not valid.");
  if (sameBytes(envelope, sender)) throw new Error("Sender and envelope must differ.");
  if (!sameBytes(derivedEnvelopeBytes(input.privateKey), envelope))
    throw new Error("Claim key does not match the envelope address.");
  if (input.amountWei < MIN_AMOUNT_WEI || input.amountWei > MAX_AMOUNT_WEI)
    throw new Error("Amount is outside the BNB claim link bounds.");
  const expiryUnix = Math.floor(input.expiresAt / 1000);
  if (!Number.isFinite(input.expiresAt) || expiryUnix < MIN_EXPIRY_UNIX)
    throw new Error("Expiry is not valid.");
  const payload = new Uint8Array(PAYLOAD_BYTES);
  payload[0] = VERSION;
  payload[1] = CHAIN_BNB_CHAIN;
  payload.set(input.privateKey, 2);
  payload.set(envelope, 34);
  payload.set(sender, 54);
  let amount = input.amountWei;
  for (let i = 81; i >= 74; i--) { payload[i] = Number(amount & 0xffn); amount >>= 8n; }
  payload[82] = (expiryUnix >>> 24) & 0xff;
  payload[83] = (expiryUnix >>> 16) & 0xff;
  payload[84] = (expiryUnix >>> 8) & 0xff;
  payload[85] = expiryUnix & 0xff;
  const body = new Uint8Array(BODY_BYTES);
  body.set(payload);
  body.set(checksum(payload), PAYLOAD_BYTES);
  const grouped = base32Encode(body).replace(/(.{4})(?=.)/g, "$1-");
  return `${BNB_CLAIM_BACKUP_CODE_PREFIX}-${grouped}`;
}

/**
 * Code for a stored/opened BNB claim fragment, bound to its saved
 * record. Null if the fragment or record fields are off.
 */
export function bnbClaimBackupCodeFromFragment(
  fragment: string,
  record: Pick<BnbClaimRecord, "id" | "senderAddress" | "amountWei" | "expiresAt">,
): string | null {
  const key = decodeBnbClaimFragment(fragment);
  if (!key) return null;
  try {
    return encodeBnbClaimBackupCode({
      privateKey: key,
      envelopeAddress: record.id,
      senderAddress: record.senderAddress,
      amountWei: BigInt(record.amountWei),
      expiresAt: record.expiresAt,
    });
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}

/** True when pasted text carries the Ethereum SPE1 prefix (wrong-tab refusal). */
export function isEthClaimBackupCodeText(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPE[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/** True when pasted text carries the Solana SPB1 prefix (wrong-tab refusal). */
export function isSolanaClaimBackupCodeText(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPB[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/**
 * Strict parse: exact prefix, exact length, Crockford alphabet
 * (case-insensitive, group separators and the standard O->0 / I,L->1
 * aliases forgiven so a hand-copied code still reads), version + chain
 * bytes known, checksum exact, key in range and deriving the encoded
 * envelope, sender distinct and non-zero, amount inside the sealed
 * bounds, expiry sane. Anything else is null — fail closed, no
 * partial restore, nothing repaired into a different link.
 */
export function parseBnbClaimBackupCode(
  input: string | null | undefined,
  nowMs: number = Date.now(),
): BnbClaimBackupCode | null {
  if (typeof input !== "string" || input.length > 512) return null;
  const compact = input.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (compact.length !== BNB_CLAIM_BACKUP_CODE_PREFIX.length + BODY_CHARS) return null;
  // Prefix digit takes the same I/L alias as the body; any other version digit refuses.
  if (!/^SPN[1IL]/.test(compact)) return null;
  const bodyText = compact.slice(BNB_CLAIM_BACKUP_CODE_PREFIX.length).replace(/O/g, "0").replace(/[IL]/g, "1");
  const body = base32Decode(bodyText);
  if (!body) return null;
  const payload = body.slice(0, PAYLOAD_BYTES);
  if (!sameBytes(body.slice(PAYLOAD_BYTES), checksum(payload))) return null;
  if (payload[0] !== VERSION || payload[1] !== CHAIN_BNB_CHAIN) return null;
  const privateKey = payload.slice(2, 34);
  if (!isBnbClaimKey(privateKey)) return null;
  const envelope = payload.slice(34, 54);
  const sender = payload.slice(54, 74);
  if (envelope.every((b) => b === 0) || sender.every((b) => b === 0)) return null;
  if (sameBytes(envelope, sender)) return null;
  if (!sameBytes(derivedEnvelopeBytes(privateKey), envelope)) return null;
  let amountWei = 0n;
  for (let i = 74; i < 82; i++) amountWei = (amountWei << 8n) | BigInt(payload[i]!);
  if (amountWei < MIN_AMOUNT_WEI || amountWei > MAX_AMOUNT_WEI) return null;
  const expiryUnix = payload[82]! * 2 ** 24 + payload[83]! * 2 ** 16 + payload[84]! * 2 ** 8 + payload[85]!;
  if (expiryUnix < MIN_EXPIRY_UNIX) return null;
  if (expiryUnix > Math.floor(nowMs / 1000) + MAX_EXPIRY_AHEAD_SECONDS) return null;
  return {
    privateKey,
    envelopeAddress: bytesToAddress(envelope),
    senderAddress: bytesToAddress(sender),
    amountWei,
    expiresAt: expiryUnix * 1000,
  };
}

/**
 * The saved record a restored code becomes. The caller seals the
 * fragment first (vault/device seal — never plain in localStorage,
 * enforced again by bnb-claim-store) and passes it in; this helper
 * only shapes the record. Funding is "confirmed": a code is only
 * shown after both funding legs confirmed, and Check reads the real
 * envelope balance, so a restored row never fakes money. createdAt
 * is the restore moment (or just before expiry for an expired code,
 * so the row honestly shows Take back now).
 */
export function restoredBnbClaimRecord(
  code: BnbClaimBackupCode,
  secret: BnbClaimSecret,
  nowMs: number,
): BnbClaimRecord {
  return {
    v: 1,
    id: code.envelopeAddress,
    chain: "bnb-chain",
    amountWei: code.amountWei.toString(),
    senderAddress: code.senderAddress,
    createdAt: Math.min(nowMs, code.expiresAt - 1000),
    expiresAt: code.expiresAt,
    funding: "confirmed",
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
