// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass Bronze (Tier 1, earned, free) soulbound mint — DEVNET SPIKE.
 *
 * Standard picked 2026-12-25 (see docs/solomon-pass-bronze-token2022-devnet.md):
 * Token-2022 mint with the NonTransferable extension. Transfer is disabled
 * by the token program itself; no authority can undo it. This supersedes
 * the two-standard comparison in draft PR #483 (FAIL, do not merge: its
 * transfer simulation used an unfunded holder as fee payer, so a failure
 * there could not prove soulbound, and it never got a funded devnet mint).
 *
 * Nothing in the app imports this module. Devnet only: the gate pins the
 * exact public devnet RPC, requires explicit opt-in, refuses production.
 * No mainnet mint, no sale, no UI, no fee wiring. Gold/Diamond: coming soon.
 */
import { Buffer } from "buffer";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type AccountMeta,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@/lib/vela/spl-lite";

export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
/** Token-2022 mint account: 82 base + padding to 165 + 1 account-type byte + TLV(4 + 0). */
export const NON_TRANSFERABLE_MINT_LEN = 170;
/** ExtensionType::NonTransferable in the mint TLV area. */
export const EXT_NON_TRANSFERABLE = 9;
/** Token-2022 error when transfer is attempted on a NonTransferable mint. */
export const NON_TRANSFERABLE_ERROR_CUSTOM = 37;

const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });

export type SpikeGateInput = {
  rpcUrl: string;
  /** Value of SOLOMON_PASS_DEVNET_SPIKE; must be exactly "1". */
  optIn: string | undefined;
  /** Value of NODE_ENV; "production" is always refused. */
  nodeEnv: string | undefined;
};

/** Fail-closed gate: devnet RPC only, explicit opt-in, never production. */
export function assertDevnetSpikeAllowed(input: SpikeGateInput): void {
  if (input.nodeEnv === "production") throw new Error("solomon-pass spike: refused in production");
  if (input.optIn !== "1")
    throw new Error("solomon-pass spike: set SOLOMON_PASS_DEVNET_SPIKE=1 to opt in");
  if (input.rpcUrl !== DEVNET_RPC_URL) {
    throw new Error(`solomon-pass spike: RPC must be exactly ${DEVNET_RPC_URL} (devnet only)`);
  }
}

/**
 * One Bronze badge in one transaction (per-badge mint topology, the shape
 * proved on devnet 2026-12-25): create mint account, initialize
 * NonTransferable BEFORE InitializeMint2 (extension rule), create holder
 * (+ optional recipient, for the transfer-fail proof) ATAs, mint exactly 1
 * (0 decimals), then revoke mint authority so supply is permanently 1.
 * Freeze authority is null from the start — NonTransferable needs no
 * freeze authority to be soulbound, and no permanent delegate is set.
 * Signers needed: payer, mint.
 */
