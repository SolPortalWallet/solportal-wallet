// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH claim link — pure rules only (PR1). No route, door, signer
 * wiring, or broadcast ships here; ETH is not claimable until PR2
 * plus a tiny mainnet proof. Design (assessment 2026-12-31):
 * fresh secp256k1 envelope keypair in the sender's browser, the
 * 32-byte private key in the URL fragment ONLY under the versioned
 * `e1m…` prefix (the Solana `c1m…` parser refuses it and vice
 * versa), server/OG/logs/analytics never see the secret, amount,
 * or envelope address. Claim/take-back sweep the envelope balance
 * minus claim gas to a pasted address; expiry is a take-back
 * reminder only — no auto-return without custody, and copy must
 * never imply otherwise.
 */
import {
  ETH_GAS_LIMIT, ETH_MAX_FEE_PER_GAS_CEILING, ETH_MAX_PRIORITY_FEE_CEILING, ETH_SEND_CAP_WEI,
  validateEthDestination,
} from "@/lib/vela/eth-send";
import type { SendResult } from "@/lib/vela/send-contract";

const refuse = (code: "over-cap" | "bad-address" | "unsupported", reason: string) =>
  ({ ok: false, code, reason }) as const;

/* ---------------- fragment format ---------------- */

const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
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

/** True only for a usable secp256k1 private key: 32 bytes, 1 <= k < n. */
export function isEthClaimKey(key: Uint8Array): boolean {
  if (key.length !== 32) return false;
  let value = 0n;
  for (const b of key) value = value * 256n + BigInt(b);
  return value >= 1n && value < SECP256K1_ORDER;
}

/** New random envelope key (Web Crypto), resampled until in range. */
export function newEthClaimKey(): Uint8Array {
  for (;;) {
    const key = new Uint8Array(32);
    globalThis.crypto.getRandomValues(key);
    if (isEthClaimKey(key)) return key;
  }
}

/** Fragment payload, "e1m" + base64url(private key). Mainnet only in v1. */
export function encodeEthClaimFragment(key: Uint8Array): string {
  if (!isEthClaimKey(key)) throw new Error("Claim key must be a valid 32-byte secp256k1 key.");
  return `e1m${encodeBase64Url(key)}`;
}

/**
 * Parses an ETH claim fragment (with or without "#"). Null for
 * anything malformed — including Solana `c1m…`/`c1d…` fragments,
 * which must never open an ETH envelope, and vice versa.
 */
export function decodeEthClaimFragment(fragment: string | null | undefined): Uint8Array | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const m = /^e1m([A-Za-z0-9_-]{43})$/.exec(f);
  if (!m) return null;
  const key = decodeBase64Url(m[1]!);
  return key && isEthClaimKey(key) ? key : null;
}

/* ---------------- expiry (reminder only) ---------------- */

export const ETH_CLAIM_EXPIRY_DAYS = [1, 7, 30] as const;
export const ETH_CLAIM_EXPIRY_DEFAULT_DAYS = 7;
/** Honest expiry copy: the link stays live; nothing returns by itself. */
export const ETH_CLAIM_EXPIRY_COPY =
  "Expiry is a reminder to take it back. The link stays live until it's claimed or you take it back — it never returns by itself.";

export function ethClaimExpiryMs(createdAtMs: number, days: number): number | null {
  if (!Number.isFinite(createdAtMs)) return null;
  if (!(ETH_CLAIM_EXPIRY_DAYS as readonly number[]).includes(days)) return null;
  return createdAtMs + days * 24 * 60 * 60 * 1000;
}

/* ---------------- claim / take-back sweep ---------------- */

/**
 * Sweep value for claim or take-back: envelope balance minus the
 * claim gas maximum, so the receiver gets the full amount plus any
 * unused reserve. Chunked at the plain-send relay cap (0.04 ETH):
 * a top-up past the cap sweeps in chunks, remainder stays in the
 * envelope for the next nonce — never widen the relay guard, it
 * cannot verify envelope provenance. Refuses when gas would eat the whole
 * balance: wait for lower gas or top up the envelope address.
 * Destination must be a valid non-envelope address; mixed-case
 * EIP-55 checksum is verified where keccak lives (signer, PR2).
 */
export function ethClaimSweep(input: {
  balanceWei: bigint;
  destination: string;
  envelopeAddress: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}): SendResult<{ destination: string; valueWei: bigint; gasMaxWei: bigint; remainderWei: bigint }> {
  const dest = validateEthDestination(input.destination, input.envelopeAddress);
  if (!dest.ok) return dest;
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return refuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > ETH_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > ETH_MAX_PRIORITY_FEE_CEILING)
    return refuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const gasMaxWei = ETH_GAS_LIMIT * input.maxFeePerGas;
  if (input.balanceWei <= gasMaxWei)
    return refuse("over-cap", "Gas would eat the whole link right now. Wait for lower gas, or top up the envelope address. Nothing was sent.");
  const sweepableWei = input.balanceWei - gasMaxWei;
  const valueWei = sweepableWei > ETH_SEND_CAP_WEI ? ETH_SEND_CAP_WEI : sweepableWei;
  return { ok: true, value: { destination: dest.value.address, valueWei, gasMaxWei, remainderWei: sweepableWei - valueWei } };
}

/**
 * Claim vs take-back race: both sign the envelope's next nonce, so
 * the first mined wins. Once the chain nonce has advanced past the
 * reviewed nonce, the link is already claimed or taken back and a
 * second sweep can never land — show that, never retry blindly.
 */
export function ethClaimAlreadySettled(reviewedNonce: bigint, chainNonce: bigint): boolean {
  return chainNonce > reviewedNonce;
}
