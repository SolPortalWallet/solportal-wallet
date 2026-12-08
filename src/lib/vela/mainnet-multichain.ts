// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Multichain receive addresses (phase 1): the Ethereum / BNB Smart Chain, Bitcoin and TON addresses
 * that belong to the SAME BIP39 recovery phrase as the Solana wallet. Key-handling code: it lives in
 * the separately loaded keystore chunk (scripts/key-bundle.mjs) and runs only on this device.
 *
 * Only PUBLIC addresses leave this module. Every private key is derived, used once to get its public
 * key, and wiped; nothing here is stored or sent anywhere. Sending on these chains is out of scope.
 *
 * Paths (all from the standard BIP39 seed, empty passphrase, same as the Solana wallet):
 * - EVM  m/44'/60'/0'/0/0  BIP32 secp256k1, keccak-256 address, EIP-55 checksum. One address serves
 *        Ethereum, BNB Smart Chain and Base (same as MetaMask / Trust Wallet / Phantom).
 * - BTC  m/84'/0'/0'/0/0   BIP84 native segwit P2WPKH (bc1q…), same as Trust Wallet / Phantom / Electrum BIP84.
 * - TON  m/44'/607'/0'     SLIP-0010 ed25519 (Trust Wallet / MyTonWallet / TON "multichain mnemonic",
 *        TEP-0003 §3.1), wallet v4R2, workchain 0, subwallet 698983191, user-friendly non-bounceable (UQ…).
 *
 * Test vectors (BIP39 "abandon ×11 about"): see mainnet-multichain.test.ts.
 */
import { HDKey as Bip32 } from "@scure/bip32";
import { bech32 } from "@scure/base";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { HDKey as Slip10 } from "micro-ed25519-hdkey";
import { normalizePhrase } from "../../../extension/src/shared/phrase.ts";

export const EVM_PATH = "m/44'/60'/0'/0/0";
export const BTC_PATH = "m/84'/0'/0'/0/0";
export const TON_PATH = "m/44'/607'/0'";

/** Public receive addresses for one recovery phrase. */
export type MultichainAddresses = {
  /** EIP-55 checksummed 0x address: Ethereum, BNB Smart Chain and Base. */
  evm: string;
  /** Native segwit bc1q… address. */
  btc: string;
  /** TON wallet v4R2, user-friendly non-bounceable (UQ…), mainnet. */
  ton: string;
};

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/* ---------------- EVM ---------------- */

/** EIP-55 mixed-case checksum of a 40-hex-character address body. */
export function toChecksumAddress(addressHex: string): string {
  const lower = addressHex.toLowerCase().replace(/^0x/, "");
  const h = hex(keccak_256(new TextEncoder().encode(lower)));
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(h[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out;
}

/** 0x address of a secp256k1 public key (33-byte compressed or 65-byte uncompressed). */
export function evmAddressFromPublicKey(pub: Uint8Array): string {
  const full = pub.length === 65 ? pub : secp256k1.Point.fromBytes(pub).toBytes(false);
  return toChecksumAddress(hex(keccak_256(full.subarray(1)).subarray(12)));
}

/* ---------------- BTC ---------------- */

/** bc1q… P2WPKH address of a 33-byte compressed secp256k1 public key. */
export function btcP2wpkhAddress(pub: Uint8Array): string {
  if (pub.length !== 33) throw new Error("P2WPKH needs a compressed public key.");
  const h160 = ripemd160(sha256(pub));
  return bech32.encode("bc", [0, ...bech32.toWords(h160)]);
}

/* ---------------- TON (wallet v4R2) ---------------- */

/** Hash and depth of the standard wallet v4R2 code cell (the same constants @ton/ton's WalletContractV4 uses). */
const V4R2_CODE_HASH = "feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0";
const V4R2_CODE_DEPTH = 7;
/** Default v4R2 wallet_id on mainnet (0x29a9a317), workchain 0. */
export const TON_V4_SUBWALLET = 698983191;

function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/**
 * Raw account id (32-byte StateInit hash) of a v4R2 wallet for an ed25519 public key.
 *
 * Cell hashes per the TON cell representation (descriptor d1 d2, data with completion tag, child
 * depths, child hashes; all ordinary level-0 cells):
 *  - data cell: seqno:uint32=0, wallet_id:uint32, public_key:bits256, plugins:(HashmapE)=0 → 321 bits, no refs.
 *  - StateInit: split_depth:0, special:0, code:1, data:1, library:0 → 5 bits "00110", refs [code, data].
 */
export function tonV4R2AccountId(publicKey: Uint8Array, subwallet = TON_V4_SUBWALLET): Uint8Array {
  if (publicKey.length !== 32) throw new Error("TON needs a 32-byte ed25519 public key.");
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(4, subwallet >>> 0, false); // seqno 0, then wallet_id
  // 321 bits = 40 full bytes + 1 bit (0, empty plugins dict) + completion tag → last byte 0b0100_0000.
  const dataBits = concat(head, publicKey, Uint8Array.of(0x40));
  const dataHash = sha256(concat(Uint8Array.of(0x00, 81), dataBits)); // d1: 0 refs; d2: floor(321/8)+ceil(321/8)
  const stateInit = concat(
    Uint8Array.of(0x02, 0x01, 0x34), // d1: 2 refs; d2: 1 (5 bits); "00110" + tag → 0011_0100
    Uint8Array.of((V4R2_CODE_DEPTH >> 8) & 0xff, V4R2_CODE_DEPTH & 0xff, 0x00, 0x00), // child depths: code, data (0)
    fromHex(V4R2_CODE_HASH),
    dataHash,
  );
  return sha256(stateInit);
}

/** User-friendly base64url TON address for workchain 0 (non-bounceable "UQ…" by default). */
export function tonFriendlyAddress(accountId: Uint8Array, opts: { bounceable?: boolean } = {}): string {
  const body = concat(Uint8Array.of(opts.bounceable ? 0x11 : 0x51, 0x00), accountId);
  const crc = crc16(body);
  const bytes = concat(body, Uint8Array.of((crc >> 8) & 0xff, crc & 0xff));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
}

/* ---------------- from a recovery phrase ---------------- */

/**
 * Every receive address for a BIP39 phrase. Throws on an invalid phrase. Private keys and the seed
 * are wiped before returning (best effort: JS can't guarantee no copy is left in memory).
 */
export function deriveMultichainAddresses(phrase: string): MultichainAddresses {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  const root = Bip32.fromMasterSeed(seed);
  try {
    const evmNode = root.derive(EVM_PATH);
    const btcNode = root.derive(BTC_PATH);
    const evm = evmAddressFromPublicKey(evmNode.publicKey!);
    const btc = btcP2wpkhAddress(btcNode.publicKey!);
    evmNode.wipePrivateData();
    btcNode.wipePrivateData();

    const tonNode = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    const tonPriv = tonNode.privateKey;
    const tonPub = ed25519.getPublicKey(tonPriv);
    tonPriv.fill(0);
    const ton = tonFriendlyAddress(tonV4R2AccountId(tonPub));
    return { evm, btc, ton };
  } finally {
    root.wipePrivateData();
    seed.fill(0);
  }
}
