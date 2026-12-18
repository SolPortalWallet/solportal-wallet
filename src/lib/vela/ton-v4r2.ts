// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON wallet v4R2 identity, shared by the keystore signer (mainnet-multichain.ts) and the
 * one-time claim-link wallet (ton-claim-link.ts). Pure and light on purpose: the claim
 * receiver must derive a claim address without loading the keystore chunk, and both sides
 * must agree byte-for-byte on the account a public key maps to, so there is exactly one
 * copy of the code cell, wallet_id and StateInit hash here.
 */
import { sha256 } from "./sha256.ts";

/** Hash and depth of the standard wallet v4R2 code cell (the same constants @ton/ton's WalletContractV4 uses). */
const V4R2_CODE_HASH = "feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0";
const V4R2_CODE_DEPTH = 7;
/** Default v4R2 wallet_id (0x29a9a317), workchain 0. Same on testnet; only the friendly-address flag differs. */
export const TON_V4_SUBWALLET = 698983191;

/**
 * Full standard wallet v4R2 code cell (base64 BoC), the constant @ton/ton's WalletContractV4
 * embeds (MIT, ton-org/ton). Needed only to deploy on the first send; its hash is the
 * V4R2_CODE_HASH above, and a test pins that.
 */
export const V4R2_CODE_BOC =
  "te6ccgECFAEAAtQAART/APSkE/S88sgLAQIBIAIDAgFIBAUE+PKDCNcYINMf0x/THwL4I7vyZO1E0NMf0x/T//QE0VFDuvKhUVG68qIF+QFUEGT5EPKj+AAkpMjLH1JAyx9SMMv/UhD0AMntVPgPAdMHIcAAn2xRkyDXSpbTB9QC+wDoMOAhwAHjACHAAuMAAcADkTDjDQOkyMsfEssfy/8QERITAubQAdDTAyFxsJJfBOAi10nBIJJfBOAC0x8hghBwbHVnvSKCEGRzdHK9sJJfBeAD+kAwIPpEAcjKB8v/ydDtRNCBAUDXIfQEMFyBAQj0Cm+hMbOSXwfgBdM/yCWCEHBsdWe6kjgw4w0DghBkc3RyupJfBuMNBgcCASAICQB4AfoA9AQw+CdvIjBQCqEhvvLgUIIQcGx1Z4MesXCAGFAEywUmzxZY+gIZ9ADLaRfLH1Jgyz8gyYBA+wAGAIpQBIEBCPRZMO1E0IEBQNcgyAHPFvQAye1UAXKwjiOCEGRzdHKDHrFwgBhQBcsFUAPPFiP6AhPLassfyz/JgED7AJJfA+ICASAKCwBZvSQrb2omhAgKBrkPoCGEcNQICEekk30pkQzmkD6f+YN4EoAbeBAUiYcVnzGEAgFYDA0AEbjJftRNDXCx+AA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIA4PABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AAG7SB/oA1NQi+QAFyMoHFcv/ydB3dIAYyMsFywIizxZQBfoCFMtrEszMyXP7AMhAFIEBCPRR8qcCAHCBAQjXGPoA0z/IVCBHgQEI9FHyp4IQbm90ZXB0gBjIywXLAlAGzxZQBPoCFMtqEssfyz/Jc/sAAgBsgQEI1xj6ANM/MFIkgQEI9Fnyp4IQZHN0cnB0gBjIywXLAlAFzxZQA/oCE8tqyx8Syz/Jc/sAAAr0AMntVA==";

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
 *  - data cell: seqno:uint32=0, wallet_id:uint32, public_key:bits256, plugins:(HashmapE)=0 -> 321 bits, no refs.
 *  - StateInit: split_depth:0, special:0, code:1, data:1, library:0 -> 5 bits "00110", refs [code, data].
 */
export function tonV4R2AccountId(publicKey: Uint8Array, subwallet = TON_V4_SUBWALLET): Uint8Array {
  if (publicKey.length !== 32) throw new Error("TON needs a 32-byte ed25519 public key.");
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(4, subwallet >>> 0, false); // seqno 0, then wallet_id
  // 321 bits = 40 full bytes + 1 bit (0, empty plugins dict) + completion tag -> last byte 0b0100_0000.
  const dataBits = concat(head, publicKey, Uint8Array.of(0x40));
  const dataHash = sha256(concat(Uint8Array.of(0x00, 81), dataBits)); // d1: 0 refs; d2: floor(321/8)+ceil(321/8)
  const stateInit = concat(
    Uint8Array.of(0x02, 0x01, 0x34), // d1: 2 refs; d2: 1 (5 bits); "00110" + tag -> 0011_0100
    Uint8Array.of((V4R2_CODE_DEPTH >> 8) & 0xff, V4R2_CODE_DEPTH & 0xff, 0x00, 0x00), // child depths: code, data (0)
    fromHex(V4R2_CODE_HASH),
    dataHash,
  );
  return sha256(stateInit);
}

/** User-friendly base64url TON address for workchain 0 (non-bounceable "UQ..." by default; testnet sets the 0x80 flag). */
export function tonFriendlyAddress(accountId: Uint8Array, opts: { bounceable?: boolean; testOnly?: boolean } = {}): string {
  if (accountId.length !== 32) throw new Error("TON account id must be 32 bytes.");
  const tag = (opts.bounceable ? 0x11 : 0x51) | (opts.testOnly ? 0x80 : 0);
  const body = concat(Uint8Array.of(tag, 0x00), accountId);
  const crc = crc16(body);
  const bytes = concat(body, Uint8Array.of((crc >> 8) & 0xff, crc & 0xff));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
}
