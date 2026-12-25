// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass Tier 1 soulbound mint — DEVNET SPIKE ONLY (Phase 2, PR3 lane).
 *
 * Compares the two candidate standards with hand-encoded instructions (the
 * spl-lite pattern: no new dependency):
 *   A. Token-2022 mint with the NonTransferable extension (discriminator 32).
 *   B. Metaplex Core asset in a collection, PermanentFreezeDelegate plugin
 *      frozen=true with authority None (plugin type 5, authority kind 0).
 *
 * Nothing in the app imports this module. It must never run against mainnet:
 * `assertDevnetSpikeAllowed` pins the exact public devnet RPC, requires an
 * explicit opt-in flag, and refuses a production environment. No sale, no
 * fee wiring, no UI. See docs/solomon-pass-devnet-mint-spike.md.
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
  getAssociatedTokenAddressSync,
} from "@/lib/vela/spl-lite";

export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
export const MPL_CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

/** Token-2022 mint account: 82 base + padding to 165 + 1 account-type byte + TLV(4 + 0). */
export const NON_TRANSFERABLE_MINT_LEN = 170;
/** ExtensionType::NonTransferable in the mint TLV area. */
export const EXT_NON_TRANSFERABLE = 9;
/** PluginType::PermanentFreezeDelegate in Metaplex Core. */
export const CORE_PLUGIN_PERMANENT_FREEZE = 5;

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({
  pubkey,
  isSigner,
  isWritable: true,
});
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({
  pubkey,
  isSigner,
  isWritable: false,
});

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
 * Token-2022 soulbound badge in one transaction: create mint account,
 * initialize NonTransferable BEFORE InitializeMint2 (extension rule),
 * create holder + recipient ATAs, mint exactly 1 (0 decimals), then revoke
 * mint authority so supply is permanently 1. Freeze authority is null from
 * the start — NonTransferable needs no freeze authority to be soulbound.
 * `mintRentLamports` comes from getMinimumBalanceForRentExemption(170).
 * Signers needed: payer, mint.
 */
export function buildToken2022BadgeInstructions(args: {
  payer: PublicKey;
  mint: PublicKey;
  holder: PublicKey;
  recipient: PublicKey;
  mintRentLamports: number;
}): { instructions: TransactionInstruction[]; holderAta: PublicKey; recipientAta: PublicKey } {
  const holderAta = getAssociatedTokenAddressSync(
    args.mint,
    args.holder,
    false,
    TOKEN_2022_PROGRAM_ID,
  );
  const recipientAta = getAssociatedTokenAddressSync(
    args.mint,
    args.recipient,
    false,
    TOKEN_2022_PROGRAM_ID,
  );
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
    createAssociatedTokenAccountIdempotentInstruction(
      args.payer,
      recipientAta,
      args.recipient,
      args.mint,
      TOKEN_2022_PROGRAM_ID,
    ),
    createMintToInstruction(args.mint, holderAta, args.payer, 1n, [], TOKEN_2022_PROGRAM_ID),
    // Revoke mint authority last: nobody can ever mint a second badge on this mint.
    createSetAuthorityInstruction(args.mint, args.payer, 0, null, [], TOKEN_2022_PROGRAM_ID),
  ];
  return { instructions, holderAta, recipientAta };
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

function borshString(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, bytes]);
}

/**
 * Metaplex Core CreateCollectionV1 (discriminator 1). The collection is the
 * badge-read anchor: assets whose update authority is this collection are
 * Solomon Pass badges. Signers needed: payer, collection.
 */
export function buildCoreCollectionInstruction(args: {
  payer: PublicKey;
  collection: PublicKey;
  name: string;
  uri: string;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: MPL_CORE_PROGRAM_ID,
    keys: [
      w(args.collection, true),
      r(args.payer),
      w(args.payer, true),
      r(SystemProgram.programId),
    ],
    // disc 1, name, uri, plugins: None
    data: Buffer.concat([
      Buffer.from([1]),
      borshString(args.name),
      borshString(args.uri),
      Buffer.from([0]),
    ]),
  });
}

/**
 * Metaplex Core CreateV1 (discriminator 0) with the soulbound plugin:
 * PermanentFreezeDelegate { frozen: true }, authority Some(None) — no key
 * can ever thaw it, so it can never transfer or burn. Optional accounts the
 * spike does not use are filled with the Core program id (kinobi convention).
 * Signers needed: payer (also collection authority), asset.
 */
export function buildCoreBadgeInstruction(args: {
  payer: PublicKey;
  collection: PublicKey;
  asset: PublicKey;
  holder: PublicKey;
  name: string;
  uri: string;
}): TransactionInstruction {
  const none = MPL_CORE_PROGRAM_ID;
  return new TransactionInstruction({
    programId: MPL_CORE_PROGRAM_ID,
    keys: [
      w(args.asset, true),
      w(args.collection),
      r(args.payer, true), // authority: collection update authority
      w(args.payer, true), // payer
      r(args.holder), // owner
      r(none), // update authority defaults to collection
      r(SystemProgram.programId),
      r(none), // log wrapper unused
    ],
    data: Buffer.concat([
      Buffer.from([0, 0]), // discriminator, DataState::AccountState
      borshString(args.name),
      borshString(args.uri),
      // plugins: Some(vec![PluginAuthorityPair {
      //   plugin: PermanentFreezeDelegate { frozen: true } = [5, 1],
      //   authority: Some(PluginAuthority::None) = [1, 0] }])
      Buffer.from([1, 1, 0, 0, 0, CORE_PLUGIN_PERMANENT_FREEZE, 1, 1, 0]),
    ]),
  });
}

