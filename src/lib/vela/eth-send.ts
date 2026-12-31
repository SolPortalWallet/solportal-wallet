// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR3 Ethereum native ETH plain send — pure rules, no key material.
 * Signer (mainnet-multichain.ts, keystore chunk) builds the exact
 * type-2 transaction from structured intent and re-checks every
 * field here before signing: chainId 1 only, empty data, empty
 * access list, gasLimit exactly 21000, signer fee ceilings, dual
 * beta cap (0.04 ETH unit ceiling AND 1 SOL-equivalent value cap on
 * amount + fee maximum, fresh two-source price, lower wins).
 * ERC-20 stays gated until PR4: this module cannot encode calldata.
 */
import type { PriceQuote, SendResult } from "@/lib/vela/send-contract";

/**
 * Dependency-free by design (keystore chunk rule, scripts/key-bundle):
 * the signer imports this module, so it must not pull shell modules
 * back into the keystore. Cap constants mirror the send-contract
 * registry row; eth-send.test.ts pins them equal so they cannot drift.
 */
const sendRefuse = (code: "over-cap" | "bad-address" | "unsupported" | "unpriced" | "stale-price" | "price-divergence", reason: string) =>
  ({ ok: false, code, reason }) as const;
export const ETH_VALUE_CAP_SOL = 1;
const PRICE_MAX_AGE_MS = 120_000;
const PRICE_MAX_DIVERGENCE = 0.05;

