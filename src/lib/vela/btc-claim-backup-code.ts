// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Per-link BTC take-back backup code (PR1, zero production callers):
 * the Bitcoin twin of the Solana SPB1, Ethereum SPE1 and BNB SPN1
 * codes, with its own SPT1 prefix and domain-separated checksum so
 * no tab can open another chain's code. The code is
 * BEARER-EQUIVALENT — it carries the full 32-byte envelope private
 * key, so anyone holding it can take back or claim that link,
 * exactly like the link itself. It must never be logged, sent to a
 * server or analytics, put in a URL, or shown anywhere except the
 * create screen and behind an explicit tap in the dispatch list.
 *
 * Format (no entropy truncated for prettiness):
 *   SPT1-XXXX-XXXX-…  Crockford base32, groups of four, 144 body chars
 *   body bytes = [version=1][network 1=Bitcoin mainnet][private key 32]
 *                [envelope hash160 20][sender hash160 20]
 *                [amountSats u64 BE][expiry unix seconds u32 BE]
 *                + first 4 bytes of sha256(domain || payload)
 * Envelope + sender ride along as P2WPKH hash160s (bc1q only, the
 * one script the BTC signer spends): restore binds key -> envelope
 * and fails closed on mismatch, and take-back needs the sender
 * destination without asking the user to type it (a typed
 * destination invites wrong-destination take-back). Amount + expiry
 * are encoded so a restored dispatch shows the exact sealed amount;
 * expiry stays a take-back reminder only, never an auto-return.
 * The miner-fee reserve is not encoded: take-back sweeps whatever
 * confirmed coins the envelope holds, reserve included.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { decodeBtcClaimFragment, isBtcClaimKey } from "@/lib/vela/btc-claim-link";
import type { BtcClaimRecord, BtcClaimSecret } from "@/lib/vela/btc-claim-store";

export const BTC_CLAIM_BACKUP_CODE_PREFIX = "SPT1";
const VERSION = 1;
const NETWORK_BITCOIN_MAINNET = 1;
const DOMAIN = new TextEncoder().encode("solportal.btc-claim-backup-code.v1");
const PAYLOAD_BYTES = 2 + 32 + 20 + 20 + 8 + 4; // 86
const BODY_BYTES = PAYLOAD_BYTES + 4; // 90
const BODY_CHARS = (BODY_BYTES * 8) / 5; // 144, exact: no padding bits
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford: no I, L, O, U
/** Same sealed-amount bounds the fund check enforces (0.00005–0.002 BTC). */
const MIN_AMOUNT_SATS = 5_000n;
const MAX_AMOUNT_SATS = 200_000n;
/** Expiry sanity: not before 2025, not more than ~13 months out. Past is fine. */
const MIN_EXPIRY_UNIX = 1_735_689_600; // 2025-01-01T00:00:00Z
const MAX_EXPIRY_AHEAD_SECONDS = 400 * 24 * 60 * 60;

export type BtcClaimBackupCode = {
  privateKey: Uint8Array;
  envelopeAddress: string; // bc1q P2WPKH
  senderAddress: string; // bc1q P2WPKH
  amountSats: bigint;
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

/* ---- bech32 P2WPKH (local: btc-send.ts is keystore-chunk grouped;
 *      BIP173 vector-pinned in btc-claim-backup-code.test.ts) ---- */

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= gen[i]!;
  }
  return chk >>> 0;
}
function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}
function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0, bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from) return null;
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}

/** hash160 of a bc1q P2WPKH address, checksum-verified; null otherwise. */
function p2wpkhHash160(address: string): Uint8Array | null {
  const v = typeof address === "string" ? address.trim() : "";
  const lower = v.toLowerCase();
  if (v !== lower && v !== v.toUpperCase()) return null; // mixed case invalid bech32
  const pos = lower.lastIndexOf("1");
  if (pos !== 2 || lower.slice(0, pos) !== "bc" || lower.length !== 42) return null;
  const data: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const idx = BECH32_CHARSET.indexOf(ch);
    if (idx < 0) return null;
    data.push(idx);
  }
  if (data[0] !== 0 || bech32Polymod([...hrpExpand("bc"), ...data]) !== 1) return null;
  const program = convertBits(data.slice(1, -6), 5, 8, false);
  return program && program.length === 20 ? Uint8Array.from(program) : null;
}

