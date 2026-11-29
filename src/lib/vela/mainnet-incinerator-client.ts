/**
 * Builds, simulates and sends Mainnet Incinerator transactions (burn + close, 5% fee to the fee
 * wallet in the same transaction). Nothing is signed until the user swipes; each batch is
 * rebuilt with a fresh blockhash right before signing and re-checked instruction by instruction.
 */
import { ComputeBudgetProgram, PublicKey, SystemInstruction, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";
import { createBurnCheckedInstruction, createCloseAccountInstruction } from "@solana/spl-token";
import { summarizeTx, type TxSummary } from "../../../extension/src/shared/summary.ts";
import { LAMPORTS } from "@/lib/vela/mainnet-core";
import { mainnetConnection, signAndSendVersioned } from "@/lib/vela/mainnet";
import { planIncineration, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type BatchPlan, type BurnItem } from "@/lib/vela/mainnet-incinerator";

const PRICE_MICRO_LAMPORTS = 20_000;
const ALLOWED_PROGRAMS = new Set([ComputeBudgetProgram.programId.toBase58(), SystemProgram.programId.toBase58(), TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);

export function buildBatchTx(owner: PublicKey, batch: BatchPlan, feeWallet: string, blockhash: string, lastValidBlockHeight: number): Transaction {
  const tx = new Transaction({ feePayer: owner, blockhash, lastValidBlockHeight });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 5_000 + batch.items.length * 15_000 }));
  tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRICE_MICRO_LAMPORTS }));
  for (const item of batch.items) {
    const program = new PublicKey(item.programId);
    const account = new PublicKey(item.account);
    if (item.amountRaw !== "0") {
      tx.add(createBurnCheckedInstruction(account, new PublicKey(item.mint), owner, BigInt(item.amountRaw), item.decimals, [], program));
    }
    tx.add(createCloseAccountInstruction(account, owner, owner, [], program));
  }
  if (batch.feeLamports > 0) tx.add(SystemProgram.transfer({ fromPubkey: owner, toPubkey: new PublicKey(feeWallet), lamports: batch.feeLamports }));
  return tx;
}