function freshEthPrice(a: PriceQuote | null, b: PriceQuote | null, nowMs: number): SendResult<number> {
  if (!a || !b) return sendRefuse("unpriced", "No fresh price for ETH, so the beta cap can't be checked. Sending is paused.");
  if (!Number.isFinite(nowMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
  for (const q of [a, b]) {
    if (!Number.isFinite(q.atMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0) return sendRefuse("unpriced", "Price for ETH isn't usable, so the beta cap can't be checked.");
    if (nowMs - q.atMs > PRICE_MAX_AGE_MS || q.atMs > nowMs + 30_000) return sendRefuse("stale-price", "Price is stale. Refresh and review again before sending.");
  }
  const hi = Math.max(a.solPerUnit, b.solPerUnit);
  const lo = Math.min(a.solPerUnit, b.solPerUnit);
  if ((hi - lo) / lo > PRICE_MAX_DIVERGENCE) return sendRefuse("price-divergence", "Price sources disagree, so the beta cap can't be checked safely.");
  return { ok: true, value: hi };
}

export const ETH_CHAIN_ID = 1;
export const ETH_DECIMALS = 18;
export const ETH_GAS_LIMIT = 21_000n;
/** Signer ceilings: RPC above these refuses, never auto-raises. */
export const ETH_MAX_FEE_PER_GAS_CEILING = 250_000_000_000n; // 250 gwei
export const ETH_MAX_PRIORITY_FEE_CEILING = 25_000_000_000n; // 25 gwei
export const ETH_FEE_MAX_CEILING_WEI = ETH_GAS_LIMIT * ETH_MAX_FEE_PER_GAS_CEILING; // 0.00525 ETH
export const ETH_SEND_CAP_WEI = 40_000_000_000_000_000n; // 0.04 ETH, mirrors registry

export type EthSendIntent = {
  /** Full recipient, exactly as reviewed (EIP-55 checksummed by signer). */
  destination: string;
  amountWei: bigint;
  expiresAtMs: number;
};

export type EthTxFields = {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  to: string;
  value: bigint;
  data: Uint8Array;
  accessList: ReadonlyArray<readonly [string, readonly string[]]>;
};

/** Format wei as a plain ETH decimal, trailing zeros trimmed. */
export function formatEth(wei: bigint): string {
  if (wei < 0n) return "0";
  const base = 10n ** 18n;
  const whole = wei / base;
  const frac = (wei % base).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Parse a plain ETH decimal to wei; null on junk or >18 places. Never floats. */
export function parseEth(value: string): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > 18) return null;
  return BigInt(whole!) * 10n ** 18n + BigInt(frac.padEnd(18, "0") || "0");
}

/**
 * Destination shape only (0x+40hex, non-zero). Mixed-case EIP-55
 * checksum is verified in the keystore signer, which owns keccak;
 * a bad checksum refuses there with zero signatures.
 */
export function validateEthDestination(to: string, from?: string): SendResult<{ address: string; mixedCase: boolean }> {
  const v = typeof to === "string" ? to.trim() : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(v))
    return sendRefuse("bad-address", "That isn't a valid Ethereum address (0x followed by 40 characters). Nothing was sent.");
  const body = v.slice(2);
  if (/^0+$/.test(body)) return sendRefuse("bad-address", "That's the zero address. Funds sent there are burned. Nothing was sent.");
  // Precompiles / low addresses burn plain sends; refuse the first 256.
  if (BigInt(v) < 256n) return sendRefuse("bad-address", "That's a system address, not a wallet. Nothing was sent.");
  if (from && v.toLowerCase() === from.toLowerCase())
    return sendRefuse("bad-address", "That's this wallet's own Ethereum address. Nothing was sent.");
  const mixedCase = body !== body.toLowerCase() && body !== body.toUpperCase();
  return { ok: true, value: { address: v, mixedCase } };
}

/**
 * Dual cap + fee ceilings on exact fields. Value cap covers
 * amount + fee maximum (gas is native value leaving the wallet),
 * priced fresh from two sources at sign time; higher price wins.
 */
export function checkEthSendCap(input: {
  amountWei: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasLimit: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; solPerEth: number; feeMaxWei: bigint }> {
  if (input.gasLimit !== ETH_GAS_LIMIT)
    return sendRefuse("unsupported", "Only a plain ETH transfer (21,000 gas) can be signed here. Nothing was sent.");
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas < 0n || input.maxPriorityFeePerGas > input.maxFeePerGas)
    return sendRefuse("unsupported", "Gas price is invalid. Nothing was sent.");
  if (input.maxFeePerGas > ETH_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > ETH_MAX_PRIORITY_FEE_CEILING)
    return sendRefuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");
  const feeMaxWei = input.gasLimit * input.maxFeePerGas;
  if (feeMaxWei > ETH_FEE_MAX_CEILING_WEI)
    return sendRefuse("over-cap", "Fee maximum is above the beta ceiling. Nothing was sent.");
  const price = freshEthPrice(input.prices[0], input.prices[1], input.nowMs);
  if (!price.ok) return price;
  if (input.amountWei <= 0n) return sendRefuse("over-cap", "Enter an amount above zero.");
  if (input.amountWei > ETH_SEND_CAP_WEI)
    return sendRefuse("over-cap", "Beta cap: up to 0.04 ETH per send. Nothing was sent.");
  const totalWei = input.amountWei + feeMaxWei;
  const valueSol = (Number(totalWei / 10n ** 18n) + Number(totalWei % 10n ** 18n) / 1e18) * price.value;
  if (!Number.isFinite(valueSol) || valueSol > ETH_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 1 SOL of value per send, including the fee maximum. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max((valueSol / ETH_VALUE_CAP_SOL) * 100,
    Number((input.amountWei * 10_000n) / ETH_SEND_CAP_WEI) / 100));
  return { ok: true, value: { capSharePct, valueSol, solPerEth: price.value, feeMaxWei } };
}

/* ---------------- RLP (closed shape only) ---------------- */

type RlpItem = Uint8Array | RlpItem[];

function rlpLength(length: number, offset: number): Uint8Array {
  if (length <= 55) return Uint8Array.of(offset + length);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Uint8Array.of(offset + 55 + bytes.length, ...bytes);
}

export function rlpEncode(item: RlpItem): Uint8Array {
  if (Array.isArray(item)) {
    const parts = item.map(rlpEncode);
    const payload = concatBytes(parts);
    return concatBytes([rlpLength(payload.length, 0xc0), payload]);
  }
  if (item.length === 1 && item[0]! < 0x80) return item;
  return concatBytes([rlpLength(item.length, 0x80), item]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Minimal big-endian bytes; 0 encodes as empty (RLP integer rule). */
export function bigintBytes(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("Negative transaction field. Nothing was sent.");
  if (value === 0n) return new Uint8Array(0);
  const hex = value.toString(16);
  const padded = hex.length % 2 ? `0${hex}` : hex;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function hexBytes(hex: string): Uint8Array {
  const body = hex.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]*$/.test(body) || body.length % 2) throw new Error("Bad hex field. Nothing was sent.");
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const bytesHex = (bytes: Uint8Array): string =>
  `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Unsigned type-2 payload fields in EIP-1559 order. Closed: no data, no access list entries. */
export function ethTxUnsignedFields(tx: EthTxFields): RlpItem[] {
  return [
    bigintBytes(tx.chainId),
    bigintBytes(tx.nonce),
    bigintBytes(tx.maxPriorityFeePerGas),
    bigintBytes(tx.maxFeePerGas),
    bigintBytes(tx.gasLimit),
    hexBytes(tx.to),
    bigintBytes(tx.value),
    tx.data,
    tx.accessList.map(([address, keys]) => [hexBytes(address), keys.map(hexBytes)] as RlpItem),
  ];
}

/** Bytes that get hashed+sign­ed: 0x02 || rlp(unsigned fields). */
export function ethTxSigningPayload(tx: EthTxFields): Uint8Array {
  return concatBytes([Uint8Array.of(0x02), rlpEncode(ethTxUnsignedFields(tx))]);
}

/** Signed raw transaction: 0x02 || rlp(unsigned fields + yParity, r, s). */
export function ethTxRaw(tx: EthTxFields, yParity: number, r: bigint, s: bigint): Uint8Array {
  if (yParity !== 0 && yParity !== 1) throw new Error("Bad signature parity. Nothing was sent.");
  return concatBytes([
    Uint8Array.of(0x02),
    rlpEncode([...ethTxUnsignedFields(tx), bigintBytes(BigInt(yParity)), bigintBytes(r), bigintBytes(s)]),
  ]);
}

/* ---------------- decode-check exact bytes ---------------- */

function rlpDecode(bytes: Uint8Array, offset: number): { item: RlpItem; next: number } {
  if (offset >= bytes.length) throw new Error("Truncated transaction.");
  const prefix = bytes[offset]!;
  if (prefix < 0x80) return { item: bytes.subarray(offset, offset + 1), next: offset + 1 };
  const readLength = (lenOfLen: number, base: number): { length: number; start: number } => {
    if (lenOfLen === 0) return { length: prefix - base, start: offset + 1 };
    const start = offset + 1;
    if (start + lenOfLen > bytes.length) throw new Error("Truncated transaction.");
    let length = 0;
    for (let i = 0; i < lenOfLen; i++) length = length * 256 + bytes[start + i]!;
    if (length <= 55) throw new Error("Non-canonical RLP length.");
    return { length, start: start + lenOfLen };
  };
  if (prefix <= 0xb7) {
    const { length, start } = readLength(0, 0x80);
    if (start + length > bytes.length) throw new Error("Truncated transaction.");
    const item = bytes.subarray(start, start + length);
    if (length === 1 && item[0]! < 0x80) throw new Error("Non-canonical RLP string.");
    return { item, next: start + length };
  }
  if (prefix <= 0xbf) {
    const { length, start } = readLength(prefix - 0xb7, 0xb7);
    if (start + length > bytes.length) throw new Error("Truncated transaction.");
    return { item: bytes.subarray(start, start + length), next: start + length };
  }
  const isShort = prefix <= 0xf7;
  const { length, start } = isShort ? readLength(0, 0xc0) : readLength(prefix - 0xf7, 0xf7);
  const end = start + length;
  if (end > bytes.length) throw new Error("Truncated transaction.");
  const items: RlpItem[] = [];
  let cursor = start;
  while (cursor < end) {
    const decoded = rlpDecode(bytes, cursor);
    items.push(decoded.item);
    cursor = decoded.next;
  }
  if (cursor !== end) throw new Error("Malformed RLP list.");
  return { item: items, next: end };
}

const itemBigint = (item: RlpItem): bigint => {
  if (Array.isArray(item)) throw new Error("Transaction field has the wrong shape.");
  if (item.length > 0 && item[0] === 0) throw new Error("Non-canonical transaction integer.");
  let value = 0n;
  for (const b of item) value = value * 256n + BigInt(b);
  return value;
};

/**
 * Decode-check a signed raw type-2 transaction against the reviewed
 * intent: exactly 12 fields, chainId 1, empty data, empty access
 * list, gas 21000, destination/value/nonce/fees byte-equal to the
 * plan. Anything else refuses — approve/transferFrom/calldata are
 * impossible in this shape and tampering fails here.
 */
export function checkEthRawTx(raw: Uint8Array, expected: EthTxFields): void {
  if (raw[0] !== 0x02) throw new Error("Only type-2 Ethereum transactions can be sent. Nothing was sent.");
  const { item, next } = rlpDecode(raw, 1);
  if (next !== raw.length || !Array.isArray(item) || item.length !== 12)
    throw new Error("Ethereum transaction shape isn't the reviewed send. Nothing was sent.");
  const [chainId, nonce, priority, maxFee, gas, to, value, data, accessList, yParity, r, s] = item as RlpItem[];
  if (itemBigint(chainId!) !== BigInt(ETH_CHAIN_ID)) throw new Error("Wrong Ethereum chain. Nothing was sent.");
  if (itemBigint(nonce!) !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (itemBigint(priority!) !== expected.maxPriorityFeePerGas || itemBigint(maxFee!) !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (itemBigint(gas!) !== ETH_GAS_LIMIT) throw new Error("Gas limit isn't the reviewed 21000. Nothing was sent.");
  if (Array.isArray(to) || bytesHex(to as Uint8Array) !== expected.to.toLowerCase())
    throw new Error("Recipient changed since review. Nothing was sent.");
  if (itemBigint(value!) !== expected.value) throw new Error("Amount changed since review. Nothing was sent.");
  if (Array.isArray(data) || (data as Uint8Array).length !== 0)
    throw new Error("ETH plain send carries no contract data. Nothing was sent.");
  if (!Array.isArray(accessList) || accessList.length !== 0)
    throw new Error("ETH plain send carries no access list. Nothing was sent.");
  const parity = itemBigint(yParity!);
  if (parity !== 0n && parity !== 1n) throw new Error("Bad signature parity. Nothing was sent.");
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const rv = itemBigint(r!); const sv = itemBigint(s!);
  if (rv <= 0n || rv >= order || sv <= 0n || sv > order / 2n)
    throw new Error("Signature isn't in the accepted range. Nothing was sent.");
}

/**
 * Server relay guard: parse a signed raw tx and return its fields only
 * when it is exactly the PR3 plain-send shape (chainId 1, 21000 gas,
 * empty data/access list, value and fees inside signer ceilings).
 * Anything else returns null so /api/eth-rpc refuses to relay it.
 */
export function parsePlainEthRawTx(rawHex: string): { to: string; value: bigint } | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const raw = hexBytes(rawHex);
    const { item, next } = rlpDecode(raw, 1);
    if (next !== raw.length || !Array.isArray(item) || item.length !== 12) return null;
    const [chainId, , priority, maxFee, gas, to, value, data, accessList] = item as RlpItem[];
    if (itemBigint(chainId!) !== 1n) return null;
    if (itemBigint(gas!) !== ETH_GAS_LIMIT) return null;
    if (itemBigint(maxFee!) > ETH_MAX_FEE_PER_GAS_CEILING || itemBigint(priority!) > ETH_MAX_PRIORITY_FEE_CEILING) return null;
    if (Array.isArray(to) || (to as Uint8Array).length !== 20) return null;
    const v = itemBigint(value!);
    if (v <= 0n || v > ETH_SEND_CAP_WEI) return null;
    if (Array.isArray(data) || (data as Uint8Array).length !== 0) return null;
    if (!Array.isArray(accessList) || accessList.length !== 0) return null;
    const dest = bytesHex(to as Uint8Array);
    if (!validateEthDestination(dest).ok) return null;
    return { to: dest, value: v };
  } catch { return null; }
}

/**
 * Pure lock-clear proof for a refused broadcast. Clears ONLY when the
 * nonce has strictly advanced past the reviewed nonce on both reads
 * (a different tx consumed it, so ours can never land) AND each
 * endpoint explicitly returned no receipt. Equal nonce proves
 * nothing: a mempool-pending tx looks exactly like that.
 */
export function ethNotLandedProof(input: {
  reviewedNonce: bigint;
  latestNonceA: bigint | null;
  latestNonceB: bigint | null;
  receiptA: "absent" | "present" | "unreadable";
  receiptB: "absent" | "present" | "unreadable";
}): boolean {
  if (input.receiptA !== "absent" || input.receiptB !== "absent") return false;
  if (input.latestNonceA === null || input.latestNonceB === null) return false;
  return input.latestNonceA === input.latestNonceB && input.latestNonceA > input.reviewedNonce;
}
