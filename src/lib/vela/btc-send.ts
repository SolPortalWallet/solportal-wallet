// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR6 Bitcoin native BTC plain send — pure rules, no key material.
 * Signer (mainnet-multichain.ts, keystore chunk) builds the exact
 * SegWit v0 transaction from structured intent and re-checks every
 * field here before signing: own P2WPKH inputs only
 * (m/84'/0'/0'/0/0), change only to own m/84'/0'/0'/1/0, outputs
 * exactly destination + optional change, no OP_RETURN, sighash
 * ALL, version 2, locktime 0, sequence 0xfffffffd (RBF-signalling
 * is refused: sequence is fixed so a signed tx cannot be fee-bumped
 * into a different shape by a mutated caller — 0xfffffffd is the
 * standard opt-in RBF value; the signer pins it exactly).
 * Dual beta cap: 0.002 BTC unit ceiling AND 1 SOL-equivalent value
 * on amount + miner fee, fresh two-source price, lower wins.
 * Fee ceilings signer-side: sat/vB rate and absolute sats; an RPC
 * above either refuses, never auto-raises.
 *
 * Dependency-free by design (keystore chunk rule): address codecs
 * (bech32/bech32m polymod, base58check with a local SHA-256) are
 * implemented here and pinned by BIP173/BIP350/base58 vectors in
 * btc-send.test.ts, so no crypto package is pulled into startup.
 */
import type { PriceQuote, SendResult } from "@/lib/vela/send-contract";

const sendRefuse = (code: "over-cap" | "bad-address" | "unsupported" | "unpriced" | "stale-price" | "price-divergence", reason: string) =>
  ({ ok: false, code, reason }) as const;

export const BTC_DECIMALS = 8;
export const BTC_SEND_CAP_SATS = 200_000n; // 0.002 BTC, mirrors registry
export const BTC_VALUE_CAP_SOL = 1;
export const BTC_DUST_SATS = 546n;
/** Inputs at or below this are never selected: inscription/rune-bearing
 *  UTXOs live at dust values and esplora reads cannot flag them, so
 *  small UTXOs are treated as unknown-script and left untouched. */
export const BTC_MIN_INPUT_SATS = 1_000n;
export const BTC_MAX_FEE_RATE_SAT_VB = 150;
export const BTC_MAX_FEE_SATS = 20_000n;
export const BTC_MAX_INPUTS = 20;
const PRICE_MAX_AGE_MS = 120_000;
const PRICE_MAX_DIVERGENCE = 0.05;

export type BtcSendIntent = {
  /** Full recipient, exactly as reviewed. */
  destination: string;
  amountSats: bigint;
  expiresAtMs: number;
};

export type BtcUtxo = {
  txid: string; // 64 hex, display order
  vout: number;
  valueSats: bigint;
  confirmed: boolean;
  /** Own BIP84 address holding it: external /0/0 or change /1/0. */
  owner?: "external" | "change";
};

/** Format sats as a plain BTC decimal, trailing zeros trimmed. */
export function formatBtc(sats: bigint): string {
  if (sats < 0n) return "0";
  const base = 100_000_000n;
  const whole = sats / base;
  const frac = (sats % base).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Parse a plain BTC decimal to sats; null on junk or >8 places. Never floats. */
export function parseBtc(value: string): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > 8) return null;
  return BigInt(whole!) * 100_000_000n + BigInt(frac.padEnd(8, "0") || "0");
}

/* ---------------- SHA-256 (base58check only, vector-pinned) ---------------- */

const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const len = data.length;
  const padded = new Uint8Array((((len + 9 + 63) >> 6) << 6));
  padded.set(data);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, len * 8, false);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  h.forEach((x, i) => odv.setUint32(i * 4, x, false));
  return out;
}

/* ---------------- address codecs ---------------- */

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

export type BtcScriptKind = "p2pkh" | "p2sh" | "p2wpkh" | "p2wsh" | "p2tr";
export type BtcDestination = { address: string; kind: BtcScriptKind; script: Uint8Array };

