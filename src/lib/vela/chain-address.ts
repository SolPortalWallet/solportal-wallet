// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Format checks for receive addresses on chains other than Solana and TON (TON lives in xchain.ts).
 * Dependency-free so the swap screen and the token picker can load it at startup. The server adds the
 * checks that need a hash function (EIP-55 mixed-case checksum, base58check) in chain-address.server.ts.
 *
 * A format check can't tell a personal wallet from an exchange deposit address; screens warn about that.
 */

export type AddressCheck = { ok: true; address: string } | { ok: false; error: string };

/* ---------------- EVM (Ethereum, BNB Smart Chain, Base) ---------------- */

export type EvmAddressCheck = { ok: true; address: string; /** Mixed case: carries an EIP-55 checksum the server verifies. */ mixedCase: boolean } | { ok: false; error: string };

/** 0x + 40 hex. All-lowercase / all-uppercase are accepted as is; mixed case must pass EIP-55 (checked on the server). */
export function validateEvmAddress(value: unknown, network = "Ethereum"): EvmAddressCheck {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return { ok: false, error: `Enter your ${network} wallet address.` };
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return { ok: false, error: `That isn't a valid ${network} address (0x followed by 40 characters).` };
  const body = v.slice(2);
  if (/^0+$/.test(body)) return { ok: false, error: "That's the zero address. Funds sent there are burned." };
  const lower = body === body.toLowerCase();
  const upper = body === body.toUpperCase();
  return { ok: true, address: `0x${body}`, mixedCase: !lower && !upper };
}

/* ---------------- Bitcoin ---------------- */

const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

function polymod(values: number[]): number {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]!;
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

/** Bech32 / bech32m decode (BIP173 / BIP350). Null on any error. */
export function bech32Decode(s: string): { hrp: string; data: number[]; spec: "bech32" | "bech32m" } | null {
  if (s.length < 8 || s.length > 90) return null;
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
  const lower = s.toLowerCase();
  const pos = lower.lastIndexOf("1");
  if (pos < 1 || pos + 7 > lower.length) return null;
  const hrp = lower.slice(0, pos);
  const data: number[] = [];
  for (const c of lower.slice(pos + 1)) {
    const d = BECH32_CHARS.indexOf(c);
    if (d < 0) return null;
    data.push(d);
  }
  const pm = polymod([...hrpExpand(hrp), ...data]);
  const spec = pm === BECH32_CONST ? "bech32" : pm === BECH32M_CONST ? "bech32m" : null;
  if (!spec) return null;
  return { hrp, data: data.slice(0, -6), spec };
}

function convertBits(data: number[], from: number, to: number): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  const maxAcc = (1 << (from + to - 1)) - 1;
  for (const v of data) {
    acc = ((acc << from) | v) & maxAcc;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) return null;
  return out;
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Base58 decode, null on a bad character. */
export function base58Decode(s: string): Uint8Array | null {
  const bytes: number[] = [0];
  for (const c of s) {
    const d = BASE58.indexOf(c);
    if (d < 0) return null;
    let carry = d;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export type BtcAddressCheck =
  | { ok: true; address: string; type: "p2wpkh" | "p2wsh" | "p2tr" | "p2pkh" | "p2sh"; /** base58: checksum still to verify (server). */ base58: boolean }
  | { ok: false; error: string };

/**
 * Bitcoin mainnet address: native segwit (bc1q…, bech32, 20- or 32-byte program), taproot (bc1p…,
 * bech32m, 32 bytes), or legacy 1… / 3… (base58; its checksum is verified on the server). Testnet refused.
 */
export function validateBtcAddress(value: unknown): BtcAddressCheck {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) return { ok: false, error: "Enter your Bitcoin wallet address." };
  const low = v.toLowerCase();
  if (/^(tb1|bcrt1)/.test(low) || /^[mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(v)) return { ok: false, error: "That's a Bitcoin testnet address. Use your mainnet address." };
  if (low.startsWith("bc1")) {
    const d = bech32Decode(v);
    if (!d || d.hrp !== "bc" || d.data.length < 1) return { ok: false, error: "That Bitcoin address has a typo (checksum failed). Copy it again from your wallet." };
    const version = d.data[0]!;
    const prog = convertBits(d.data.slice(1), 5, 8);
    if (!prog) return { ok: false, error: "That isn't a valid Bitcoin address." };
    if (version === 0 && d.spec === "bech32" && (prog.length === 20 || prog.length === 32)) return { ok: true, address: low, type: prog.length === 20 ? "p2wpkh" : "p2wsh", base58: false };
    if (version === 1 && d.spec === "bech32m" && prog.length === 32) return { ok: true, address: low, type: "p2tr", base58: false };
    return { ok: false, error: "That Bitcoin address type isn't supported. Use a bc1q… or bc1p… address." };
  }
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(v)) {
    const bytes = base58Decode(v);
    if (!bytes || bytes.length !== 25) return { ok: false, error: "That isn't a valid Bitcoin address." };
    if (bytes[0] !== 0x00 && bytes[0] !== 0x05) return { ok: false, error: "That isn't a valid Bitcoin address." };
    return { ok: true, address: v, type: bytes[0] === 0x00 ? "p2pkh" : "p2sh", base58: true };
  }
  return { ok: false, error: "That isn't a valid Bitcoin address." };
}
