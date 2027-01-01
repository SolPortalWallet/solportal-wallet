// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB claim link — pure fragment rules (PR1), wired end to end in
 * PR2 (sender, /claim-bnb receiver, request, SPN1 take-back code,
 * recall). Not live or proved until merged, redeployed and
 * tiny-proved on mainnet. Design (assessment 2026-12-31):
 * fresh secp256k1 envelope keypair in the sender's browser, the
 * 32-byte private key in the URL fragment ONLY under the versioned
 * `b1m…` prefix (the Solana `c1m…` and Ethereum `e1m…` parsers refuse it and vice versa), server/OG/logs/analytics never see the secret or amount.
 * Opt-in wallet-save sends the envelope address as plaintext recall
 * metadata beside AES-GCM ciphertext (secret/amount stay sealed). Claim/take-back sweep the envelope balance
 * minus claim gas to a pasted address; expiry is a take-back
 * reminder only — no auto-return without custody, and copy must
 * never imply otherwise.
 */
// Dependency-free by design: eth-send.ts is keystore-chunk grouped. Sweep math
// lives in eth-send.ts; the key range check is duplicated there
// for the signer (both covered by tests).
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** True only for a usable secp256k1 private key: 32 bytes, 1 <= k < n. */
export function isBnbClaimKey(key: Uint8Array): boolean {
  if (key.length !== 32) return false;
  let value = 0n;
  for (const b of key) value = value * 256n + BigInt(b);
  return value >= 1n && value < SECP256K1_ORDER;
}

/* ---------------- fragment format ---------------- */

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Canonical base64url, no padding. 32 bytes encode to 43 chars. */
function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64URL[a >> 2]! + B64URL[((a & 3) << 4) | (b >> 4)]!;
    if (i + 1 < bytes.length) out += B64URL[((b & 15) << 2) | (c >> 6)]!;
    if (i + 2 < bytes.length) out += B64URL[c & 63]!;
  }
  return out;
}

function decodeBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of text) {
    acc = (acc << 6) | B64URL.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  const out = Uint8Array.from(bytes);
  // Canonical only: re-encoding must reproduce the input exactly, so
  // padded, truncated, or non-zero-tail spellings of a key refuse.
  return encodeBase64Url(out) === text ? out : null;
}


/** New random envelope key (Web Crypto), resampled until in range. */
export function newBnbClaimKey(): Uint8Array {
  for (;;) {
    const key = new Uint8Array(32);
    globalThis.crypto.getRandomValues(key);
    if (isBnbClaimKey(key)) return key;
  }
}

/** Fragment payload, "b1m" + base64url(private key). Mainnet only in v1. */
export function encodeBnbClaimFragment(key: Uint8Array): string {
  if (!isBnbClaimKey(key)) throw new Error("Claim key must be a valid 32-byte secp256k1 key.");
  return `b1m${encodeBase64Url(key)}`;
}

/**
 * Parses a BNB claim fragment (with or without "#"). Null for
 * anything malformed — including Solana `c1m…`/`c1d…` and Ethereum `e1m…` fragments,
 * which must never open a BNB envelope, and vice versa.
 */
export function decodeBnbClaimFragment(fragment: string | null | undefined): Uint8Array | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const m = /^b1m([A-Za-z0-9_-]{43})$/.exec(f);
  if (!m) return null;
  const key = decodeBase64Url(m[1]!);
  return key && isBnbClaimKey(key) ? key : null;
}

/* ---------------- expiry (reminder only) ---------------- */

export const BNB_CLAIM_EXPIRY_DAYS = [1, 7, 30] as const;
export const BNB_CLAIM_EXPIRY_DEFAULT_DAYS = 7;
/** Honest expiry copy: the link stays live; nothing returns by itself. */
export const BNB_CLAIM_EXPIRY_COPY =
  "Expiry is a reminder to take it back. The link stays live until it's claimed or you take it back — it never returns by itself.";

export function bnbClaimExpiryMs(createdAtMs: number, days: number): number | null {
  if (!Number.isFinite(createdAtMs)) return null;
  if (!(BNB_CLAIM_EXPIRY_DAYS as readonly number[]).includes(days)) return null;
  return createdAtMs + days * 24 * 60 * 60 * 1000;
}

/* ---------------- claim / take-back sweep ---------------- */


/**
 * Claim vs take-back race: both sign the envelope's next nonce, so
 * the first mined wins. Once the chain nonce has advanced past the
 * reviewed nonce, the link is already claimed or taken back and a
 * second sweep can never land — show that, never retry blindly.
 */
export function bnbClaimAlreadySettled(reviewedNonce: bigint, chainNonce: bigint): boolean {
  return chainNonce > reviewedNonce;
}
