// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { base58Decode, base58Encode } from "@/lib/vela/crypto";
import { sha256 } from "./sha256.ts";

export { sha256 };

/** SPL Token program. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** Token-2022 program. */
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
/** Associated Token program. */
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const PD_SUFFIX = new TextEncoder().encode("ProgramDerivedAddress");
const ED25519_P = (1n << 255n) - 19n;
const ED25519_D = (((-121665n % ED25519_P) + ED25519_P) * modInv(121666n, ED25519_P)) % ED25519_P;

function modInv(value: bigint, mod: bigint): bigint {
  return modPow(value % mod, mod - 2n, mod);
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

/** True when the 32-byte value is an Ed25519 point (not a valid PDA). */
export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 0; i < 32; i += 1) y |= BigInt(bytes[i] ?? 0) << (8n * BigInt(i));
  y &= (1n << 255n) - 1n;
  const y2 = (y * y) % ED25519_P;
  const denom = (ED25519_D * y2 + 1n) % ED25519_P;
  if (denom === 0n) return false;
  const x2 = (((y2 - 1n) % ED25519_P) + ED25519_P) * modInv(denom, ED25519_P);
  const residue = (x2 % ED25519_P + ED25519_P) % ED25519_P;
  const legendre = modPow(residue, (ED25519_P - 1n) / 2n, ED25519_P);
  return residue === 0n || legendre === 1n;
}

export function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): { address: Uint8Array; bump: number } {
  for (let bump = 255; bump >= 0; bump -= 1) {
    let length = PD_SUFFIX.length + programId.length + 1;
    for (const seed of seeds) length += seed.length;
    const input = new Uint8Array(length);
    let offset = 0;
    for (const seed of seeds) {
      input.set(seed, offset);
      offset += seed.length;
    }
    input[offset] = bump;
    offset += 1;
    input.set(programId, offset);
    offset += programId.length;
    input.set(PD_SUFFIX, offset);
    const hash = sha256(input);
    if (!isOnCurve(hash)) return { address: hash, bump };
  }
  throw new Error("unable to find a program address");
}

export function findAssociatedTokenAddress(
  owner: string,
  mint: string,
  tokenProgram: string = TOKEN_PROGRAM_ID,
): string {
  const { address } = findProgramAddress(
    [base58Decode(owner), base58Decode(tokenProgram), base58Decode(mint)],
    base58Decode(ASSOCIATED_TOKEN_PROGRAM_ID),
  );
  return base58Encode(address);
}
