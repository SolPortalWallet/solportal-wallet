// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BTC claim link — pure fragment rules (PR1, zero production
 * callers), wired end to end in PR2 (sender, /claim-btc receiver,
 * request, SPT1 take-back code, recall). Not live or proved until
 * merged, redeployed and tiny-proved on mainnet. Design
 * (assessment 2026-12-31, Joe-approved fee-free v1): fresh
 * secp256k1 envelope keypair in the sender's browser, envelope
 * address P2WPKH bc1q only (the one script the existing BTC signer
 * spends), the 32-byte private key in the URL fragment ONLY.
 * Server/OG/logs/analytics never see the secret, amount or envelope
 * address. Fee-free v1: a 0.5% fee output is below the 546-sat dust
 * limit at the beta value cap, so there is no fee pin and no fee
 * output; copy must say fee-free plainly. Claim/take-back sweep the
 * envelope UTXOs minus the miner fee to a pasted address after the
 * funding transaction has 1 confirmation; expiry is a take-back
 * reminder only — no auto-return without custody, and copy must
 * never imply otherwise.
 *
 * PREFIX: `x1m…` (XBT), NOT `t1m…`. The assessment's `t1m` already
 * belongs to TON/GRAM claim links (ton-address-codec.ts:
 * /^t1([mt])([A-Za-z0-9_-]{43})$/), byte-identical in shape to a
 * 32-byte base64url BTC key — a BTC fragment would decode as a GRAM
 * seed and vice versa. `x1m` collides with nothing in the repo and
 * the Solana `c1m…`, Ethereum `e1m…`, BNB `b1m…` and TON
 * `t1m…`/`t1t…` parsers all refuse it, and vice versa (pinned in
 * btc-claim-link.test.ts). Manager/Joe to confirm the prefix before
 * merge; it is one constant here.
 */
// Dependency-free by design: btc-send.ts is keystore-chunk grouped.
// Fund/sweep/relay math lives in btc-send.ts; the key range check is
// duplicated there for the signer (both covered by tests).
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** True only for a usable secp256k1 private key: 32 bytes, 1 <= k < n. */
export function isBtcClaimKey(key: Uint8Array): boolean {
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
export function newBtcClaimKey(): Uint8Array {
  for (;;) {
    const key = new Uint8Array(32);
    globalThis.crypto.getRandomValues(key);
    if (isBtcClaimKey(key)) return key;
  }
}

/** Fragment payload, "x1m" + base64url(private key). Mainnet only in v1. */
export function encodeBtcClaimFragment(key: Uint8Array): string {
  if (!isBtcClaimKey(key)) throw new Error("Claim key must be a valid 32-byte secp256k1 key.");
  return `x1m${encodeBase64Url(key)}`;
}

/**
 * Parses a BTC claim fragment (with or without "#"). Null for
 * anything malformed — including Solana `c1m…`/`c1d…`, Ethereum
 * `e1m…`, BNB `b1m…` and TON `t1m…`/`t1t…` fragments, which must
 * never open a BTC envelope, and vice versa.
 */
export function decodeBtcClaimFragment(fragment: string | null | undefined): Uint8Array | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const m = /^x1m([A-Za-z0-9_-]{43})$/.exec(f);
  if (!m) return null;
  const key = decodeBase64Url(m[1]!);
  return key && isBtcClaimKey(key) ? key : null;
}

/* ---------------- expiry (reminder only) ---------------- */

export const BTC_CLAIM_EXPIRY_DAYS = [1, 7, 30] as const;
export const BTC_CLAIM_EXPIRY_DEFAULT_DAYS = 7;
/** Honest expiry copy: the link stays live; nothing returns by itself. */
export const BTC_CLAIM_EXPIRY_COPY =
  "Expiry is a reminder to take it back. The link stays live until it's claimed or you take it back — it never returns by itself.";
/** Confirmation honesty: no claim/take-back before 1 confirmation. */
export const BTC_CLAIM_CONFIRMATION_COPY =
  "Sealing — waiting for Bitcoin confirmation. The link opens after the funding transaction confirms, usually about 10 minutes.";
/** Race honesty: claim vs take-back are double-spends of one UTXO set. */
export const BTC_CLAIM_RACE_COPY =
  "Claim and take-back race on the same coins — the first one to confirm lands. Nothing is final until it confirms.";

export function btcClaimExpiryMs(createdAtMs: number, days: number): number | null {
  if (!Number.isFinite(createdAtMs)) return null;
  if (!(BTC_CLAIM_EXPIRY_DAYS as readonly number[]).includes(days)) return null;
  return createdAtMs + days * 24 * 60 * 60 * 1000;
}
