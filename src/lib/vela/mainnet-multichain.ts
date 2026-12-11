// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Multichain receive addresses (phase 1): the Ethereum / BNB Smart Chain, Bitcoin and TON addresses
 * that belong to the SAME BIP39 recovery phrase as the Solana wallet. Key-handling code: it lives in
 * the separately loaded keystore chunk (scripts/key-bundle.mjs) and runs only on this device.
 *
 * Only PUBLIC addresses (and, for TON, one signed public message) leave this module. Every private
 * key is derived, used once, and wiped; nothing secret is stored or sent anywhere.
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
import { Buffer } from "buffer";
import { normalizePhrase } from "../../../extension/src/shared/phrase.ts";
import { assertTonSendCap, assertUsdtSendCap, checkTonComment, USDT_GAS_NANO } from "./mainnet-core.ts";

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

/* ---------------- TON sending (v4R2, PR B) ---------------- */

/**
 * Full standard wallet v4R2 code cell (base64 BoC), the constant @ton/ton's WalletContractV4
 * embeds (MIT, ton-org/ton). Needed only to deploy on the first send; its hash is the
 * V4R2_CODE_HASH above, and a test pins that. Cells/messages come from @ton/core (MIT,
 * ton-org/ton-core), loaded lazily here so it stays in the keystore chunk and Buffer exists
 * before it evaluates. Signing is the noble ed25519 already used for derivation — no new
 * crypto, and @ton/ton itself (HTTP client, axios/zod) is deliberately not a dependency.
 * A test pins the signed BoC byte-for-byte to @ton/ton 16.3.0 output for fixed vectors.
 */
const V4R2_CODE_BOC =
  "te6ccgECFAEAAtQAART/APSkE/S88sgLAQIBIAIDAgFIBAUE+PKDCNcYINMf0x/THwL4I7vyZO1E0NMf0x/T//QE0VFDuvKhUVG68qIF+QFUEGT5EPKj+AAkpMjLH1JAyx9SMMv/UhD0AMntVPgPAdMHIcAAn2xRkyDXSpbTB9QC+wDoMOAhwAHjACHAAuMAAcADkTDjDQOkyMsfEssfy/8QERITAubQAdDTAyFxsJJfBOAi10nBIJJfBOAC0x8hghBwbHVnvSKCEGRzdHK9sJJfBeAD+kAwIPpEAcjKB8v/ydDtRNCBAUDXIfQEMFyBAQj0Cm+hMbOSXwfgBdM/yCWCEHBsdWe6kjgw4w0DghBkc3RyupJfBuMNBgcCASAICQB4AfoA9AQw+CdvIjBQCqEhvvLgUIIQcGx1Z4MesXCAGFAEywUmzxZY+gIZ9ADLaRfLH1Jgyz8gyYBA+wAGAIpQBIEBCPRZMO1E0IEBQNcgyAHPFvQAye1UAXKwjiOCEGRzdHKDHrFwgBhQBcsFUAPPFiP6AhPLassfyz/JgED7AJJfA+ICASAKCwBZvSQrb2omhAgKBrkPoCGEcNQICEekk30pkQzmkD6f+YN4EoAbeBAUiYcVnzGEAgFYDA0AEbjJftRNDXCx+AA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIA4PABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AAG7SB/oA1NQi+QAFyMoHFcv/ydB3dIAYyMsFywIizxZQBfoCFMtrEszMyXP7AMhAFIEBCPRR8qcCAHCBAQjXGPoA0z/IVCBHgQEI9FHyp4IQbm90ZXB0gBjIywXLAlAGzxZQBPoCFMtqEssfyz/Jc/sAAgBsgQEI1xj6ANM/MFIkgQEI9Fnyp4IQZHN0cnB0gBjIywXLAlAFzxZQA/oCE8tqyx8Syz/Jc/sAAAr0AMntVA==";

export type TonTransferArgs = {
  /** Friendly mainnet workchain-0 address (EQ…/UQ…); raw form is refused for sending. */
  destination: string;
  amountNano: bigint;
  bounce: boolean;
  comment: string | null;
  seqno: number;
  validUntil: number;
  /** Include StateInit (account uninitialized). Decided by account state, never seqno alone. */
  deploy: boolean;
};
export type SignedTonTransfer = { boc: string; body: string; initCode: string | null; initData: string | null; from: string };

/** Sign one native transfer with a raw 32-byte TON key. Exported for vectors; app code uses the phrase path. */
export async function signTonTransferWithKey(privateKey: Uint8Array, args: TonTransferArgs): Promise<SignedTonTransfer> {
  assertTonSendCap(args.amountNano); // exact nanotons being signed, not UI state
  const c = checkTonComment(args.comment);
  if (!c.ok) throw new Error(c.error);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  if (!Number.isSafeInteger(args.validUntil) || args.validUntil <= 0) throw new Error("Bad message expiry.");
  if (args.destination.trim().length !== 48) throw new Error("Use the full TON wallet address (EQ… or UQ…), not the raw form.");
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  let dest;
  try {
    const f = ton.Address.parseFriendly(args.destination.trim());
    if (f.isTestOnly) throw new Error("That's a TON testnet address.");
    dest = f.address;
  } catch (e) {
    throw e instanceof Error && e.message.includes("testnet") ? e : new Error("That isn't a valid TON address.");
  }
  if (dest.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(TON_V4_SUBWALLET, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  // v4 external body: signature, wallet_id, valid_until, seqno, opcode 0, send mode, one internal message.
  // Mode 3 = PAY_GAS_SEPARATELY | IGNORE_ERRORS: recipient gets exactly the amount; the caller
  // must verify the landed out message (ton-send.ts), since action errors are ignored on-chain.
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(3, 8)
    .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: dest, value: args.amountNano, bounce: args.bounce,
      body: c.comment ? ton.comment(c.comment) : undefined,
    }))));
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: ton.Address.parse(from), init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), body: body.toBoc().toString("base64"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

/** Derive the TON key from the phrase, sign once, wipe. Only the signed public message leaves. */
export async function signTonTransferFromPhrase(phrase: string, args: TonTransferArgs): Promise<SignedTonTransfer> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await signTonTransferWithKey(node.privateKey, args); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}

