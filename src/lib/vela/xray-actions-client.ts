// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X-ray owner actions in the browser: re-reads each stake account / ticket from the chain, builds the batches,
 * simulates them, then (only after the user confirms) has the connected wallet sign each one. Nothing is signed
 * before the confirm swipe; every batch is rebuilt with a fresh blockhash right before signing and re-checked
 * instruction by instruction (checkActionTx). No server-side keys; the transactions go through /api/rpc like
 * every other mainnet send.
 */
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { summarizeTx, type TxSummary } from "../../../extension/src/shared/summary.ts";
import { base58Encode } from "@/lib/vela/crypto";
import { LAMPORTS } from "@/lib/vela/mainnet-core";
import { awaitWalletSent, landSigned, mainnetConnection, recentPriorityFees, signAndSendVersioned } from "@/lib/vela/mainnet";
import { pickPriorityMicroLamports, sizeComputeUnits } from "@/lib/vela/priority-fee";
import { verifyWalletSigned } from "@/lib/vela/external-incinerator";
import type { ExternalSigner } from "@/lib/vela/external-wallets";
import {
  MARINADE_PROGRAM_ID,
  SYSVAR_CLOCK_ADDRESS,
  XRAY_STAKE_PROGRAM_ID,
  parseClockSysvar,
  parseMarinadeTicketData,
  parseStakeAccountData,
} from "@/lib/vela/xray";
import {
  actionUnitsUpperBound,
  buildActionTx,
  checkActionTx,
  planActionBatches,
  type ActionBudget,
  type XrayAction,
} from "@/lib/vela/xray-actions";

export type ActionSigner = { kind: "session" } | { kind: "external"; signer: ExternalSigner };

export type PreparedActionBatch = { actions: XrayAction[]; summary: TxSummary; budget: ActionBudget };
export type PreparedActions = {
  batches: PreparedActionBatch[];
  excluded: Array<{ action: XrayAction; reason: string }>;
  /** Simulated change of the wallet's SOL across all batches, after network fees. */
  simulatedNetLamports: number;
  networkFeeLamports: number;
  ok: boolean;
};

/**
 * Re-reads stake accounts and tickets right now: an action whose account changed since the scan (no longer
 * inactive, lockup, different authority, already claimed) is dropped, and withdraw amounts use fresh lamports.
 */
async function refreshActions(owner: string, actions: XrayAction[]): Promise<{ fresh: XrayAction[]; excluded: PreparedActions["excluded"] }> {
  const conn = mainnetConnection();
  const excluded: PreparedActions["excluded"] = [];
  const onChain = actions.filter((a) => a.kind !== "revoke");
  if (!onChain.length) return { fresh: actions, excluded };
  // One read per 99 accounts (getMultipleAccounts takes 100 keys), each with the Clock sysvar first.
  const infos: Awaited<ReturnType<typeof conn.getMultipleAccountsInfo>> = [];
  let clockInfo: (typeof infos)[number] = null;
  for (let i = 0; i < onChain.length; i += 99) {
    const part = onChain.slice(i, i + 99);
    const got = await conn.getMultipleAccountsInfo([new PublicKey(SYSVAR_CLOCK_ADDRESS), ...part.map((a) => new PublicKey(a.account))], "confirmed");
    clockInfo ??= got[0] ?? null;
    infos.push(...got.slice(1));
  }
  const clock = clockInfo ? parseClockSysvar(new Uint8Array(clockInfo.data)) : null;
  if (!clock) throw new Error("Couldn't read the chain clock. Nothing was sent.");
  const freshById = new Map<string, XrayAction | null>();
  onChain.forEach((action, i) => {
    const info = infos[i];
    if (!info) {
      freshById.set(action.account, null);
      excluded.push({ action, reason: action.kind === "claim-ticket" ? "Already claimed" : "Already withdrawn" });
      return;
    }
    const data = new Uint8Array(info.data);
    if (action.kind === "withdraw-stake") {
      const row = info.owner.toBase58() === XRAY_STAKE_PROGRAM_ID ? parseStakeAccountData(action.account, data, info.lamports, owner, clock) : null;
      if (!row || !row.withdrawable || row.state !== "inactive" || row.lockup) {
        freshById.set(action.account, null);
        excluded.push({ action, reason: row?.lockup ? "Lockup in force" : "No longer withdrawable" });
        return;
      }
      freshById.set(action.account, { ...action, lamports: info.lamports });
      return;
    }
    if (action.kind === "claim-ticket") {
      const secondsInto = clock.unixTimestamp - clock.epochStartTimestamp;
      const row = info.owner.toBase58() === MARINADE_PROGRAM_ID ? parseMarinadeTicketData(action.account, data, owner, clock.epoch, secondsInto) : null;
      if (!row || !row.claimable) {
        freshById.set(action.account, null);
        excluded.push({ action, reason: row ? "Not ready to claim yet" : "Already claimed" });
        return;
      }
      freshById.set(action.account, { ...action, lamports: row.lamports });
    }
  });
  const fresh = actions.flatMap((a) => {
    if (a.kind === "revoke") return [a];
    const next = freshById.get(a.account);
    return next ? [next] : [];
  });
  return { fresh, excluded };
}

