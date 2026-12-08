// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The few SPL Token / Associated Token Account instructions SolPortal builds, encoded by hand.
 * Replaces @solana/spl-token, which pulled in bigint-buffer (GHSA-3gc7-fjrx-p6mg, no fix) and
 * @solana/buffer-layout-utils. Byte-for-byte identical to spl-token 0.4 (see spl-lite.test.ts).
 */
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/** Size of a mint account. */
export const MINT_SIZE = 82;

export const AuthorityType = { MintTokens: 0, FreezeAccount: 1, AccountOwner: 2, CloseAccount: 3 } as const;
export type AuthorityType = (typeof AuthorityType)[keyof typeof AuthorityType];

function u64(n: number | bigint): Buffer {
  const v = BigInt(n);
  if (v < 0n || v > 0xffff_ffff_ffff_ffffn) throw new RangeError("amount out of u64 range");
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
}

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export function getAssociatedTokenAddressSync(
  mint: PublicKey,
  owner: PublicKey,
  allowOwnerOffCurve = false,
  programId: PublicKey = TOKEN_PROGRAM_ID,
  associatedTokenProgramId: PublicKey = ASSOCIATED_TOKEN_PROGRAM_ID,
): PublicKey {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBuffer())) throw new Error("TokenOwnerOffCurveError");
  return PublicKey.findProgramAddressSync([owner.toBuffer(), programId.toBuffer(), mint.toBuffer()], associatedTokenProgramId)[0];
}

export function createAssociatedTokenAccountIdempotentInstruction(
  payer: PublicKey,
  associatedToken: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  programId: PublicKey = TOKEN_PROGRAM_ID,
  associatedTokenProgramId: PublicKey = ASSOCIATED_TOKEN_PROGRAM_ID,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: associatedTokenProgramId,
    keys: [w(payer, true), w(associatedToken), r(owner), r(mint), r(SystemProgram.programId), r(programId)],
    data: Buffer.from([1]),
  });
}

export function createInitializeMint2Instruction(
  mint: PublicKey,
  decimals: number,
  mintAuthority: PublicKey,
  freezeAuthority: PublicKey | null,
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  // COption<Pubkey>: the 32 key bytes are present only when Some (as spl-token encodes it).
  const data = Buffer.alloc(freezeAuthority ? 67 : 35);
  data[0] = 20;
  data[1] = decimals;
  mintAuthority.toBuffer().copy(data, 2);
  data[34] = freezeAuthority ? 1 : 0;
  if (freezeAuthority) freezeAuthority.toBuffer().copy(data, 35);
  return new TransactionInstruction({ programId, keys: [w(mint)], data });
}

export function createMintToInstruction(
  mint: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  amount: number | bigint,
  multiSigners: never[] = [],
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  void multiSigners;
  return new TransactionInstruction({ programId, keys: [w(mint), w(destination), r(authority, true)], data: Buffer.concat([Buffer.from([7]), u64(amount)]) });
}

export function createTransferCheckedInstruction(
  source: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  owner: PublicKey,
  amount: number | bigint,
  decimals: number,
  multiSigners: never[] = [],
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  void multiSigners;
  return new TransactionInstruction({
    programId,
    keys: [w(source), r(mint), w(destination), r(owner, true)],
    data: Buffer.concat([Buffer.from([12]), u64(amount), Buffer.from([decimals])]),
  });
}

export function createBurnCheckedInstruction(
  account: PublicKey,
  mint: PublicKey,
  owner: PublicKey,
  amount: number | bigint,
  decimals: number,
  multiSigners: never[] = [],
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  void multiSigners;
  return new TransactionInstruction({
    programId,
    keys: [w(account), w(mint), r(owner, true)],
    data: Buffer.concat([Buffer.from([15]), u64(amount), Buffer.from([decimals])]),
  });
}

export function createCloseAccountInstruction(
  account: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  multiSigners: never[] = [],
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  void multiSigners;
  return new TransactionInstruction({ programId, keys: [w(account), w(destination), r(authority, true)], data: Buffer.from([9]) });
}

export function createSetAuthorityInstruction(
  account: PublicKey,
  currentAuthority: PublicKey,
  authorityType: AuthorityType,
  newAuthority: PublicKey | null,
  multiSigners: never[] = [],
  programId: PublicKey = TOKEN_PROGRAM_ID,
): TransactionInstruction {
  void multiSigners;
  const data = Buffer.alloc(newAuthority ? 35 : 3);
  data[0] = 6;
  data[1] = authorityType;
  data[2] = newAuthority ? 1 : 0;
  if (newAuthority) newAuthority.toBuffer().copy(data, 3);
  return new TransactionInstruction({ programId, keys: [w(account), r(currentAuthority, true)], data });
}