function hash160ToAddress(hash160: Uint8Array): string {
  const data = [0, ...convertBits([...hash160], 8, 5, true)!];
  const polymod = bech32Polymod([...hrpExpand("bc"), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksumChars = Array.from({ length: 6 }, (_, i) =>
    BECH32_CHARSET[(polymod >> (5 * (5 - i))) & 31]!);
  return `bc1${data.map((d) => BECH32_CHARSET[d]!).join("")}${checksumChars.join("")}`;
}

/** Envelope hash160 a private key derives (compressed pubkey, BIP84). */
function derivedEnvelopeHash160(privateKey: Uint8Array): Uint8Array {
  return ripemd160(sha256(secp256k1.getPublicKey(privateKey, true)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/**
 * Builds the code for one BTC claim link. Throws on any mismatch:
 * encoding a code restore would refuse (or worse, one bound to a
 * different envelope) is a programmer error, never papered over.
 */
export function encodeBtcClaimBackupCode(input: BtcClaimBackupCode): string {
  if (!isBtcClaimKey(input.privateKey)) throw new Error("Claim key must be a valid 32-byte secp256k1 key.");
  const envelope = p2wpkhHash160(input.envelopeAddress);
  const sender = p2wpkhHash160(input.senderAddress);
  if (!envelope || envelope.every((b) => b === 0)) throw new Error("Envelope address is not valid.");
  if (!sender || sender.every((b) => b === 0)) throw new Error("Sender address is not valid.");
  if (sameBytes(envelope, sender)) throw new Error("Sender and envelope must differ.");
  if (!sameBytes(derivedEnvelopeHash160(input.privateKey), envelope))
    throw new Error("Claim key does not match the envelope address.");
  if (input.amountSats < MIN_AMOUNT_SATS || input.amountSats > MAX_AMOUNT_SATS)
    throw new Error("Amount is outside the BTC claim link bounds.");
  const expiryUnix = Math.floor(input.expiresAt / 1000);
  if (!Number.isFinite(input.expiresAt) || expiryUnix < MIN_EXPIRY_UNIX)
    throw new Error("Expiry is not valid.");
  const payload = new Uint8Array(PAYLOAD_BYTES);
  payload[0] = VERSION;
  payload[1] = NETWORK_BITCOIN_MAINNET;
  payload.set(input.privateKey, 2);
  payload.set(envelope, 34);
  payload.set(sender, 54);
  let amount = input.amountSats;
  for (let i = 81; i >= 74; i--) { payload[i] = Number(amount & 0xffn); amount >>= 8n; }
  payload[82] = (expiryUnix >>> 24) & 0xff;
  payload[83] = (expiryUnix >>> 16) & 0xff;
  payload[84] = (expiryUnix >>> 8) & 0xff;
  payload[85] = expiryUnix & 0xff;
  const body = new Uint8Array(BODY_BYTES);
  body.set(payload);
  body.set(checksum(payload), PAYLOAD_BYTES);
  const grouped = base32Encode(body).replace(/(.{4})(?=.)/g, "$1-");
  return `${BTC_CLAIM_BACKUP_CODE_PREFIX}-${grouped}`;
}

/** True when pasted text carries the Solana SPB1 prefix (wrong-tab refusal). */
export function isSolanaClaimBackupCodeTextForBtc(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPB[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/** True when pasted text carries the Ethereum SPE1 prefix (wrong-tab refusal). */
export function isEthClaimBackupCodeTextForBtc(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPE[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/** True when pasted text carries the BNB SPN1 prefix (wrong-tab refusal). */
export function isBnbClaimBackupCodeTextForBtc(input: string | null | undefined): boolean {
  if (typeof input !== "string" || input.length > 512) return false;
  return /^SPN[1IL]/i.test(input.trim().replace(/[\s-]+/g, ""));
}

/**
 * Strict parse: exact prefix, exact length, Crockford alphabet
 * (case-insensitive, group separators and the standard O->0 / I,L->1
 * aliases forgiven so a hand-copied code still reads), version +
 * network bytes known, checksum exact, key in range and deriving
 * the encoded envelope, sender distinct and non-zero, amount inside
 * the sealed bounds, expiry sane. Anything else is null — fail
 * closed, no partial restore, nothing repaired into a different
 * link. SPB1/SPE1/SPN1 codes refuse here by prefix and checksum
 * domain, and an SPT1 code refuses in their parsers the same way.
 */
export function parseBtcClaimBackupCode(
  input: string | null | undefined,
  nowMs: number = Date.now(),
): BtcClaimBackupCode | null {
  if (typeof input !== "string" || input.length > 512) return null;
  const compact = input.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (compact.length !== BTC_CLAIM_BACKUP_CODE_PREFIX.length + BODY_CHARS) return null;
  // Prefix digit takes the same I/L alias as the body; any other version digit refuses.
  if (!/^SPT[1IL]/.test(compact)) return null;
  const bodyText = compact.slice(BTC_CLAIM_BACKUP_CODE_PREFIX.length).replace(/O/g, "0").replace(/[IL]/g, "1");
  const body = base32Decode(bodyText);
  if (!body) return null;
  const payload = body.slice(0, PAYLOAD_BYTES);
  if (!sameBytes(body.slice(PAYLOAD_BYTES), checksum(payload))) return null;
  if (payload[0] !== VERSION || payload[1] !== NETWORK_BITCOIN_MAINNET) return null;
  const privateKey = payload.slice(2, 34);
  if (!isBtcClaimKey(privateKey)) return null;
  const envelope = payload.slice(34, 54);
  const sender = payload.slice(54, 74);
  if (envelope.every((b) => b === 0) || sender.every((b) => b === 0)) return null;
  if (sameBytes(envelope, sender)) return null;
  if (!sameBytes(derivedEnvelopeHash160(privateKey), envelope)) return null;
  let amountSats = 0n;
  for (let i = 74; i < 82; i++) amountSats = (amountSats << 8n) | BigInt(payload[i]!);
  if (amountSats < MIN_AMOUNT_SATS || amountSats > MAX_AMOUNT_SATS) return null;
  const expiryUnix = payload[82]! * 2 ** 24 + payload[83]! * 2 ** 16 + payload[84]! * 2 ** 8 + payload[85]!;
  if (expiryUnix < MIN_EXPIRY_UNIX) return null;
  if (expiryUnix > Math.floor(nowMs / 1000) + MAX_EXPIRY_AHEAD_SECONDS) return null;
  return {
    privateKey,
    envelopeAddress: hash160ToAddress(envelope),
    senderAddress: hash160ToAddress(sender),
    amountSats,
    expiresAt: expiryUnix * 1000,
  };
}

/**
 * Code for a stored/opened BTC claim fragment, bound to its saved
 * record. Null if the fragment or record fields are off.
 */
export function btcClaimBackupCodeFromFragment(
  fragment: string,
  record: Pick<BtcClaimRecord, "id" | "senderAddress" | "amountSats" | "expiresAt">,
): string | null {
  const key = decodeBtcClaimFragment(fragment);
  if (!key) return null;
  try {
    return encodeBtcClaimBackupCode({
      privateKey: key,
      envelopeAddress: record.id,
      senderAddress: record.senderAddress,
      amountSats: BigInt(record.amountSats),
      expiresAt: record.expiresAt,
    });
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}

/**
 * The saved record a restored code becomes. The caller seals the
 * fragment first (vault/device seal — never plain in localStorage,
 * enforced again by btc-claim-store) and passes it in; this helper
 * only shapes the record. Funding is "broadcast": a code is only
 * shown after funding broadcast was accepted, and Check reads the
 * real envelope coins, so a restored row never fakes money.
 * createdAt is the restore moment (or just before expiry for an
 * expired code, so the row honestly shows Take back now).
 */
export function restoredBtcClaimRecord(
  code: BtcClaimBackupCode,
  secret: BtcClaimSecret,
  nowMs: number,
): BtcClaimRecord {
  return {
    v: 1,
    id: code.envelopeAddress,
    chain: "bitcoin",
    amountSats: code.amountSats.toString(),
    senderAddress: code.senderAddress,
    createdAt: Math.min(nowMs, code.expiresAt - 1000),
    expiresAt: code.expiresAt,
    funding: "broadcast",
    takenBack: false,
    restored: true,
    secret,
  };
}