function failReason(summary: TxSummary): string {
  if (summary.simulation.ok) return "Blocked by a safety check";
  const logs = summary.simulation.logs.join(" ");
  if (/TicketNotReady|TicketNotDue|Wait a few hours/i.test(logs)) return "Marinade says it isn't ready yet. Try again in a few hours";
  if (/insufficient/i.test(logs)) return "Stake is still cooling down";
  if (/lockup/i.test(logs)) return "Lockup in force";
  return "Simulation failed";
}

export async function prepareActions(owner: string, actions: XrayAction[]): Promise<PreparedActions> {
  const conn = mainnetConnection();
  const ownerKey = new PublicKey(owner);
  const { fresh, excluded } = await refreshActions(owner, actions);
  if (!fresh.length) return { batches: [], excluded, simulatedNetLamports: 0, networkFeeLamports: 0, ok: false };
  const [{ blockhash, lastValidBlockHeight }, recentFees] = await Promise.all([
    conn.getLatestBlockhash("confirmed"),
    recentPriorityFees([owner, ...fresh.map((a) => a.account)]),
  ]);

  const simulate = async (batch: XrayAction[]) => {
    const upper = actionUnitsUpperBound(batch);
    const simBudget = { units: upper, microLamports: pickPriorityMicroLamports(recentFees, upper) };
    const tx = buildActionTx(ownerKey, batch, blockhash, lastValidBlockHeight, simBudget);
    checkActionTx(tx, ownerKey, batch);
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    const summary = await summarizeTx(conn, bytes, ownerKey, "mainnet");
    const units = sizeComputeUnits(summary.simulation.ok ? summary.simulation.unitsConsumed : null, upper);
    return { summary, budget: { units, microLamports: pickPriorityMicroLamports(recentFees, units) } };
  };
  const passes = (s: TxSummary) => s.simulation.ok && !s.risks.some((r) => r.level === "danger");

  let items = fresh;
  for (let pass = 0; pass < 2; pass++) {
    const plan = planActionBatches(ownerKey, items);
    const results = await Promise.all(plan.map(simulate));
    const failed = plan.filter((_, i) => !passes(results[i]!.summary));
    if (!failed.length || pass === 1) {
      const batches = plan.map((a, i) => ({ actions: a, summary: results[i]!.summary, budget: results[i]!.budget }));
      const ok = batches.length > 0 && batches.every((b) => passes(b.summary));
      const simulatedNetLamports = batches.reduce((s, b) => s + (b.summary.simulation.ok ? Math.round(b.summary.simulation.solDelta * LAMPORTS) : 0), 0);
      const networkFeeLamports = batches.reduce((s, b) => s + (b.summary.simulation.ok ? Math.round(b.summary.simulation.feeSol * LAMPORTS) : 0), 0);
      return { batches, excluded, simulatedNetLamports, networkFeeLamports, ok };
    }
    // Split failing batches one action at a time to find the culprits, then try again without them.
    const bad = new Set<string>();
    for (const batch of failed) {
      for (const action of batch) {
        const r = await simulate([action]);
        if (!passes(r.summary)) {
          bad.add(action.account);
          excluded.push({ action, reason: failReason(r.summary) });
        }
      }
    }
    items = items.filter((a) => !bad.has(a.account));
    if (!items.length) return { batches: [], excluded, simulatedNetLamports: 0, networkFeeLamports: 0, ok: false };
  }
  throw new Error("unreachable");
}

/**
 * Sends each reviewed batch in order with the connected wallet. Per batch: fresh blockhash, rebuilt with the
 * reviewed budget, re-checked, signed, landed. Stops at the first failure.
 */
export async function sendActions(
  owner: string,
  prepared: PreparedActions,
  signer: ActionSigner,
  onProgress: (index: number, state: { sig?: string; done?: boolean; error?: string }) => void,
): Promise<string[]> {
  const conn = mainnetConnection();
  const ownerKey = new PublicKey(owner);
  const sigs: string[] = [];
  for (let i = 0; i < prepared.batches.length; i++) {
    const { actions, budget } = prepared.batches[i]!;
    try {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const legacy = buildActionTx(ownerKey, actions, blockhash, lastValidBlockHeight, budget);
      checkActionTx(legacy, ownerKey, actions);
      const vtx = new VersionedTransaction(legacy.compileMessage());
      let sig: string;
      if (signer.kind === "session") {
        sig = await signAndSendVersioned(vtx, lastValidBlockHeight, () => checkActionTx(legacy, ownerKey, actions), (s) => onProgress(i, { sig: s }));
      } else if (signer.signer.signTransaction) {
        const built = { legacy, tx: vtx, wire: vtx.serialize() };
        const signed = await signer.signer.signTransaction(built.wire);
        const tx = verifyWalletSigned(signed, built, owner);
        sig = await landSigned(tx.serialize(), lastValidBlockHeight, (s) => onProgress(i, { sig: s }));
      } else if (signer.signer.signAndSend) {
        const raw = await signer.signer.signAndSend(vtx.serialize());
        sig = await awaitWalletSent(base58Encode(raw), lastValidBlockHeight, (s) => onProgress(i, { sig: s }));
      } else {
        throw new Error("This wallet can't sign Solana transactions here. Nothing was sent.");
      }
      sigs.push(sig);
      onProgress(i, { sig, done: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      onProgress(i, { error: /reject|denied|declin|cancel/i.test(msg) ? "You declined in your wallet. Nothing was sent" : msg.replace(/\.$/, "") });
      throw e;
    }
  }
  return sigs;
}
