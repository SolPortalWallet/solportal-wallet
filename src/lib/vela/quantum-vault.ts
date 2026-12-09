// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Post-quantum vault (devnet beta): talks to devnet. EXPERIMENTAL, UNAUDITED, DEVNET ONLY.
 *
 * Every function that sends or reads checks, in this order:
 *   1. the caller asked for cluster "devnet" (assertDevnetCluster), and
 *   2. the RPC really is devnet, by genesis hash (assertDevnetGenesis),
 * so a mis-set flag, a wrong RPC URL or a future mainnet toggle can't route funds here on mainnet.
 */
import { Buffer } from "buffer";
import { ComputeBudgetProgram, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, type Keypair } from "@solana/web3.js";
import {
  QV_ACTION_WITHDRAW,
  assertDevnetCluster,
  closeIx,
  closeMessage,
  assertDevnetGenesis,
  deriveVaultKeys,
  expirySlotFrom,
  openIx,
  parseVault,
  pubkeyHash,
  signMessage,
  vaultAddress,
  verifyMessage,
  withdrawIx,
  withdrawMessage,
  type FalconKeys,
} from "@/lib/vela/quantum-vault-core";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

/** The slice of web3.js Connection this module uses (kept small so tests can fake it). */
export type VaultConnection = {
  getGenesisHash(): Promise<string>;
  getAccountInfo(address: PublicKey, commitment?: "confirmed"): Promise<{ lamports: number; owner: PublicKey; data: Uint8Array } | null>;
  getMinimumBalanceForRentExemption(len: number): Promise<number>;
  getLatestBlockhash(commitment?: "confirmed"): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  /** Current slot, used to set each signature's expiry (audit H5). */
  getSlot(commitment?: "confirmed"): Promise<number>;
  sendRawTransaction(raw: Buffer | Uint8Array, opts?: { skipPreflight?: boolean; maxRetries?: number }): Promise<string>;
};

export type VaultInfo = {
  address: PublicKey;
  exists: boolean;
  lamports: number;
  /** What can be withdrawn while keeping the vault account rent-exempt. */
  withdrawableLamports: number;
  nonce: bigint;
  /** How many times this vault has been opened (0 when it doesn't exist). Signed into every message. */
  generation: bigint;
};

/** Falcon keys derived from the Devnet wallet. Only the first 32 bytes (the seed) are used. */
export function keysForDevnetWallet(wallet: Keypair): FalconKeys {
  return deriveVaultKeys(wallet.secretKey.slice(0, 32));
}

async function gate(cluster: string, conn: VaultConnection): Promise<void> {
  assertDevnetCluster(cluster);
  assertDevnetGenesis(await conn.getGenesisHash());
}

export async function readVault(cluster: string, conn: VaultConnection, programId: PublicKey, keys: FalconKeys): Promise<VaultInfo> {
  await gate(cluster, conn);
  const address = vaultAddress(programId, keys.publicKey);
  const acct = await conn.getAccountInfo(address, "confirmed");
  const state = acct && acct.owner.equals(programId) ? parseVault(acct.data) : null;
  if (!acct || !state) return { address, exists: false, lamports: acct?.lamports ?? 0, withdrawableLamports: 0, nonce: 0n, generation: 0n };
  const rent = await conn.getMinimumBalanceForRentExemption(acct.data.length);
  return { address, exists: true, lamports: acct.lamports, withdrawableLamports: Math.max(0, acct.lamports - rent), nonce: state.nonce, generation: state.generation };
}

function toLamports(sol: number): bigint {
  if (!Number.isFinite(sol) || sol <= 0) throw new Error("Enter an amount above 0");
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}

/** Builds (does not send) the Move-to-vault transaction. Opens the vault first if needed. */
export function buildMoveTx(input: {
  programId: PublicKey;
  payer: PublicKey;
  keys: FalconKeys;
  lamports: bigint;
  open: boolean;
  blockhash: string;
  lastValidBlockHeight: number;
}): Transaction {
  const vault = vaultAddress(input.programId, input.keys.publicKey);
  const tx = new Transaction({ feePayer: input.payer, blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight });
  if (input.open) {
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }));
    tx.add(openIx(input.programId, input.payer, input.keys.publicKey));
  }
  tx.add(SystemProgram.transfer({ fromPubkey: input.payer, toPubkey: vault, lamports: input.lamports }));
  return tx;
}

export async function moveToVault(cluster: string, conn: VaultConnection, programId: PublicKey, wallet: Keypair, sol: number): Promise<string> {
  await gate(cluster, conn);
  const keys = keysForDevnetWallet(wallet);
  const info = await readVault(cluster, conn, programId, keys);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = buildMoveTx({ programId, payer: wallet.publicKey, keys, lamports: toLamports(sol), open: !info.exists, blockhash, lastValidBlockHeight });
  tx.sign(wallet);
  return conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
}