/** Metaplex Core TransferV1 (discriminator 14, compression proof None). Used to prove transfer fails. */
export function buildCoreTransferInstruction(args: {
  asset: PublicKey;
  collection: PublicKey;
  payer: PublicKey;
  authority: PublicKey;
  newOwner: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: MPL_CORE_PROGRAM_ID,
    keys: [
      w(args.asset),
      r(args.collection),
      w(args.payer, true),
      r(args.authority, true),
      r(args.newOwner),
      r(SystemProgram.programId),
      r(MPL_CORE_PROGRAM_ID),
    ],
    data: Buffer.from([14, 0]),
  });
}

export type ParsedCoreAsset = {
  owner: string;
  /** "none" | "address" | "collection" */
  updateAuthorityKind: string;
  updateAuthority: string | null;
  name: string;
  uri: string;
};

/**
 * Parse the base of a Core AssetV1 account (key 1): owner, update authority,
 * name, uri. Plugin registry bytes after the base are not parsed here — the
 * freeze is proven by the transfer-fail simulation, not by this parser.
 * Null on malformed data (fail closed).
 */
export function parseCoreAsset(data: Buffer): ParsedCoreAsset | null {
  if (data.length < 34 || data[0] !== 1) return null;
  let off = 1;
  const owner = new PublicKey(data.subarray(off, off + 32)).toBase58();
  off += 32;
  const kindByte = data[off];
  off += 1;
  let updateAuthorityKind: string;
  let updateAuthority: string | null = null;
  if (kindByte === 0) updateAuthorityKind = "none";
  else if (kindByte === 1 || kindByte === 2) {
    if (off + 32 > data.length) return null;
    updateAuthorityKind = kindByte === 1 ? "address" : "collection";
    updateAuthority = new PublicKey(data.subarray(off, off + 32)).toBase58();
    off += 32;
  } else return null;
  const readString = (): string | null => {
    if (off + 4 > data.length) return null;
    const len = data.readUInt32LE(off);
    off += 4;
    if (len > 4096 || off + len > data.length) return null;
    const s = data.subarray(off, off + len).toString("utf8");
    off += len;
    return s;
  };
  const name = readString();
  const uri = name === null ? null : readString();
  if (name === null || uri === null) return null;
  return { owner, updateAuthorityKind, updateAuthority, name, uri };
}

export type BadgeState = "holder" | "none" | "unknown";

/**
 * Badge-read verdict, fail closed: any missing/unparsed fact is "unknown"
 * (never a fake badge, never a fake "none" on RPC failure). Holder requires
 * owner match AND anchor match (collection for Core, mint for Token-2022)
 * AND soulbound evidence (extension present / transfer-fail proved).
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

/** Recommended production guardrails (design values for Joe to set, not live config). */
export const MINT_BUDGET_DEFAULTS = {
  /** Hard stop on badges minted per UTC day. */
  dailyMintCap: 50,
  /** Hard stop on mint spend per UTC day: 0.25 SOL. */
  dailyLamportCap: 250_000_000,
  /** Planning estimate per badge until devnet receipts replace it. */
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

/** Measured cost of one mint transaction from payer balances around it. */
export function measuredCostLamports(beforeLamports: number, afterLamports: number): number {
  return beforeLamports - afterLamports;
}

/** Side-by-side verdict inputs for the standard pick (see spike doc). */
export const STANDARD_COMPARISON = [
  {
    standard: "token-2022-nontransferable",
    soulbound: "protocol-enforced: transfer instruction always fails, no authority can undo it",
    display:
      "token account; needs MetadataPointer + TokenMetadata extension for name/image (extra rent, unmeasured in this spike)",
    badgeRead:
      "ATA balance of the badge mint + mint extension check; one mint per badge design or one shared mint",
    authorities:
      "mint authority revoked after the single mint; freeze authority null; no permanent delegate",
    burnCloseRisk:
      "holder can burn/close their own token account and reclaim rent unless excluded in Incinerator lists",
  },
  {
    standard: "metaplex-core-permanent-freeze-none",
    soulbound:
      "plugin-enforced: frozen at creation, authority None means no key can thaw, transfer or burn",
    display:
      "real collectible asset with name/uri in a verified collection; wallets render it as an NFT",
    badgeRead:
      "asset owner + update authority == Solomon Pass collection; one collection for all badges",
    authorities:
      "collection update authority is the minting key; plugin authority None; no permanent transfer/burn delegate",
    burnCloseRisk: "frozen asset cannot be burned, so rent cannot be cashed out by the holder",
  },
] as const;