function segwitDestination(v: string): BtcDestination | null {
  const lower = v.toLowerCase();
  if (v !== lower && v !== v.toUpperCase()) return null; // mixed case invalid bech32
  const pos = lower.lastIndexOf("1");
  if (pos < 1 || pos + 7 > lower.length || lower.length > 90) return null;
  const hrp = lower.slice(0, pos);
  if (hrp !== "bc") return null; // tb/bcrt testnet refused by caller message split
  const data: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const idx = BECH32_CHARSET.indexOf(ch);
    if (idx < 0) return null;
    data.push(idx);
  }
  const polymod = bech32Polymod([...hrpExpand(hrp), ...data]);
  const version = data[0]!;
  // BIP350: v0 = bech32 (const 1), v1+ = bech32m (const 0x2bc830a3).
  if (version === 0 && polymod !== 1) return null;
  if (version === 1 && polymod !== 0x2bc830a3) return null;
  if (version > 1) return null; // future witness versions refused in v1
  const program = convertBits(data.slice(1, -6), 5, 8, false);
  if (!program || program.length < 2 || program.length > 40) return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  if (version === 1 && program.length !== 32) return null;
  const kind: BtcScriptKind = version === 1 ? "p2tr" : program.length === 20 ? "p2wpkh" : "p2wsh";
  const script = new Uint8Array(2 + program.length);
  script[0] = version === 0 ? 0x00 : 0x50 + version;
  script[1] = program.length;
  script.set(program, 2);
  return { address: lower, kind, script };
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Destination(v: string): BtcDestination | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{26,35}$/.test(v)) return null;
  let n = 0n;
  for (const ch of v) n = n * 58n + BigInt(BASE58.indexOf(ch));
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const body: number[] = [];
  for (const ch of v) { if (ch === "1") body.push(0); else break; }
  for (let i = 0; i < hex.length; i += 2) body.push(parseInt(hex.slice(i, i + 2), 16));
  if (body.length !== 25) return null;
  const payload = new Uint8Array(body.slice(0, 21));
  const check = sha256Bytes(sha256Bytes(payload)).subarray(0, 4);
  if (!check.every((b, i) => b === body[21 + i])) return null;
  const version = payload[0]!;
  if (version !== 0x00 && version !== 0x05) return null; // testnet 0x6f/0xc4 refused
  const hash = payload.subarray(1);
  const script = version === 0x00
    ? new Uint8Array([0x76, 0xa9, 0x14, ...hash, 0x88, 0xac])
    : new Uint8Array([0xa9, 0x14, ...hash, 0x87]);
  return { address: v, kind: version === 0x00 ? "p2pkh" : "p2sh", script };
}

/**
 * Mainnet destination only: P2PKH/P2SH/P2WPKH/P2WSH/P2TR with full
 * checksum verification. Testnet, self, change-address and junk
 * refuse. Own taproot/legacy receive addresses are not spendable
 * here (inputs are P2WPKH only) — that is a balance-read limit,
 * stated in UI copy, not a destination rule.
 */
export function validateBtcDestination(
  to: string,
  own?: { from?: string; change?: string },
): SendResult<BtcDestination> {
  const v = typeof to === "string" ? to.trim() : "";
  if (/^(tb1|bcrt1)/i.test(v) || /^[mn2]/.test(v) && base58Destination(v) === null && v.length >= 26)
    return sendRefuse("bad-address", "That's a Bitcoin testnet address. Nothing was sent.");
  const dest = /^bc1/i.test(v) ? segwitDestination(v) : base58Destination(v);
  if (!dest)
    return sendRefuse("bad-address", "That isn't a valid Bitcoin mainnet address — a character may be mistyped. Copy it again. Nothing was sent.");
  const norm = (a?: string) => a?.trim().toLowerCase();
  if (own?.from && dest.address.toLowerCase() === norm(own.from))
    return sendRefuse("bad-address", "That's this wallet's own Bitcoin address. Nothing was sent.");
  if (own?.change && dest.address.toLowerCase() === norm(own.change))
    return sendRefuse("bad-address", "That's this wallet's own Bitcoin change address. Nothing was sent.");
  return { ok: true, value: dest };
}

