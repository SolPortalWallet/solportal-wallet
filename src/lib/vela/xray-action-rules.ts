// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X-ray owner actions: which rows get a Revoke / Withdraw / Claim button. Pure and dependency-light (no web3.js),
 * so the public X-ray page can decide what to show without loading the transaction code. The transaction
 * builders and checks are in xray-actions.ts.
 *
 * Rules: every action needs the connected wallet to BE the scanned address (a pasted address stays read-only).
 * Withdraw only for inactive stake with no lockup where this wallet is the withdraw authority; active,
 * activating and deactivating stake is info only and never gets a button (no Deactivate, ever). Claim only for a
 * claimable Marinade ticket. Token-2022 permanent delegates are an issuer power: no button.
 */
import type { XrayDelegate, XrayPermanentDelegate, XrayReport, XrayStakeAccount, XrayUnstakeTicket } from "@/lib/vela/xray";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export type XrayAction =
  | { kind: "revoke"; account: string; mint: string; program: "token" | "token-2022"; label: string }
  | { kind: "withdraw-stake"; account: string; lamports: number; label: string }
  | { kind: "claim-ticket"; account: string; lamports: number; label: string };

export type ActionMode = "owner" | "read-only";

/** "owner" only when a wallet is connected and it is the scanned address. A pasted address stays read-only. */
export function actionMode(scanned: string, connected: string | null | undefined): ActionMode {
  return connected && connected === scanned ? "owner" : "read-only";
}

export const READ_ONLY_HINT = "Connect this wallet to revoke.";

export function tokenProgramId(program: "token" | "token-2022"): string {
  return program === "token-2022" ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
}

/** Revoke for one delegate row, or null when the connected wallet isn't the owner. */
export function revokeActionFor(row: XrayDelegate, report: Pick<XrayReport, "address">, connected: string | null): XrayAction | null {
  if (actionMode(report.address, connected) !== "owner") return null;
  return { kind: "revoke", account: row.account, mint: row.mint, program: row.program, label: row.symbol ?? row.mint };
}

/** Withdraw for one stake row: only inactive, no lockup, this wallet is the withdraw authority, and it is the owner. */
export function withdrawActionFor(row: XrayStakeAccount, report: Pick<XrayReport, "address">, connected: string | null): XrayAction | null {
  if (actionMode(report.address, connected) !== "owner") return null;
  if (row.state !== "inactive" || row.lockup || !row.withdrawable || row.withdrawer !== report.address) return null;
  if (!(row.lamports > 0)) return null;
  return { kind: "withdraw-stake", account: row.address, lamports: row.lamports, label: "Stake account" };
}

/** Claim for one ticket row: only when claimable and the connected wallet is the owner. */
export function claimActionFor(row: XrayUnstakeTicket, report: Pick<XrayReport, "address">, connected: string | null): XrayAction | null {
  if (actionMode(report.address, connected) !== "owner") return null;
  if (row.protocol !== "marinade" || !row.claimable || !(row.lamports > 0)) return null;
  return { kind: "claim-ticket", account: row.address, lamports: row.lamports, label: "Marinade ticket" };
}

export const PERMANENT_DELEGATE_NOTE = "Issuer power, can't revoke";
export const REVOKE_LIMIT_NOTE = "Revoking removes the approval. It can't undo a transfer or an ownership change already made.";

/** Permanent-delegate rows never carry an action: the token's issuer set it on the mint, the holder can't remove it. */
export function permanentDelegateAction(_row: XrayPermanentDelegate): null {
  return null;
}

/** Every action the connected owner can take from this report (empty for a pasted address). */
export function ownerActions(report: XrayReport, connected: string | null): { revokes: XrayAction[]; withdraws: XrayAction[]; claims: XrayAction[] } {
  const pick = <T,>(rows: T[] | undefined, fn: (row: T) => XrayAction | null) => (rows ?? []).map(fn).filter((a): a is XrayAction => a !== null);
  return {
    revokes: pick(report.delegates, (row) => revokeActionFor(row, report, connected)),
    withdraws: pick(report.stakeAccounts, (row) => withdrawActionFor(row, report, connected)),
    claims: pick(report.unstakeTickets, (row) => claimActionFor(row, report, connected)),
  };
}

/** SOL the actions return to the wallet (before network fees). Revokes return nothing. */
export function actionsFoundLamports(actions: XrayAction[]): number {
  return actions.reduce((sum, a) => sum + (a.kind === "revoke" ? 0 : a.lamports), 0);
}
