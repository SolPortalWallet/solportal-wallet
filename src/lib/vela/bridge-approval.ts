// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit Medium 1 (web bridge): the in-app browser's approval rules, kept free of React so they can
 * be tested on their own. Mirrors the extension (extension/src/shared/approval-lifecycle.ts):
 *  - a request expires APPROVAL_TTL_MS after it arrived and can no longer be approved;
 *  - a request is claimed once, so a double tap can never sign it twice;
 *  - the preview on screen is never trusted at signing time: each transaction is simulated and
 *    checked against the beta cap again right before signing.
 */
import { betaCheck, MAINNET_DAPP_CAP_SOL, OVER_CAP_MESSAGE } from "../../../extension/src/shared/networks.ts";
import type { TxSummary } from "../../../extension/src/shared/summary.ts";
import type { TokenOutflow } from "../../../extension/src/shared/token-value.ts";
import { APPROVAL_EXPIRED_MESSAGE, APPROVAL_TTL_MS, approvalExpired } from "../../../extension/src/shared/approval-lifecycle.ts";
import type { BridgeError } from "./bridge";

export { APPROVAL_EXPIRED_MESSAGE, APPROVAL_TTL_MS, approvalExpired };

export const ERR_EXPIRED: BridgeError = { code: 4001, message: APPROVAL_EXPIRED_MESSAGE };
export const APPROVAL_CHANGED_MESSAGE = "This transaction changed since you reviewed it, so nothing was signed. Check it again before approving.";

export type CapVerdict = {
  outSol: number;
  overCap: boolean;
  blockedReason: string | null;
  needsAck: boolean;
  /** Part of needsAck: a transaction calls programs SolPortal doesn't know (audit Dec 11). */
  unknownPrograms: boolean;
  notSigner: boolean;
  simFailed: boolean;
};

/** The beta-cap verdict for a set of transactions (the same check the approval sheet shows). */
export function capVerdict(summaries: TxSummary[], tokens: (TokenOutflow | undefined)[] = [], opts: { signOnly?: boolean } = {}): CapVerdict {
  const caps = summaries.map((s, i) =>
    betaCheck(
      {
        batchSize: summaries.length,
        signOnly: opts.signOnly,
        signerIsFeePayer: s.signerIsFeePayer,
        decodedOutSol: s.decodedOutSol,
        onlyDecodedTransfers: s.onlyDecodedTransfers,
        risks: s.risks,
        computeBudget: s.computeBudget,
        numSignatures: s.numSignatures,
        watchIncomplete: s.watchIncomplete,
        programs: s.programs,
        simulation: s.simulation.ok ? { ok: true, solDelta: s.simulation.solDelta, feeSol: s.simulation.feeSol, stakeOutSol: s.simulation.stakeOutSol } : { ok: false },
      },
      "mainnet",
      tokens[i],
    ),
  );
  const outSol = caps.reduce((n, c) => n + c.totalOutSol, 0);
  return {
    outSol,
    overCap: outSol > MAINNET_DAPP_CAP_SOL + 1e-12,
    blockedReason: caps.find((c) => c.blocked.length)?.reason ?? null,
    needsAck: caps.some((c) => c.needsSimAck || c.needsProgramAck),
    unknownPrograms: caps.some((c) => c.needsProgramAck),
    notSigner: summaries.some((s) => s.warnings.some((w) => /does not ask your wallet/.test(w))),
    simFailed: summaries.some((s) => !s.simulation.ok),
  };
}

/**
 * Throws unless a fresh check (made right before signing) still allows the request.
 * `acked` is whether the user accepted an unsimulated transaction on screen; a fresh check that
 * newly needs that acknowledgement, or moves more SOL than the screen showed, is refused.
 */
export function assertFreshVerdict(fresh: CapVerdict, shown: CapVerdict, acked: boolean, expected: number, got: number): void {
  if (got !== expected) throw new Error("This transaction hasn't been checked yet. Nothing was signed.");
  if (fresh.blockedReason) throw new Error(fresh.blockedReason);
  if (fresh.overCap) throw new Error(OVER_CAP_MESSAGE);
  if (fresh.notSigner) throw new Error("This transaction doesn't ask this wallet to sign.");
  if (fresh.needsAck && !acked) throw new Error(APPROVAL_CHANGED_MESSAGE);
  if (fresh.outSol > shown.outSol + 0.001) throw new Error(APPROVAL_CHANGED_MESSAGE);
}

/** One claim per request id: of two approvals racing for one request, exactly one wins. */
export class BridgeClaims {
  private readonly held = new Set<string>();
  tryClaim(id: string): boolean {
    if (this.held.has(id)) return false;
    this.held.add(id);
    return true;
  }
  release(id: string): void {
    this.held.delete(id);
  }
}
