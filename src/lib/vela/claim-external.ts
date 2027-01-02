// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Exact verification of a funding tx signed by an outside wallet, before SolPortal lands it. */
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { checkFundInstructions, type FundPlan } from "@/lib/vela/claim-link";
import type { PriceQuote } from "@/lib/vela/send-contract";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export function verifyExternalFundSigned(signed: Uint8Array, plan: FundPlan, solPriceUsd: number | null, expectedBlockhash: string, mainnetEnabled?: boolean, partnerWallets?: Readonly<Record<string, string>>, coin?: { quotes: [PriceQuote | null, PriceQuote | null]; nowMs?: number }): VersionedTransaction {
  let tx: VersionedTransaction;
  try { tx = VersionedTransaction.deserialize(signed); } catch { throw new Error("Your wallet returned something that isn't a transaction. Nothing was sent."); }
  const from = new PublicKey(plan.from);
  if (!tx.message.staticAccountKeys[0]?.equals(from)) throw new Error("Your wallet changed who pays for this transaction. Nothing was sent.");
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("Your wallet added another signer. Nothing was sent.");
  if (tx.message.recentBlockhash !== expectedBlockhash) throw new Error("Your wallet changed the transaction blockhash. Nothing was sent.");
  if (tx.message.addressTableLookups.length) throw new Error("Your wallet changed the transaction in a way SolPortal can't check. Nothing was sent.");
  const sig = tx.signatures[0];
  if (!sig || sig.every((b)=>b===0) || !ed25519.verify(sig, tx.message.serialize(), from.toBytes())) throw new Error("Your wallet didn't sign this transaction. Nothing was sent.");
  const ixs = TransactionMessage.decompile(tx.message).instructions.filter((ix)=>ix.programId.toBase58()!==LIGHTHOUSE);
  checkFundInstructions(ixs, plan, solPriceUsd, mainnetEnabled, partnerWallets, coin);
  return tx;
}

/** signAndSend fallback: funded only when amount AND SOL reserve/rent are present. */
export function externalFunded(holdings: { lamports: number; usdcRaw: bigint; bonkRaw?: bigint; pumpRaw?: bigint }, plan: FundPlan): boolean {
  if (holdings.lamports < plan.lamports) return false;
  if (plan.token === "SOL") return true;
  const raw = plan.token === "BONK" ? (holdings.bonkRaw ?? 0n) : plan.token === "PUMP" ? (holdings.pumpRaw ?? 0n) : holdings.usdcRaw;
  return raw >= plan.amountRaw;
}

/**
 * signAndSend acceptance gate: the wallet already broadcast, so before the link is
 * marked sealed the confirmed transaction itself must pass the same exact guard —
 * fee payer is the reviewed sender, one signer, no address-table lookups, and every
 * instruction (claim leg + 0.5% fee leg) exactly as reviewed. Holdings alone never accept.
 */
export function verifyFundedTxMessage(message: VersionedTransaction["message"], plan: FundPlan, solPriceUsd: number | null, mainnetEnabled?: boolean, partnerWallets?: Readonly<Record<string, string>>, coin?: { quotes: [PriceQuote | null, PriceQuote | null]; nowMs?: number }): void {
  const from = new PublicKey(plan.from);
  if (!message.staticAccountKeys[0]?.equals(from)) throw new Error("Funding couldn't be verified. Your saved link is kept below — check its status before sending it.");
  if (message.header.numRequiredSignatures !== 1) throw new Error("Funding couldn't be verified. Your saved link is kept below — check its status before sending it.");
  if (message.addressTableLookups.length) throw new Error("Funding couldn't be verified. Your saved link is kept below — check its status before sending it.");
  const ixs = TransactionMessage.decompile(message).instructions.filter((ix) => ix.programId.toBase58() !== LIGHTHOUSE);
  try { checkFundInstructions(ixs, plan, solPriceUsd, mainnetEnabled, partnerWallets, coin); }
  catch { throw new Error("Funding couldn't be verified. Your saved link is kept below — check its status before sending it."); }
}

/** Direct-pay: exact verification of a plain SOL transfer signed by an outside wallet. */
export function verifyExternalTransferSigned(signed: Uint8Array, want: { from: string; to: string; lamports: number }, expectedBlockhash: string): VersionedTransaction {
  let tx: VersionedTransaction;
  try { tx = VersionedTransaction.deserialize(signed); } catch { throw new Error("Your wallet returned something that isn't a transaction. Nothing was sent."); }
  verifyTransferMessage(tx.message, want, expectedBlockhash);
  const from = new PublicKey(want.from);
  const sig = tx.signatures[0];
  if (!sig || sig.every((b) => b === 0) || !ed25519.verify(sig, tx.message.serialize(), from.toBytes())) throw new Error("Your wallet didn't sign this transaction. Nothing was sent.");
  return tx;
}
export function verifyTransferMessage(message: VersionedTransaction["message"], want: { from: string; to: string; lamports: number }, expectedBlockhash?: string): void {
  const from = new PublicKey(want.from); const to = new PublicKey(want.to);
  if (!message.staticAccountKeys[0]?.equals(from)) throw new Error("Your wallet changed who pays. Nothing was sent.");
  if (message.header.numRequiredSignatures !== 1) throw new Error("Your wallet added another signer. Nothing was sent.");
  if (expectedBlockhash && message.recentBlockhash !== expectedBlockhash) throw new Error("Your wallet changed the transaction. Nothing was sent.");
  if (message.addressTableLookups.length) throw new Error("Your wallet changed the transaction in a way SolPortal can't check. Nothing was sent.");
  const ixs = TransactionMessage.decompile(message).instructions.filter((ix) => ix.programId.toBase58() !== LIGHTHOUSE);
  assertPriorityWithinCap(readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data }))), SEND_PRIORITY_MAX_LAMPORTS);
  let transfers = 0;
  for (const ix of ixs) {
    if (ix.programId.equals(ComputeBudgetProgram.programId) && (ix.data[0] === 2 || ix.data[0] === 3)) continue;
    if (!ix.programId.equals(SystemProgram.programId) || ix.data.length < 12 || ix.data.readUInt32LE(0) !== 2) throw new Error("Only the reviewed SOL payment is allowed. Nothing was sent.");
    if (!ix.keys[0]?.pubkey.equals(from) || !ix.keys[1]?.pubkey.equals(to) || Number(ix.data.readBigUInt64LE(4)) !== want.lamports) throw new Error("Your wallet changed the payment. Nothing was sent.");
    transfers++;
  }
  if (transfers !== 1) throw new Error("Only the reviewed SOL payment is allowed. Nothing was sent.");
}
