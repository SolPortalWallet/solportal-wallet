// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X-ray owner actions: Revoke approvals, Withdraw forgotten stake, Claim Marinade unstake tickets.
 *
 * Pure transaction building and checking (no network, no window, no keys). The public X-ray API stays read-only;
 * these transactions are built in the browser for the connected wallet, simulated, and signed only by that wallet.
 *
 * Hard rules (enforced by the builders AND by checkActionTx before anything is signed):
 * - NEVER a Stake Deactivate (or any Stake instruction other than Withdraw). Active, activating and
 *   deactivating stake is info only. Withdraw is offered only for inactive stake with no lockup in force,
 *   where the connected wallet is the withdraw authority, and its SOL goes to that wallet only.
 * - Revoke only clears a token account's delegate (SPL Token / Token-2022 instruction 5). It never transfers,
 *   burns or closes. Token-2022 permanent delegates (an issuer power on the mint) can't be revoked by a holder,
 *   so they never get an action.
 * - Marinade claim pays the ticket to its beneficiary, which must be the connected wallet.
 * - Every action is available only when the connected wallet IS the scanned address.
 */
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_STAKE_HISTORY_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";
import { MARINADE_PROGRAM_ID, MARINADE_STATE_ADDRESS, XRAY_STAKE_PROGRAM_ID } from "@/lib/vela/xray";
import { tokenProgramId, type XrayAction } from "@/lib/vela/xray-action-rules";

export * from "@/lib/vela/xray-action-rules";

import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "@/lib/vela/xray-action-rules";
const COMPUTE = ComputeBudgetProgram.programId.toBase58();
const SYSTEM = SystemProgram.programId.toBase58();

/** SPL Token / Token-2022 `Revoke` instruction tag. */
export const TOKEN_REVOKE_TAG = 5;
/** Stake program instruction tags. Only Withdraw (4) is ever built; Deactivate (5) is listed so checks can refuse it. */
export const STAKE_WITHDRAW_TAG = 4;
export const STAKE_DEACTIVATE_TAG = 5;
/** sha256("global:claim")[0..8]: Anchor discriminator of Marinade's `claim` (no args). */
export const MARINADE_CLAIM_DISCRIMINATOR = Uint8Array.from([62, 198, 214, 193, 213, 159, 108, 210]);
/** Marinade State::RESERVE_SEED. */
const MARINADE_RESERVE_SEED = new TextEncoder().encode("reserve");

/** Solana's packet limit for one transaction. */
export const ACTION_TX_MAX_BYTES = 1232;
/** Readability and compute cap per transaction even when bytes allow more. */
export const MAX_ACTIONS_PER_TX = 8;

export function marinadeReservePda(): PublicKey {
  const state = new PublicKey(MARINADE_STATE_ADDRESS);
  return PublicKey.findProgramAddressSync([state.toBytes(), MARINADE_RESERVE_SEED], new PublicKey(MARINADE_PROGRAM_ID))[0];
}

/** Token `Revoke`: [account (writable), owner (signer)], data [5]. Clears the delegate only. */
export function buildRevokeInstruction(account: string, owner: PublicKey, program: "token" | "token-2022"): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(tokenProgramId(program)),
    keys: [
      { pubkey: new PublicKey(account), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([TOKEN_REVOKE_TAG]),
  });
}

/**
 * Stake `Withdraw(lamports)`: [stake (w), recipient (w), clock, stake history, withdraw authority (signer)].
 * Recipient and authority are both the owner wallet. No lockup custodian is ever passed.
 */
export function buildWithdrawStakeInstruction(stakeAccount: string, owner: PublicKey, lamports: number): TransactionInstruction {
  if (!Number.isSafeInteger(lamports) || lamports <= 0) throw new Error("Nothing to withdraw from this stake account.");
  const data = Buffer.alloc(12);
  data.writeUInt32LE(STAKE_WITHDRAW_TAG, 0);
  data.writeBigUInt64LE(BigInt(lamports), 4);
  return new TransactionInstruction({
    programId: new PublicKey(XRAY_STAKE_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(stakeAccount), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/** Marinade `claim`: [state (w), reserve_pda (w), ticket (w), transfer_sol_to (w), clock, system_program]. */
export function buildMarinadeClaimInstruction(ticket: string, owner: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MARINADE_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(MARINADE_STATE_ADDRESS), isSigner: false, isWritable: true },
      { pubkey: marinadeReservePda(), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(ticket), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(MARINADE_CLAIM_DISCRIMINATOR),
  });
}

export function buildActionInstruction(action: XrayAction, owner: PublicKey): TransactionInstruction {
  switch (action.kind) {
    case "revoke":
      return buildRevokeInstruction(action.account, owner, action.program);
    case "withdraw-stake":
      return buildWithdrawStakeInstruction(action.account, owner, action.lamports);
    case "claim-ticket":
      return buildMarinadeClaimInstruction(action.account, owner);
  }
}

export type ActionBudget = { units: number; microLamports: number };

/** Upper bound for simulation and when simulation can't size the batch. */
export function actionUnitsUpperBound(actions: XrayAction[]): number {
  return actions.reduce((sum, a) => sum + (a.kind === "claim-ticket" ? 60_000 : 10_000), 5_000);
}

export function buildActionTx(
  owner: PublicKey,
  actions: XrayAction[],
  blockhash: string,
  lastValidBlockHeight: number,
  budget: ActionBudget = { units: actionUnitsUpperBound(actions), microLamports: 10_000 },
): Transaction {
  const tx = new Transaction({ feePayer: owner, blockhash, lastValidBlockHeight });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: budget.units }));
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: budget.microLamports }));
  for (const action of actions) tx.add(buildActionInstruction(action, owner));
  return tx;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Instruction-level check of an action transaction about to be signed. Throws (nothing is sent) on anything
 * that isn't exactly a compute budget setting, a Revoke, a Stake Withdraw to the owner, or a Marinade claim to the
 * owner, for the accounts in `actions`.
 */