/* ---------------- USDT jetton sending (TEP-74, jettons PR A) ---------------- */

export type TonJettonArgs = {
  /** Sender's own jetton wallet (friendly form), derived and owner/master-verified by the server proxy. */
  jettonWallet: string;
  /** Recipient OWNER wallet, friendly mainnet workchain-0. Their jetton wallet is derived on-chain. */
  destination: string;
  /** USDT micro-units (6 decimals). Cap asserted here, on the exact units signed. */
  amountUnits: bigint;
  queryId: bigint;
  comment: string | null;
  seqno: number;
  validUntil: number;
  deploy: boolean;
};

/**
 * Sign one TEP-74 jetton transfer. The signer fixes what callers must not raise: the
 * 50 USDT cap, 0.1 TON attached gas, bounce=true (the jetton wallet is a custom-logic
 * contract), 1 nanoton forward so the recipient gets the notification/memo, excesses
 * back to this wallet, no custom payload. Native sending above is untouched.
 */
export async function signTonJettonWithKey(privateKey: Uint8Array, args: TonJettonArgs): Promise<SignedTonTransfer> {
  assertUsdtSendCap(args.amountUnits);
  const c = checkTonComment(args.comment);
  if (!c.ok) throw new Error(c.error);
  if (!Number.isSafeInteger(args.seqno) || args.seqno < 0 || args.seqno > 0xffffffff) throw new Error("Bad wallet seqno.");
  if (!Number.isSafeInteger(args.validUntil) || args.validUntil <= 0) throw new Error("Bad message expiry.");
  if (args.queryId < 0n || args.queryId >= 2n ** 64n) throw new Error("Bad query id.");
  const g = globalThis as { Buffer?: unknown };
  if (!g.Buffer) g.Buffer = Buffer;
  const ton = await import("@ton/core");
  const parse = (value: string) => {
    if (value.trim().length !== 48) throw new Error("Use the full TON wallet address (EQ… or UQ…), not the raw form.");
    let a;
    try {
      const f = ton.Address.parseFriendly(value.trim());
      if (f.isTestOnly) throw new Error("That's a TON testnet address.");
      a = f.address;
    } catch (e) {
      throw e instanceof Error && e.message.includes("testnet") ? e : new Error("That isn't a valid TON address.");
    }
    if (a.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
    return a;
  };
  const jettonWallet = parse(args.jettonWallet);
  const dest = parse(args.destination);
  const pub = ed25519.getPublicKey(privateKey);
  const from = tonFriendlyAddress(tonV4R2AccountId(pub));
  const own = ton.Address.parse(from);
  if (dest.equals(own)) throw new Error("That's this wallet's own TON address.");
  if (jettonWallet.equals(own) || jettonWallet.equals(dest)) throw new Error("Jetton wallet mismatch. Nothing was sent.");
  // transfer#0f8a7ea5 query_id amount destination response_destination
  // custom_payload:(Maybe ^Cell)=none forward_ton_amount=1 forward_payload:(Either Cell ^Cell)
  const transfer = ton.beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(args.queryId, 64)
    .storeCoins(args.amountUnits)
    .storeAddress(dest)
    .storeAddress(own)
    .storeBit(0)
    .storeCoins(1n);
  if (c.comment) transfer.storeBit(1).storeRef(ton.comment(c.comment));
  else transfer.storeBit(0);
  const code = ton.Cell.fromBoc(Buffer.from(V4R2_CODE_BOC, "base64"))[0]!;
  const data = ton.beginCell().storeUint(0, 32).storeUint(TON_V4_SUBWALLET, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell();
  const init = args.deploy ? { code, data } : undefined;
  const signing = ton.beginCell()
    .storeUint(TON_V4_SUBWALLET, 32)
    .storeUint(args.validUntil, 32)
    .storeUint(args.seqno, 32)
    .storeUint(0, 8)
    .storeUint(3, 8)
    .storeRef(ton.beginCell().store(ton.storeMessageRelaxed(ton.internal({
      to: jettonWallet, value: USDT_GAS_NANO, bounce: true, body: transfer.endCell(),
    }))));
  const signature = ed25519.sign(signing.endCell().hash(), privateKey);
  const body = ton.beginCell().storeBuffer(Buffer.from(signature)).storeBuilder(signing).endCell();
  const msg = ton.beginCell().store(ton.storeMessage(ton.external({ to: own, init, body }))).endCell();
  return {
    boc: msg.toBoc().toString("base64"), body: body.toBoc().toString("base64"),
    initCode: init ? code.toBoc().toString("base64") : null,
    initData: init ? data.toBoc().toString("base64") : null, from,
  };
}

/** Derive the TON key from the phrase, sign one jetton transfer, wipe. */
export async function signTonJettonFromPhrase(phrase: string, args: TonJettonArgs): Promise<SignedTonTransfer> {
  const normalized = normalizePhrase(phrase);
  if (!validateMnemonic(normalized, wordlist)) throw new Error("Invalid recovery phrase");
  const seed = mnemonicToSeedSync(normalized, "");
  try {
    const node = Slip10.fromMasterSeed(hex(seed)).derive(TON_PATH);
    try { return await signTonJettonWithKey(node.privateKey, args); }
    finally { node.privateKey.fill(0); }
  } finally { seed.fill(0); }
}
