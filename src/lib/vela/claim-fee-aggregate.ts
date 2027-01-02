// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim-fee split records and per-ref monthly totals — pure aggregation only.
 * Kept free of claim-link/web3 imports so the partner stats page and bot
 * message can use it without pulling the wallet bundle in. The on-chain
 * proof that creates a record lives in claim-fee-stats.ts (server side).
 */
import { parseRefCode } from "@/lib/vela/xchain";
import type { ClaimToken } from "@/lib/vela/claim-link";

/** One verified split, as stored. Raw amounts are decimal strings (bigint-safe JSON). */
export type ClaimFeeRecord = {
  ref: string;
  token: ClaimToken;
  partnerFeeRaw: string;
  signature: string;
  /** UTC month of the transaction's block time, "2026-12". */
  month: string;
  /** Block time, ms. */
  at: number;
};

export type MonthClaimFees = {
  month: string;
  /** Verified split claim links that month. */
  claims: number;
  /** Partner earnings in raw units, decimal strings. */
  solRaw: string;
  usdcRaw: string;
  bonkRaw: string;
  pumpRaw: string;
};

export const EMPTY_CLAIM_FEES = (month: string): MonthClaimFees => ({ month, claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" });

/** One ref's claim-fee totals for one month. Other refs' records are ignored. */
export function claimFeesFor(ref: string, month: string, records: ClaimFeeRecord[]): MonthClaimFees {
  const code = parseRefCode(ref);
  let claims = 0;
  let sol = 0n;
  let usdc = 0n;
  let bonk = 0n;
  let pump = 0n;
  for (const r of records) {
    if (!code || r.ref !== code || r.month !== month) continue;
    claims += 1;
    if (r.token === "SOL") sol += BigInt(r.partnerFeeRaw);
    else if (r.token === "BONK") bonk += BigInt(r.partnerFeeRaw);
    else if (r.token === "PUMP") pump += BigInt(r.partnerFeeRaw);
    else usdc += BigInt(r.partnerFeeRaw);
  }
  return { month, claims, solRaw: sol.toString(), usdcRaw: usdc.toString(), bonkRaw: bonk.toString(), pumpRaw: pump.toString() };
}

/** Raw units -> plain decimal string, for partner-facing labels. */
export function formatRawAmount(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