function wire(tx: Transaction): Uint8Array {
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

export type PreparedBatch = { plan: BatchPlan; summary: TxSummary; bytes: number };
export type PreparedIncineration = {
  batches: PreparedBatch[];
  excluded: Array<{ item: BurnItem; reason: string }>;
  reclaimLamports: number;
  feeLamports: number;
  /** Simulated change of the wallet's SOL across all batches, after network fees. */
  simulatedNetLamports: number;
  networkFeeLamports: number;
  ok: boolean;
};

function failReason(summary: TxSummary): string {
  if (summary.simulation.ok) return "";
  const logs = summary.simulation.logs.join(" ");
  if (/withheld/i.test(logs)) return "Token-2022 account holds withheld transfer fees and can't close";
  if (/frozen/i.test(logs)) return "Account is frozen by its issuer";
  if (/non-native account can only be closed if its balance is zero|NonNativeHasBalance/i.test(logs)) return "Balance changed since the scan";
  return "Simulation failed for this account";
}

export async function prepareIncineration(owner: string, selected: BurnItem[], feeBps: number, feeWallet: string): Promise<PreparedIncineration> {
  const conn = mainnetConnection();
  const ownerKey = new PublicKey(owner);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const excluded: PreparedIncineration["excluded"] = [];
  let items = selected;

  const simulate = async (plan: BatchPlan) => {
    const bytes = wire(buildBatchTx(ownerKey, plan, feeWallet, blockhash, lastValidBlockHeight));
    return { summary: await summarizeTx(conn, bytes, ownerKey, "mainnet"), bytes: bytes.length };
  };

  // Pass 1: simulate each batch. A failing batch is split item by item to find the culprits.
  for (let pass = 0; pass < 2; pass++) {
    const plan = planIncineration(items, feeBps);
    const results = await Promise.all(plan.batches.map(simulate));
    const failed = plan.batches.filter((_, i) => !results[i]!.summary.simulation.ok);
    if (!failed.length || pass === 1) {
      const batches = plan.batches.map((p, i) => ({ plan: p, summary: results[i]!.summary, bytes: results[i]!.bytes }));
      const ok = batches.length > 0 && batches.every((b) => b.summary.simulation.ok);
      const simulatedNetLamports = batches.reduce((s, b) => s + (b.summary.simulation.ok ? Math.round(b.summary.simulation.solDelta * LAMPORTS) : 0), 0);
      const networkFeeLamports = batches.reduce((s, b) => s + (b.summary.simulation.ok ? Math.round(b.summary.simulation.feeSol * LAMPORTS) : 0), 0);
      return { batches, excluded, reclaimLamports: plan.reclaimLamports, feeLamports: plan.feeLamports, simulatedNetLamports, networkFeeLamports, ok };
    }
    const bad = new Set<string>();
    for (const batch of failed) {
      for (const item of batch.items) {
        const single = planIncineration([item], feeBps).batches[0]!;
        const r = await simulate(single);
        if (!r.summary.simulation.ok) {
          bad.add(item.account);
          excluded.push({ item, reason: failReason(r.summary) });
        }
      }
    }
    items = items.filter((i) => !bad.has(i.account));
    if (!items.length) return { batches: [], excluded, reclaimLamports: 0, feeLamports: 0, simulatedNetLamports: 0, networkFeeLamports: 0, ok: false };
  }
  throw new Error("unreachable");
}

/** Instruction-level check of a batch about to be signed. Throws on anything unexpected. */
export function checkBatchTx(tx: Transaction, owner: PublicKey, plan: BatchPlan, feeWallet: string): void {
  const accounts = new Set(plan.items.map((i) => i.account));
  let feeSeen = 0;
  for (const ix of tx.instructions) {
    const pid = ix.programId.toBase58();
    if (!ALLOWED_PROGRAMS.has(pid)) throw new Error("Unexpected program in the incinerator transaction. Nothing was sent.");
    if (pid === SystemProgram.programId.toBase58()) {
      const t = SystemInstruction.decodeTransfer(ix);
      if (!t.toPubkey.equals(new PublicKey(feeWallet)) || Number(t.lamports) > plan.feeLamports) throw new Error("Unexpected SOL transfer. Nothing was sent.");
      feeSeen += Number(t.lamports);
    } else if (pid === TOKEN_PROGRAM || pid === TOKEN_2022_PROGRAM) {
      const target = ix.keys[0]?.pubkey.toBase58() ?? "";
      if (!accounts.has(target)) throw new Error("Unexpected token account. Nothing was sent.");
      // closeAccount (9): destination (keys[1]) must be this wallet.
      if (ix.data[0] === 9 && !ix.keys[1]?.pubkey.equals(owner)) throw new Error("Rent would go elsewhere. Nothing was sent.");
    }
  }
  if (feeSeen !== plan.feeLamports) throw new Error("Fee doesn't match the plan. Nothing was sent.");
}

/** Sends each batch in order (fresh blockhash, re-checked, signed in memory). Stops at the first failure. */
export async function sendIncineration(
  owner: string,
  prepared: PreparedIncineration,
  feeWallet: string,
  onProgress: (index: number, state: { sig?: string; done?: boolean; error?: string }) => void,
): Promise<string[]> {
  const conn = mainnetConnection();
  const ownerKey = new PublicKey(owner);
  const sigs: string[] = [];
  for (let i = 0; i < prepared.batches.length; i++) {
    const plan = prepared.batches[i]!.plan;
    try {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const tx = buildBatchTx(ownerKey, plan, feeWallet, blockhash, lastValidBlockHeight);
      checkBatchTx(tx, ownerKey, plan, feeWallet);
      const vtx = new VersionedTransaction(tx.compileMessage());
      const sig = await signAndSendVersioned(vtx, lastValidBlockHeight, () => checkBatchTx(tx, ownerKey, plan, feeWallet), (s) => onProgress(i, { sig: s }));
      sigs.push(sig);
      onProgress(i, { sig, done: true });
    } catch (e) {
      onProgress(i, { error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }
  return sigs;
}