/** Builds (does not send) a withdrawal signed with the Falcon key. The fee payer only pays fees. */
export function buildWithdrawTx(input: {
  programId: PublicKey;
  feePayer: PublicKey;
  recipient: PublicKey;
  keys: FalconKeys;
  lamports: bigint;
  nonce: bigint;
  generation: bigint;
  expirySlot: bigint;
  blockhash: string;
  lastValidBlockHeight: number;
}): Transaction {
  const vault = vaultAddress(input.programId, input.keys.publicKey);
  const message = withdrawMessage({
    action: QV_ACTION_WITHDRAW,
    programId: input.programId,
    vault,
    recipient: input.recipient,
    lamports: input.lamports,
    nonce: input.nonce,
    generation: input.generation,
    expirySlot: input.expirySlot,
  });
  const signature = signMessage(input.keys.secretKey, message);
  if (!verifyMessage(signature, message, input.keys.publicKey)) throw new Error("Post-quantum signature failed its own check");
  return new Transaction({ feePayer: input.feePayer, blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
    .add(withdrawIx(input.programId, vault, input.recipient, input.lamports, input.expirySlot, signature));
}

/**
 * Builds (does not send) a Close signed with the Falcon key: `lamports` (the vault's exact balance) goes to
 * `recipient` and the vault PDA closes. The program refuses if the balance differs from what was signed.
 */
export function buildCloseTx(input: {
  programId: PublicKey;
  feePayer: PublicKey;
  recipient: PublicKey;
  keys: FalconKeys;
  lamports: bigint;
  nonce: bigint;
  generation: bigint;
  expirySlot: bigint;
  blockhash: string;
  lastValidBlockHeight: number;
}): Transaction {
  const vault = vaultAddress(input.programId, input.keys.publicKey);
  const message = closeMessage({
    programId: input.programId,
    vault,
    recipient: input.recipient,
    lamports: input.lamports,
    nonce: input.nonce,
    generation: input.generation,
    expirySlot: input.expirySlot,
  });
  const signature = signMessage(input.keys.secretKey, message);
  if (!verifyMessage(signature, message, input.keys.publicKey)) throw new Error("Post-quantum signature failed its own check");
  return new Transaction({ feePayer: input.feePayer, blockhash: input.blockhash, lastValidBlockHeight: input.lastValidBlockHeight })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
    .add(closeIx(input.programId, vault, input.recipient, input.lamports, input.expirySlot, signature));
}

/** Reads the vault and checks this wallet's Falcon key opened it. Throws (nothing sent) otherwise. */
async function ownVault(conn: VaultConnection, programId: PublicKey, keys: FalconKeys) {
  const address = vaultAddress(programId, keys.publicKey);
  const acct = await conn.getAccountInfo(address, "confirmed");
  const state = acct && acct.owner.equals(programId) ? parseVault(acct.data) : null;
  if (!acct || !state) throw new Error("No vault yet. Move some devnet SOL in first.");
  // Refuse if this device derives a different key than the one the vault was opened with.
  const mine = pubkeyHash(keys.publicKey);
  if (!mine.every((b, i) => b === state.pubkeyHash[i])) throw new Error("This wallet's post-quantum key doesn't match the vault. Nothing was sent.");
  return { acct, state };
}

/**
 * Close: sweeps the whole vault balance plus its rent deposit back to the Devnet wallet and closes the
 * vault PDA. It signs the exact balance it read, so if anything lands in between the close fails on-chain
 * (nothing moves) and can just be retried. Devnet gate runs first, so mainnet refuses before any key is
 * derived or anything is signed.
 */
export async function closeVault(cluster: string, conn: VaultConnection, programId: PublicKey, wallet: Keypair): Promise<string> {
  await gate(cluster, conn);
  const keys = keysForDevnetWallet(wallet);
  const { acct, state } = await ownVault(conn, programId, keys);
  const expirySlot = expirySlotFrom(await conn.getSlot("confirmed"));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = buildCloseTx({
    programId,
    feePayer: wallet.publicKey,
    recipient: wallet.publicKey,
    keys,
    lamports: BigInt(acct.lamports),
    nonce: state.nonce,
    generation: state.generation,
    expirySlot,
    blockhash,
    lastValidBlockHeight,
  });
  tx.sign(wallet);
  return conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
}

export async function withdrawFromVault(cluster: string, conn: VaultConnection, programId: PublicKey, wallet: Keypair, sol: number): Promise<string> {
  await gate(cluster, conn);
  const keys = keysForDevnetWallet(wallet);
  const { acct, state } = await ownVault(conn, programId, keys);
  const lamports = toLamports(sol);
  const rent = await conn.getMinimumBalanceForRentExemption(acct.data.length);
  if (lamports > BigInt(Math.max(0, acct.lamports - rent))) throw new Error("More than the vault can release (it keeps its rent deposit)");
  const expirySlot = expirySlotFrom(await conn.getSlot("confirmed"));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = buildWithdrawTx({
    programId,
    feePayer: wallet.publicKey,
    recipient: wallet.publicKey,
    keys,
    lamports,
    nonce: state.nonce,
    generation: state.generation,
    expirySlot,
    blockhash,
    lastValidBlockHeight,
  });
  tx.sign(wallet);
  return conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
}
