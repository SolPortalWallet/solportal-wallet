// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * One-time Incinerator for an outside wallet (Phantom, Solflare, Backpack, any Wallet Standard
 * wallet). Same burn + close transactions and same 2% fee as the Mainnet Incinerator
 * (mainnet-incinerator-client.ts), built for a public key SolPortal holds no key for.
 *
 * SolPortal builds each batch unsigned, checks it instruction by instruction, hands the bytes to
 * the wallet, then checks what comes back before sending it through /api/rpc:
 * - the fee payer and only signer is the connected account, and its signature is valid;
 * - if the wallet changed the message (Phantom may add Lighthouse assertions or its own priority
 *   fee), every original burn, close and fee transfer is still there unchanged, and anything new
 *   is only a compute budget setting (capped) or a Lighthouse assertion. Anything else is refused.
 *
 * Pure: no network, no window. Tests use an external public key, never a keypair.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  buildBatchTx,
  checkBatchTx,
  type BatchBudget,
} from "@/lib/vela/mainnet-incinerator-client";
import type { BatchPlan } from "@/lib/vela/mainnet-incinerator";
import {
  assertPriorityWithinCap,
  readComputeBudget,
  SWAP_PRIORITY_GUARD_LAMPORTS,
} from "@/lib/vela/priority-fee";

/** Lighthouse assertion program (github.com/Jac0xb/lighthouse). Phantom may append its checks. */
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
/** A wallet may raise the priority fee it pays; never past the Swap guard (0.000201 SOL). */
export const WALLET_PRIORITY_MAX_LAMPORTS = SWAP_PRIORITY_GUARD_LAMPORTS;

export type ExternalBatch = { legacy: Transaction; tx: VersionedTransaction; wire: Uint8Array };

/** Builds and checks one batch for `owner` (a connected wallet's public key). Unsigned. */
export function buildExternalBatch(
  owner: string,
  plan: BatchPlan,
  feeWallet: string,
  blockhash: string,
  lastValidBlockHeight: number,
  budget?: BatchBudget,
): ExternalBatch {
  const ownerKey = new PublicKey(owner);
  const legacy = buildBatchTx(ownerKey, plan, feeWallet, blockhash, lastValidBlockHeight, budget);
  checkBatchTx(legacy, ownerKey, plan, feeWallet);
  const tx = new VersionedTransaction(legacy.compileMessage());
  return { legacy, tx, wire: tx.serialize() };
}

function sameIx(a: TransactionInstruction, b: TransactionInstruction): boolean {
  if (!a.programId.equals(b.programId) || a.keys.length !== b.keys.length) return false;
  if (!bytesEqual(a.data, b.data)) return false;
  return a.keys.every((k, i) => k.pubkey.equals(b.keys[i]!.pubkey));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const COMPUTE = ComputeBudgetProgram.programId.toBase58();

/**
 * Checks the transaction a wallet signed against the batch SolPortal built. Returns the signed
 * transaction, ready to send. Throws (nothing is sent) on anything unexpected.
 */
export function verifyWalletSigned(
  signed: Uint8Array,
  built: ExternalBatch,
  owner: string,
): VersionedTransaction {
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(signed);
  } catch {
    throw new Error("Your wallet returned something that isn't a transaction. Nothing was sent.");
  }
  const ownerKey = new PublicKey(owner);
  const msg = tx.message;
  if (!msg.staticAccountKeys[0]?.equals(ownerKey))
    throw new Error("Your wallet changed who pays for this transaction. Nothing was sent.");
  if (msg.header.numRequiredSignatures !== 1)
    throw new Error("Your wallet added another signer. Nothing was sent.");
  const sig = tx.signatures[0];
  const msgBytes = msg.serialize();
  if (!sig || sig.every((b) => b === 0) || !ed25519.verify(sig, msgBytes, ownerKey.toBytes())) {
    throw new Error("Your wallet didn't sign this transaction. Nothing was sent.");
  }
  if (bytesEqual(msgBytes, built.tx.message.serialize())) return tx;

  // The wallet changed the message. Allow only additions that can't move funds.
  if (msg.addressTableLookups.length)
    throw new Error(
      "Your wallet changed the transaction in a way SolPortal can't check. Nothing was sent.",
    );
  const ixs = TransactionMessage.decompile(msg).instructions;
  const wanted = built.legacy.instructions.filter((ix) => ix.programId.toBase58() !== COMPUTE);
  const unmatched = [...wanted];
  for (const ix of ixs) {
    const pid = ix.programId.toBase58();
    const i = unmatched.findIndex((w) => sameIx(w, ix));
    if (i >= 0) {
      unmatched.splice(i, 1);
      continue;
    }
    if (pid === COMPUTE || pid === LIGHTHOUSE_PROGRAM) continue;
    throw new Error("Your wallet added an unexpected instruction. Nothing was sent.");
  }
  if (unmatched.length)
    throw new Error("Your wallet removed part of the transaction. Nothing was sent.");
  assertPriorityWithinCap(
    readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data }))),
    WALLET_PRIORITY_MAX_LAMPORTS,
  );
  return tx;
}