export function buildBronzeBadgeInstructions(args: {
  payer: PublicKey;
  mint: PublicKey;
  holder: PublicKey;
  /** Only for the devnet transfer-fail proof; production mints omit it. */
  recipient?: PublicKey;
  mintRentLamports: number;
}): { instructions: TransactionInstruction[]; holderAta: PublicKey; recipientAta: PublicKey | null } {
  const holderAta = getAssociatedTokenAddressSync(
    args.mint,
    args.holder,
    false,
    TOKEN_2022_PROGRAM_ID,
  );
  const recipientAta = args.recipient
    ? getAssociatedTokenAddressSync(args.mint, args.recipient, false, TOKEN_2022_PROGRAM_ID)
    : null;
  const instructions = [
    SystemProgram.createAccount({
      fromPubkey: args.payer,
      newAccountPubkey: args.mint,
      space: NON_TRANSFERABLE_MINT_LEN,
      lamports: args.mintRentLamports,
      programId: TOKEN_2022_PROGRAM_ID,
    }),
    // InitializeNonTransferableMint (32): mint writable, no other data.
    new TransactionInstruction({
      programId: TOKEN_2022_PROGRAM_ID,
      keys: [w(args.mint)],
      data: Buffer.from([32]),
    }),
    createInitializeMint2Instruction(args.mint, 0, args.payer, null, TOKEN_2022_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(
      args.payer,
      holderAta,
      args.holder,
      args.mint,
      TOKEN_2022_PROGRAM_ID,
    ),
    ...(recipientAta && args.recipient
      ? [
          createAssociatedTokenAccountIdempotentInstruction(
            args.payer,
            recipientAta,
            args.recipient,
            args.mint,
            TOKEN_2022_PROGRAM_ID,
          ),
        ]
      : []),
    createMintToInstruction(args.mint, holderAta, args.payer, 1n, [], TOKEN_2022_PROGRAM_ID),
    // Revoke mint authority last: nobody can ever mint a second badge on this mint.
    createSetAuthorityInstruction(args.mint, args.payer, 0, null, [], TOKEN_2022_PROGRAM_ID),
  ];
  return { instructions, holderAta, recipientAta };
}

/** TransferChecked of the badge, signed by the holder. Must always fail. */
export function buildBronzeTransferInstruction(args: {
  holderAta: PublicKey;
  mint: PublicKey;
  recipientAta: PublicKey;
  holder: PublicKey;
}): TransactionInstruction {
  return createTransferCheckedInstruction(
    args.holderAta,
    args.mint,
    args.recipientAta,
    args.holder,
    1n,
    0,
    [],
    TOKEN_2022_PROGRAM_ID,
  );
}

export type ParsedToken2022Mint = {
  mintAuthority: string | null;
  supply: bigint;
  decimals: number;
  freezeAuthority: string | null;
  extensionTypes: number[];
};

/** Parse a Token-2022 mint account; null on malformed/short data (fail closed). */
export function parseToken2022Mint(data: Buffer): ParsedToken2022Mint | null {
  if (data.length < 82 || data[45] !== 1) return null;
  const coption = (off: number): string | null => {
    const tag = data.readUInt32LE(off);
    if (tag === 0) return null;
    if (tag !== 1) return null;
    return new PublicKey(data.subarray(off + 4, off + 36)).toBase58();
  };
  const extensionTypes: number[] = [];
  if (data.length > 166) {
    if (data[165] !== 1) return null; // AccountType::Mint
    let off = 166;
    while (off + 4 <= data.length) {
      const type = data.readUInt16LE(off);
      const len = data.readUInt16LE(off + 2);
      if (type === 0 && len === 0) break; // TLV padding terminator
      if (off + 4 + len > data.length) return null;
      extensionTypes.push(type);
      off += 4 + len;
    }
  }
  return {
    mintAuthority: coption(0),
    supply: data.readBigUInt64LE(36),
    decimals: data[44],
    freezeAuthority: coption(46),
    extensionTypes,
  };
}

export type BadgeState = "holder" | "none" | "unknown";

/**
 * Badge-read verdict, fail closed: any missing/unparsed fact is "unknown"
 * (never a fake badge, never a fake "none" on RPC failure).
 */
export function badgeState(facts: {
  ownerMatches: boolean | null;
  anchorMatches: boolean | null;
  soulboundProved: boolean | null;
}): BadgeState {
  if (
    facts.ownerMatches === null ||
    facts.anchorMatches === null ||
    facts.soulboundProved === null
  ) {
    return "unknown";
  }
  return facts.ownerMatches && facts.anchorMatches && facts.soulboundProved ? "holder" : "none";
}

/**
 * A transfer-fail result only proves soulbound if the holder was a FUNDED
 * fee payer and signer, and the program rejected the transfer itself
 * (Custom 37, "Transfer is disabled for this mint"). An unfunded holder
 * fails for lack of fee money — that was the PR #483 flaw; never again.
 */
export function transferProofValid(facts: {
  holderBalanceLamports: number;
  /** Minimum a funded fee payer must hold; a base fee is 5,000 lamports. */
  minFundedLamports?: number;
  error: unknown;
  logs: string[] | null;
}): boolean {
  const min = facts.minFundedLamports ?? 1_000_000;
  if (!Number.isFinite(facts.holderBalanceLamports) || facts.holderBalanceLamports < min) {
    return false;
  }
  const err = facts.error as { InstructionError?: [number, { Custom?: number }] } | null;
  const custom = err?.InstructionError?.[1]?.Custom;
  if (custom !== NON_TRANSFERABLE_ERROR_CUSTOM) return false;
  return (facts.logs ?? []).some((line) => line.includes("Transfer is disabled for this mint"));
}

/** Recommended production guardrails (design values for Joe to set, not live config). */
export const MINT_BUDGET_DEFAULTS = {
  /** Hard stop on badges minted per UTC day. */
  dailyMintCap: 50,
  /** Hard stop on mint spend per UTC day: 0.25 SOL. */
  dailyLamportCap: 250_000_000,
  /**
   * Measured devnet 2026-12-25: per-badge mint + holder ATA + fee =
   * 767,350 + 777,650 + 10,000 = 1,555,000 lamports. Planning value keeps
   * headroom for metadata/rent changes until mainnet receipts exist.
   */
  estimatedLamportsPerMint: 3_500_000,
} as const;

export type MintBudgetInput = {
  killSwitch: boolean;
  mintedToday: number;
  spentLamportsToday: number;
  estimatedLamportsPerMint: number;
  dailyMintCap: number;
  dailyLamportCap: number;
};

/** Daily cap + budget breaker. Any doubt (bad numbers, kill switch) refuses. */
export function evaluateMintBudget(input: MintBudgetInput): { allowed: boolean; reason: string } {
  if (input.killSwitch) return { allowed: false, reason: "kill switch on" };
  const nums = [
    input.mintedToday,
    input.spentLamportsToday,
    input.estimatedLamportsPerMint,
    input.dailyMintCap,
    input.dailyLamportCap,
  ];
  if (nums.some((n) => !Number.isFinite(n) || n < 0))
    return { allowed: false, reason: "invalid budget numbers" };
  if (input.mintedToday + 1 > input.dailyMintCap)
    return { allowed: false, reason: "daily mint cap reached" };
  if (input.spentLamportsToday + input.estimatedLamportsPerMint > input.dailyLamportCap) {
    return { allowed: false, reason: "daily lamport budget breaker tripped" };
  }
  return { allowed: true, reason: "within daily cap and budget" };
}