/** P2WPKH scriptPubKey for a bc1q address (own/change identity check). */
export function p2wpkhScript(address: string): Uint8Array | null {
  const d = segwitDestination(address.trim());
  return d && d.kind === "p2wpkh" ? d.script : null;
}

/* ---------------- cap + fee ---------------- */

function freshBtcPrice(a: PriceQuote | null, b: PriceQuote | null, nowMs: number): SendResult<number> {
  if (!a || !b) return sendRefuse("unpriced", "No fresh price for BTC, so the beta cap can't be checked. Sending is paused.");
  if (!Number.isFinite(nowMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
  for (const q of [a, b]) {
    if (!Number.isFinite(q.atMs)) return sendRefuse("stale-price", "Price time can't be checked, so sending is paused.");
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0) return sendRefuse("unpriced", "Price for BTC isn't usable, so the beta cap can't be checked.");
    if (nowMs - q.atMs > PRICE_MAX_AGE_MS || q.atMs > nowMs + 30_000)
      return sendRefuse("stale-price", "Price is stale. Refresh and review again before sending.");
  }
  const hi = Math.max(a.solPerUnit, b.solPerUnit);
  const lo = Math.min(a.solPerUnit, b.solPerUnit);
  if ((hi - lo) / lo > PRICE_MAX_DIVERGENCE) return sendRefuse("price-divergence", "Price sources disagree, so the beta cap can't be checked safely.");
  return { ok: true, value: hi };
}

/** Exact vsize for n P2WPKH inputs, destination script length, optional P2WPKH change. */
export function btcTxVsize(inputCount: number, destScriptLen: number, withChange: boolean): number {
  // weight: non-witness bytes x4 + witness bytes.
  // base: version4 + marker/flag excluded + vin count1 + inputs(32+4+1+4)
  //       + vout count1 + outputs(8+1+script) + locktime4
  // witness: marker+flag2 + per input (items1 + siglen1+72 + publen1+33)
  const outputs = (8 + 1 + destScriptLen) + (withChange ? 8 + 1 + 22 : 0);
  const base = 4 + 1 + inputCount * 41 + 1 + outputs + 4;
  const witness = 2 + inputCount * (1 + 1 + 72 + 1 + 33);
  return Math.ceil((base * 4 + witness) / 4);
}

export type BtcSelection = {
  inputs: BtcUtxo[];
  totalInSats: bigint;
  feeSats: bigint;
  changeSats: bigint; // 0 = no change output (remainder folded into fee, bounded)
  vsize: number;
  feeRateSatVb: number;
};

/**
 * Deterministic selection: confirmed, >1000 sats only, largest
 * first, txid/vout tie-break. Fee is exact for the chosen shape;
 * a sub-dust remainder folds into the fee only when the effective
 * rate stays under the signer ceiling (review shows the exact fee).
 */
export function selectBtcUtxos(
  utxos: readonly BtcUtxo[],
  amountSats: bigint,
  destScriptLen: number,
  feeRateSatVb: number,
): SendResult<BtcSelection> {
  if (!Number.isFinite(feeRateSatVb) || feeRateSatVb <= 0)
    return sendRefuse("unsupported", "Bitcoin fee rate couldn't be read, so sending is paused. Nothing was sent.");
  if (feeRateSatVb > BTC_MAX_FEE_RATE_SAT_VB)
    return sendRefuse("over-cap", "Bitcoin network fees are above the beta ceiling right now. Nothing was sent.");
  const seen = new Set<string>();
  const pool = utxos.filter((u) => {
    const key = `${u.txid}:${u.vout}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return u.confirmed && u.valueSats > BTC_MIN_INPUT_SATS &&
      /^[0-9a-f]{64}$/.test(u.txid) && Number.isSafeInteger(u.vout) && u.vout >= 0;
  }).sort((a, b) =>
    a.valueSats !== b.valueSats ? (a.valueSats > b.valueSats ? -1 : 1)
      : a.txid !== b.txid ? (a.txid < b.txid ? -1 : 1) : a.vout - b.vout);
  const picked: BtcUtxo[] = [];
  let total = 0n;
  for (const u of pool) {
    if (picked.length >= BTC_MAX_INPUTS) break;
    picked.push(u);
    total += u.valueSats;
    const vsizeChange = btcTxVsize(picked.length, destScriptLen, true);
    const feeChange = BigInt(Math.ceil(vsizeChange * feeRateSatVb));
    if (total >= amountSats + feeChange + BTC_DUST_SATS) {
      if (feeChange > BTC_MAX_FEE_SATS) return sendRefuse("over-cap", "Miner fee is above the beta ceiling. Nothing was sent.");
      return { ok: true, value: { inputs: picked, totalInSats: total, feeSats: feeChange, changeSats: total - amountSats - feeChange, vsize: vsizeChange, feeRateSatVb } };
    }
    const vsizeNoChange = btcTxVsize(picked.length, destScriptLen, false);
    const feeNoChange = BigInt(Math.ceil(vsizeNoChange * feeRateSatVb));
    if (total >= amountSats + feeNoChange) {
      const fee = total - amountSats; // exact; remainder < dust+change-output fee
      if (fee > BTC_MAX_FEE_SATS || Number(fee) / vsizeNoChange > BTC_MAX_FEE_RATE_SAT_VB)
        return sendRefuse("over-cap", "Miner fee is above the beta ceiling. Nothing was sent.");
      return { ok: true, value: { inputs: picked, totalInSats: total, feeSats: fee, changeSats: 0n, vsize: vsizeNoChange, feeRateSatVb } };
    }
  }
  return sendRefuse("over-cap",
    `Not enough confirmed BTC in this wallet's bc1q address for ${formatBtc(amountSats)} BTC plus the miner fee. Small or unconfirmed coins and other address types aren't spent here. Nothing was sent.`);
}

/** Dual cap + fee ceilings on exact sats. Value covers amount + fee. */
export function checkBtcSendCap(input: {
  amountSats: bigint;
  feeSats: bigint;
  feeRateSatVb: number;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueSol: number; solPerBtc: number }> {
  if (input.amountSats <= 0n) return sendRefuse("over-cap", "Enter an amount above zero.");
  if (input.amountSats < BTC_DUST_SATS)
    return sendRefuse("over-cap", "That amount is below Bitcoin dust (546 sats) and can't be sent. Nothing was sent.");
  if (input.amountSats > BTC_SEND_CAP_SATS)
    return sendRefuse("over-cap", "Beta cap: up to 0.002 BTC per send. Nothing was sent.");
  if (input.feeSats <= 0n || input.feeSats > BTC_MAX_FEE_SATS)
    return sendRefuse("over-cap", "Miner fee is above the beta ceiling. Nothing was sent.");
  if (!Number.isFinite(input.feeRateSatVb) || input.feeRateSatVb <= 0 || input.feeRateSatVb > BTC_MAX_FEE_RATE_SAT_VB)
    return sendRefuse("over-cap", "Bitcoin network fees are above the beta ceiling right now. Nothing was sent.");
  const price = freshBtcPrice(input.prices[0], input.prices[1], input.nowMs);
  if (!price.ok) return price;
  const totalSats = input.amountSats + input.feeSats;
  const valueSol = (Number(totalSats) / 1e8) * price.value;
  if (!Number.isFinite(valueSol) || valueSol > BTC_VALUE_CAP_SOL)
    return sendRefuse("over-cap", "Beta cap: up to 1 SOL of value per send, including the miner fee. Nothing was sent.");
  const capSharePct = Math.min(100, Math.max(valueSol * 100,
    Number((input.amountSats * 10_000n) / BTC_SEND_CAP_SATS) / 100));
  return { ok: true, value: { capSharePct, valueSol, solPerBtc: price.value } };
}

/* ---------------- transaction build / decode-check ---------------- */

export type BtcTxOutput = { valueSats: bigint; script: Uint8Array };
export type BtcTxPlan = {
  inputs: BtcUtxo[];
  outputs: BtcTxOutput[]; // [destination, change?]
};

const u32le = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);
const u64le = (n: bigint) => {
  const out = new Uint8Array(8);
  let v = n;
  for (let i = 0; i < 8; i++) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
};
export const BTC_SEQUENCE = 0xfffffffd;
export const hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
export const bytesToHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** BIP143 sighash preimage pieces shared by signer + tests. */
export function btcSighashPreimage(plan: BtcTxPlan, inputIndex: number, scriptCode: Uint8Array): Uint8Array {
  const hashPrevouts = sha256Bytes(sha256Bytes(concatBytes(
    plan.inputs.map((u) => concatBytes([hexToBytes(u.txid).reverse(), u32le(u.vout)])))));
  const hashSequence = sha256Bytes(sha256Bytes(concatBytes(plan.inputs.map(() => u32le(BTC_SEQUENCE)))));
  const hashOutputs = sha256Bytes(sha256Bytes(concatBytes(
    plan.outputs.map((o) => concatBytes([u64le(o.valueSats), new Uint8Array([o.script.length]), o.script])))));
  const input = plan.inputs[inputIndex]!;
  return concatBytes([
    u32le(2), hashPrevouts, hashSequence,
    hexToBytes(input.txid).reverse(), u32le(input.vout),
    new Uint8Array([scriptCode.length]), scriptCode,
    u64le(input.valueSats), u32le(BTC_SEQUENCE),
    hashOutputs, u32le(0), u32le(1), // locktime 0, SIGHASH_ALL
  ]);
}

/** scriptCode for P2WPKH: P2PKH script over the same hash160. */
export function p2wpkhScriptCode(scriptPubKey: Uint8Array): Uint8Array {
  const hash = scriptPubKey.subarray(2, 22);
  return new Uint8Array([0x76, 0xa9, 0x14, ...hash, 0x88, 0xac]);
}

/** Serialize signed SegWit tx. Witness per input: [sig||0x01, pubkey]. */
export function serializeBtcTx(plan: BtcTxPlan, witnesses: ReadonlyArray<readonly [Uint8Array, Uint8Array]>): Uint8Array {
  if (witnesses.length !== plan.inputs.length) throw new Error("Witness count mismatch. Nothing was sent.");
  const parts: Uint8Array[] = [u32le(2), new Uint8Array([0x00, 0x01, plan.inputs.length])];
  for (const u of plan.inputs)
    parts.push(hexToBytes(u.txid).reverse(), u32le(u.vout), new Uint8Array([0]), u32le(BTC_SEQUENCE));
  parts.push(new Uint8Array([plan.outputs.length]));
  for (const o of plan.outputs)
    parts.push(u64le(o.valueSats), new Uint8Array([o.script.length]), o.script);
  for (const [sig, pub] of witnesses)
    parts.push(new Uint8Array([2, sig.length]), sig, new Uint8Array([pub.length]), pub);
  parts.push(u32le(0));
  return concatBytes(parts);
}

export type ParsedBtcTx = {
  inputs: Array<{ txid: string; vout: number; sequence: number }>;
  outputs: BtcTxOutput[];
  witnesses: Array<readonly [Uint8Array, Uint8Array]>;
};

/** Strict decode: version 2, SegWit marker, fixed sequence, locktime 0, no trailing bytes. */
export function parseBtcRawTx(raw: Uint8Array): ParsedBtcTx | null {
  let o = 0;
  const take = (n: number): Uint8Array | null => (o + n <= raw.length ? raw.subarray(o, (o += n)) : null);
  const u32 = (): number | null => { const b = take(4); return b ? (b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0 : null; };
  if (u32() !== 2) return null;
  const marker = take(2);
  if (!marker || marker[0] !== 0x00 || marker[1] !== 0x01) return null;
  const nIn = take(1)?.[0];
  if (!nIn || nIn > BTC_MAX_INPUTS) return null;
  const inputs: ParsedBtcTx["inputs"] = [];
  for (let i = 0; i < nIn; i++) {
    const txid = take(32); if (!txid) return null;
    const vout = u32(); if (vout === null) return null;
    const scriptLen = take(1)?.[0];
    if (scriptLen !== 0) return null; // SegWit inputs carry empty scriptSig
    const sequence = u32(); if (sequence !== BTC_SEQUENCE) return null;
    inputs.push({ txid: bytesToHex(new Uint8Array(txid).reverse()), vout, sequence });
  }
  const nOut = take(1)?.[0];
  if (!nOut || nOut > 2) return null;
  const outputs: BtcTxOutput[] = [];
  for (let i = 0; i < nOut; i++) {
    const val = take(8); if (!val) return null;
    let valueSats = 0n;
    for (let j = 7; j >= 0; j--) valueSats = (valueSats << 8n) | BigInt(val[j]!);
    const scriptLen = take(1)?.[0];
    if (!scriptLen || scriptLen > 34) return null;
    const script = take(scriptLen); if (!script) return null;
    if (script[0] === 0x6a) return null; // OP_RETURN impossible
    outputs.push({ valueSats, script: new Uint8Array(script) });
  }
  const witnesses: ParsedBtcTx["witnesses"] = [];
  for (let i = 0; i < nIn; i++) {
    if (take(1)?.[0] !== 2) return null;
    const sigLen = take(1)?.[0];
    if (!sigLen || sigLen < 9 || sigLen > 73) return null;
    const sig = take(sigLen); if (!sig || sig[sigLen - 1] !== 0x01) return null; // SIGHASH_ALL only
    const pubLen = take(1)?.[0];
    if (pubLen !== 33) return null;
    const pub = take(33); if (!pub || (pub[0] !== 0x02 && pub[0] !== 0x03)) return null;
    witnesses.push([new Uint8Array(sig), new Uint8Array(pub)] as const);
  }
  if (u32() !== 0 || o !== raw.length) return null;
  return { inputs, outputs, witnesses };
}

/**
 * Decode-check exact signed bytes against the reviewed plan:
 * same inputs, destination output exact, change output exact
 * (or absent), amount within cap. Throws on any drift.
 */
export function checkBtcRawTx(raw: Uint8Array, plan: BtcTxPlan): void {
  const parsed = parseBtcRawTx(raw);
  if (!parsed) throw new Error("Signed Bitcoin transaction shape changed. Nothing was sent.");
  if (parsed.inputs.length !== plan.inputs.length || parsed.outputs.length !== plan.outputs.length)
    throw new Error("Signed Bitcoin transaction shape changed. Nothing was sent.");
  parsed.inputs.forEach((input, i) => {
    const want = plan.inputs[i]!;
    if (input.txid !== want.txid || input.vout !== want.vout)
      throw new Error("Signed Bitcoin inputs changed since review. Nothing was sent.");
  });
  parsed.outputs.forEach((output, i) => {
    const want = plan.outputs[i]!;
    if (output.valueSats !== want.valueSats || bytesToHex(output.script) !== bytesToHex(want.script))
      throw new Error("Signed Bitcoin outputs changed since review. Nothing was sent.");
  });
  if (plan.outputs[0]!.valueSats > BTC_SEND_CAP_SATS)
    throw new Error("Beta cap: up to 0.002 BTC per send. Nothing was sent.");
}

/** Relay guard: only the exact shape SolPortal signs, amount capped. */
export function parsePlainBtcRawTx(rawHex: unknown): ParsedBtcTx | null {
  if (typeof rawHex !== "string" || !/^[0-9a-f]+$/.test(rawHex) || rawHex.length > 2 * 4_096) return null;
  const parsed = parseBtcRawTx(hexToBytes(rawHex));
  if (!parsed) return null;
  if (parsed.outputs[0]!.valueSats <= 0n || parsed.outputs[0]!.valueSats > BTC_SEND_CAP_SATS) return null;
  if (parsed.outputs.some((o) => o.valueSats < BTC_DUST_SATS)) return null;
  return parsed;
}
