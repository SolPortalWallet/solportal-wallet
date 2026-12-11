// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Every address an approval sheet mentions, in full (audit M22). The sheets keep short forms in
 * the summary rows, but a lookalike address matches a 4…4 short form easily, so the exact
 * recipients, mints, programs and warning accounts must be checkable character for character
 * before approving. Pure and type-only over the summary, so the extension window, the web bridge
 * sheet and the tests all use the same list. Display only: nothing here changes signed bytes.
 */
import type { TxSummary } from "./summary.ts";

export type ApprovalAddress = { label: string; address: string };

export function approvalAddresses(s: TxSummary, unpricedMints: string[] = []): ApprovalAddress[] {
  const out: ApprovalAddress[] = [];
  const seen = new Set<string>();
  const add = (label: string, address: string | undefined) => {
    if (!address || seen.has(`${label}\n${address}`)) return;
    seen.add(`${label}\n${address}`);
    out.push({ label, address });
  };
  for (const t of s.solTransfers) add(`Recipient (${t.sol} SOL)`, t.to);
  if (s.simulation.ok) {
    for (const c of s.simulation.tokenChanges) {
      add("Token mint", c.mint);
      add("Token account", c.account);
    }
  }
  for (const mint of unpricedMints) add("Token without a price", mint);
  // Risk messages carry short forms; their fields carry the exact accounts.
  for (const r of s.risks ?? []) {
    add("Warning: account", r.account);
    add("Warning: goes to", r.to);
    add("Warning: token mint", r.mint);
  }
  for (const p of s.programs) add("Program", p);
  for (const t of s.lookupTables) add("Lookup table", t);
  if (!s.signerIsFeePayer) add("Fee payer", s.feePayer);
  return out;
}