export function checkActionTx(tx: Pick<Transaction, "instructions" | "feePayer">, owner: PublicKey, actions: XrayAction[]): void {
  if (!tx.feePayer?.equals(owner)) throw new Error("This wallet isn't the fee payer. Nothing was sent.");
  assertPriorityWithinCap(readComputeBudget(tx.instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data }))), SEND_PRIORITY_MAX_LAMPORTS);
  const byAccount = new Map(actions.map((a) => [a.account, a]));
  const seen = new Set<string>();
  for (const ix of tx.instructions) {
    const pid = ix.programId.toBase58();
    if (pid === COMPUTE) continue;
    const target = ix.keys[0]?.pubkey.toBase58() ?? "";
    if (pid === XRAY_STAKE_PROGRAM_ID) {
      const tag = ix.data.length >= 4 ? new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getUint32(0, true) : -1;
      if (tag === STAKE_DEACTIVATE_TAG) throw new Error("SolPortal never deactivates stake. Nothing was sent.");
      if (tag !== STAKE_WITHDRAW_TAG || ix.data.length !== 12) throw new Error("Unexpected stake instruction. Nothing was sent.");
      const action = byAccount.get(target);
      if (action?.kind !== "withdraw-stake") throw new Error("Unexpected stake account. Nothing was sent.");
      const lamports = Number(new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getBigUint64(4, true));
      if (lamports !== action.lamports) throw new Error("Withdraw amount doesn't match the review. Nothing was sent.");
      if (ix.keys.length !== 5) throw new Error("Unexpected stake withdraw accounts. Nothing was sent.");
      if (!ix.keys[1]!.pubkey.equals(owner)) throw new Error("Stake would go elsewhere. Nothing was sent.");
      if (!ix.keys[4]!.pubkey.equals(owner)) throw new Error("Unexpected withdraw authority. Nothing was sent.");
      seen.add(target);
      continue;
    }
    if (pid === TOKEN_PROGRAM || pid === TOKEN_2022_PROGRAM) {
      if (!sameBytes(ix.data, Uint8Array.from([TOKEN_REVOKE_TAG]))) throw new Error("Unexpected token instruction. Nothing was sent.");
      const action = byAccount.get(target);
      if (action?.kind !== "revoke" || tokenProgramId(action.program) !== pid) throw new Error("Unexpected token account. Nothing was sent.");
      if (ix.keys.length !== 2 || !ix.keys[1]!.pubkey.equals(owner)) throw new Error("Unexpected token account owner. Nothing was sent.");
      seen.add(target);
      continue;
    }
    if (pid === MARINADE_PROGRAM_ID) {
      if (!sameBytes(ix.data, MARINADE_CLAIM_DISCRIMINATOR)) throw new Error("Unexpected Marinade instruction. Nothing was sent.");
      const ticket = ix.keys[2]?.pubkey.toBase58() ?? "";
      const action = byAccount.get(ticket);
      if (action?.kind !== "claim-ticket") throw new Error("Unexpected Marinade ticket. Nothing was sent.");
      if (ix.keys.length !== 6) throw new Error("Unexpected Marinade claim accounts. Nothing was sent.");
      if (!ix.keys[0]!.pubkey.equals(new PublicKey(MARINADE_STATE_ADDRESS)) || !ix.keys[1]!.pubkey.equals(marinadeReservePda())) {
        throw new Error("Unexpected Marinade state. Nothing was sent.");
      }
      if (!ix.keys[3]!.pubkey.equals(owner)) throw new Error("Claim would go elsewhere. Nothing was sent.");
      if (!ix.keys[5]!.pubkey.equals(SystemProgram.programId)) throw new Error("Unexpected Marinade claim accounts. Nothing was sent.");
      seen.add(ticket);
      continue;
    }
    if (pid === SYSTEM) throw new Error("Unexpected SOL transfer. Nothing was sent.");
    throw new Error("Unexpected program in this transaction. Nothing was sent.");
  }
  if (seen.size !== actions.length) throw new Error("Transaction doesn't match the review. Nothing was sent.");
}

const SIZE_PROBE_BLOCKHASH = "11111111111111111111111111111111";

/** Serialized size of the legacy message plus one signature. */
export function actionTxBytes(owner: PublicKey, actions: XrayAction[]): number {
  const tx = buildActionTx(owner, actions, SIZE_PROBE_BLOCKHASH, 0);
  return 1 + 64 + tx.compileMessage().serialize().length;
}

/** Greedy packing that never crosses the byte limit or MAX_ACTIONS_PER_TX. Keeps the given order. */
export function planActionBatches(owner: PublicKey, actions: XrayAction[], maxBytes = ACTION_TX_MAX_BYTES - 16, maxItems = MAX_ACTIONS_PER_TX): XrayAction[][] {
  const batches: XrayAction[][] = [];
  let cur: XrayAction[] = [];
  for (const action of actions) {
    const next = [...cur, action];
    if (cur.length && (next.length > maxItems || actionTxBytes(owner, next) > maxBytes)) {
      batches.push(cur);
      cur = [action];
    } else {
      cur = next;
    }
  }
  if (cur.length) batches.push(cur);
  return batches;
}
