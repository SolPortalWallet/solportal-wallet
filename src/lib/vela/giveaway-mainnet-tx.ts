// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet funding transaction, client side. The sender
 * signs exactly one plain SOL transfer (prize + pinned payout reserve)
 * to the server-created envelope, fee 0, no third leg. The guard
 * re-checks the exact instructions before the wallet signs; the server
 * re-verifies the landed transaction before entries open.
 */
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";

export type GiveawayFundingPlan = {
  sender: string;
  envelope: string;
  transferLamports: number;
};

export function buildGiveawayFundingTx(
  plan: GiveawayFundingPlan,
  priority: { units: number; microLamports: number },
  blockhash: string,
  lastValidBlockHeight: number,
): Transaction {
  const tx = new Transaction({
    feePayer: new PublicKey(plan.sender),
    blockhash,
    lastValidBlockHeight,
  });
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: priority.units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority.microLamports }),
    SystemProgram.transfer({
      fromPubkey: new PublicKey(plan.sender),
      toPubkey: new PublicKey(plan.envelope),
      lamports: plan.transferLamports,
    }),
  );
  return tx;
}

/** Throws unless instructions are bounded compute budget + exactly the planned transfer. */
export function checkGiveawayFundingInstructions(
  instructions: TransactionInstruction[],
  plan: GiveawayFundingPlan,
): void {
  const cb = readComputeBudget(
    instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })),
  );
  assertPriorityWithinCap(cb, SEND_PRIORITY_MAX_LAMPORTS);
  let transfers = 0;
  for (const ix of instructions) {
    if (ix.programId.equals(ComputeBudgetProgram.programId) && (ix.data[0] === 2 || ix.data[0] === 3)) continue;
    if (!ix.programId.equals(SystemProgram.programId) || ix.data.length !== 12 || ix.data.readUInt32LE(0) !== 2) {
      throw new Error("Only the exact giveaway transfer can be signed. Nothing was sent.");
    }
    const lamports = Number(ix.data.readBigUInt64LE(4));
    const [from, to] = ix.keys;
    if (
      !from?.pubkey.equals(new PublicKey(plan.sender)) ||
      !to?.pubkey.equals(new PublicKey(plan.envelope)) ||
      lamports !== plan.transferLamports
    ) {
      throw new Error("Giveaway transfer does not match the review. Nothing was sent.");
    }
    transfers++;
  }
  if (transfers !== 1) throw new Error("Only the exact giveaway transfer can be signed. Nothing was sent.");
}
