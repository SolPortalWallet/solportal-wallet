// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure client for the devnet-only claim-escrow prototype.
 *
 * UNAUDITED. NOT DEPLOYABLE. Not imported by the claim UI.
 * Byte layout, PDAs, rent math and the secret hash must match programs/claim-escrow.
 * This file does not talk to a cluster and does not import web3.js.
 */
import { base58Decode, base58Encode } from "./crypto.ts";
import { findProgramAddress, isOnCurve, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "./pda.ts";
import { sha256 } from "./sha256.ts";

export { base58Encode, isOnCurve, sha256 };

export const PROGRAM_ID_B58 = "ENTzscxdLvB7wTbvA6euDYgN7iqhvRKyxebY9dzuQCuX";
/** sha256("solportal-claim-escrow-devnet-prototype-v1:0"). Off-curve. No keypair exists. */
export const PROGRAM_ID_LABEL = "solportal-claim-escrow-devnet-prototype-v1:0";
export const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
/** Present so callers can prove they are not about to move real USDC. Always rejected. */
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111";
export const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";
export const SYSTEM_PROGRAM_B58 = "11111111111111111111111111111111";

export const STATE_LEN = 228;
export const MARKER_LEN = 16;
export const TOKEN_LEN = 165;
export const OPEN_IX_LEN = 81;
export const CLAIM_IX_LEN = 33;
export const RECLAIM_IX_LEN = 1;
export const MIN_EXPIRY_SECS = 60n;
export const MAX_EXPIRY_SECS = 30n * 24n * 60n * 60n;
export const SECRET_DOMAIN = "SOLPORTAL_CLAIM_ESCROW_V1";
export const USDC_DECIMALS = 6;

/** Default Solana rent sysvar used by the host tests. Live rent still comes from the sysvar. */
export const HOST_LAMPORTS_PER_BYTE_YEAR = 3_480;
export const HOST_EXEMPTION_THRESHOLD = 2;
export const STATE_RENT_LAMPORTS = 2_477_760;
export const MARKER_RENT_LAMPORTS = 1_002_240;
export const ATA_RENT_LAMPORTS = 2_039_280;

/** Stable custom errors. Do not renumber; they match programs/claim-escrow/src/error.rs. */
export const EscrowErrorCode = {
  BadInstruction: 0,
  BadAccounts: 1,
  NotSigner: 2,
  NotWritable: 3,
  StalePda: 4,
  StaleAta: 5,
  MintMismatch: 6,
  Decimals: 7,
  TokenProgram: 8,
  Expired: 9,
  BadSecret: 10,
  Amount: 11,
  ExpiryWindow: 12,
  BadClock: 13,
  BadRent: 14,
  Delegate: 15,
  CloseAuthority: 16,
  OwnerMismatch: 17,
  AlreadyUsed: 18,
  ZeroAmount: 19,
  Frozen: 20,
  Native: 21,
  Overflow: 22,
  InsufficientLamports: 23,
  InsufficientTokens: 24,
  BadSeeds: 25,
  Status: 26,
  ClaimId: 27,
  NotPrototype: 28,
} as const;

export type ClaimAccountMeta = {
  pubkey: Uint8Array;
  isSigner: boolean;
  isWritable: boolean;
};

export type ClaimInstruction = {
  programId: Uint8Array;
  data: Uint8Array;
  keys: ClaimAccountMeta[];
};

export type ClaimPdas = {
  state: Uint8Array;
  stateBump: number;
  marker: Uint8Array;
  markerBump: number;
  vault: Uint8Array;
  vaultBump: number;
  source: Uint8Array;
};

const text = new TextEncoder();

function pubkey(value: string, name: string): Uint8Array {
  const bytes = base58Decode(value);
  if (bytes.length !== 32) throw new Error(`${name} is not 32 bytes`);
  return bytes;
}

export const PROGRAM_ID = pubkey(PROGRAM_ID_B58, "program id");
export const DEVNET_USDC = pubkey(DEVNET_USDC_MINT, "devnet USDC");
export const MAINNET_USDC = pubkey(MAINNET_USDC_MINT, "mainnet USDC");
export const TOKEN_PROGRAM = pubkey(TOKEN_PROGRAM_ID, "token program");
export const TOKEN_2022_PROGRAM = pubkey(TOKEN_2022_PROGRAM_ID, "token-2022 program");
export const ATA_PROGRAM = pubkey(ASSOCIATED_TOKEN_PROGRAM_ID, "ata program");
export const CLOCK = pubkey(CLOCK_SYSVAR, "clock");
export const RENT = pubkey(RENT_SYSVAR, "rent");
// 32 zero bytes. Do not base58-decode the system-program id: the wallet decoder
// keeps a leftover 0 when the payload is empty, so the 32-one address comes back 33 bytes.
export const SYSTEM_PROGRAM = new Uint8Array(32);

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

function require32(bytes: Uint8Array, name: string): Uint8Array {
  if (bytes.length !== 32) throw new Error(`${name} must be 32 bytes`);
  return bytes;
}

function isZero(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

/** sha256(domain || secret). Matches `solana_program::hash::hashv`. */
export function claimSecretHash(secret: Uint8Array): Uint8Array {
  require32(secret, "secret");
  const domain = text.encode(SECRET_DOMAIN);
  const input = new Uint8Array(domain.length + secret.length);
  input.set(domain, 0);
  input.set(secret, domain.length);
  return sha256(input);
}

/** Truncates toward zero, same as `Rent::minimum_balance`. */
export function minimumBalance(lamportsPerByteYear: number, threshold: number, dataLen: number): number {
  if (!Number.isFinite(lamportsPerByteYear) || lamportsPerByteYear <= 0) throw new Error("bad rent");
  if (!Number.isFinite(threshold) || threshold <= 0) throw new Error("bad rent");
  if (!Number.isInteger(dataLen) || dataLen < 0) throw new Error("bad rent");
  const lamports = (128 + dataLen) * lamportsPerByteYear * threshold;
  if (!Number.isFinite(lamports) || lamports <= 0 || lamports > Number.MAX_SAFE_INTEGER) throw new Error("bad rent");
  return Math.trunc(lamports);
}

/** Open window is inclusive: now+60s through now+30d. */
export function openExpiryAllowed(nowSec: bigint, expirySec: bigint): boolean {
  return expirySec >= nowSec + MIN_EXPIRY_SECS && expirySec <= nowSec + MAX_EXPIRY_SECS;
}

/** Claim fails when now >= expiry. Reclaim is still allowed. */
export function claimExpired(nowSec: bigint, expirySec: bigint): boolean {
  return nowSec >= expirySec;
}

export function assertDevnetUsdcMint(mint: Uint8Array): void {
  if (!bytesEqual(mint, DEVNET_USDC)) {
    const error = new Error(bytesEqual(mint, MAINNET_USDC) ? "mainnet USDC is refused" : "mint is not Circle devnet USDC");
    error.name = "MintMismatch";
    throw error;
  }
}

export function deriveClaimEscrow(depositor: Uint8Array, claimId: Uint8Array): ClaimPdas {
  require32(depositor, "depositor");
  require32(claimId, "claim id");
  if (isZero(claimId)) throw new Error("claim id must not be all zeros");
  const state = findProgramAddress([text.encode("sp-claim"), text.encode("v1"), depositor, claimId], PROGRAM_ID);
  const marker = findProgramAddress([text.encode("sp-claim-gen"), text.encode("v1"), depositor, claimId], PROGRAM_ID);
  const vault = findProgramAddress([state.address, TOKEN_PROGRAM, DEVNET_USDC], ATA_PROGRAM);
  const source = findProgramAddress([depositor, TOKEN_PROGRAM, DEVNET_USDC], ATA_PROGRAM);
  return {
    state: state.address,
    stateBump: state.bump,
    marker: marker.address,
    markerBump: marker.bump,
    vault: vault.address,
    vaultBump: vault.bump,
    source: source.address,
  };
}

function u64le(value: bigint): Uint8Array {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) throw new Error("u64 out of range");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

function i64le(value: bigint): Uint8Array {
  if (value < -0x8000_0000_0000_0000n || value > 0x7fff_ffff_ffff_ffffn) throw new Error("i64 out of range");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}

export function buildOpenData(input: { claimId: Uint8Array; secret: Uint8Array; amount: bigint; expiry: bigint; now: bigint }): Uint8Array {
  const claimId = require32(input.claimId, "claim id");
  const secret = require32(input.secret, "secret");
  if (isZero(claimId)) throw new Error("claim id must not be all zeros");
  if (input.amount <= 0n) throw new Error("amount must be above 0");
  if (!openExpiryAllowed(input.now, input.expiry)) throw new Error("expiry is outside the 60 second to 30 day window");
  const hash = claimSecretHash(secret);
  if (isZero(hash)) throw new Error("secret hash must not be all zeros");
  const data = new Uint8Array(OPEN_IX_LEN);
  data[0] = 0;
  data.set(claimId, 1);
  data.set(hash, 33);
  data.set(u64le(input.amount), 65);
  data.set(i64le(input.expiry), 73);
  return data;
}

export function buildClaimData(secret: Uint8Array): Uint8Array {
  const raw = require32(secret, "secret");
  const data = new Uint8Array(CLAIM_IX_LEN);
  data[0] = 1;
  data.set(raw, 1);
  return data;
}

export function buildReclaimData(): Uint8Array {
  return Uint8Array.of(2);
}

function meta(pubkeyBytes: Uint8Array, isSigner: boolean, isWritable: boolean): ClaimAccountMeta {
  return { pubkey: pubkeyBytes, isSigner, isWritable };
}

export function buildOpenInstruction(input: {
  depositor: Uint8Array;
  rentPayer: Uint8Array;
  claimId: Uint8Array;
  secret: Uint8Array;
  amount: bigint;
  expiry: bigint;
  now: bigint;
}): ClaimInstruction {
  const depositor = require32(input.depositor, "depositor");
  const rentPayer = require32(input.rentPayer, "rent payer");
  const pdas = deriveClaimEscrow(depositor, input.claimId);
  return {
    programId: PROGRAM_ID,
    data: buildOpenData(input),
    keys: [
      meta(depositor, true, true),
      meta(rentPayer, true, true),
      meta(pdas.source, false, true),
      meta(DEVNET_USDC, false, false),
      meta(pdas.state, false, true),
      meta(pdas.marker, false, true),
      meta(pdas.vault, false, true),
      meta(TOKEN_PROGRAM, false, false),
      meta(ATA_PROGRAM, false, false),
      meta(SYSTEM_PROGRAM, false, false),
      meta(CLOCK, false, false),
      meta(RENT, false, false),
    ],
  };
}

export function buildClaimInstruction(input: {
  actor: Uint8Array;
  depositor: Uint8Array;
  rentPayer: Uint8Array;
  claimId: Uint8Array;
  secret: Uint8Array;
}): ClaimInstruction {
  const actor = require32(input.actor, "actor");
  const depositor = require32(input.depositor, "depositor");
  const rentPayer = require32(input.rentPayer, "rent payer");
  const pdas = deriveClaimEscrow(depositor, input.claimId);
  const dest = findProgramAddress([actor, TOKEN_PROGRAM, DEVNET_USDC], ATA_PROGRAM);
  return {
    programId: PROGRAM_ID,
    data: buildClaimData(input.secret),
    keys: [
      meta(actor, true, true),
      meta(pdas.state, false, true),
      meta(pdas.marker, false, false),
      meta(pdas.vault, false, true),
      meta(dest.address, false, true),
      meta(DEVNET_USDC, false, false),
      meta(rentPayer, false, true),
      meta(TOKEN_PROGRAM, false, false),
      meta(CLOCK, false, false),
    ],
  };
}

export function buildReclaimInstruction(input: { depositor: Uint8Array; rentPayer: Uint8Array; claimId: Uint8Array }): ClaimInstruction {
  const depositor = require32(input.depositor, "depositor");
  const rentPayer = require32(input.rentPayer, "rent payer");
  const pdas = deriveClaimEscrow(depositor, input.claimId);
  return {
    programId: PROGRAM_ID,
    data: buildReclaimData(),
    keys: [
      meta(depositor, true, true),
      meta(pdas.state, false, true),
      meta(pdas.marker, false, false),
      meta(pdas.vault, false, true),
      meta(pdas.source, false, true),
      meta(DEVNET_USDC, false, false),
      meta(rentPayer, false, true),
      meta(TOKEN_PROGRAM, false, false),
      meta(CLOCK, false, false),
    ],
  };
}
