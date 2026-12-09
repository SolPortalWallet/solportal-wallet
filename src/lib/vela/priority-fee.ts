// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Priority fees and compute budgets for mainnet transactions (pure, no RPC).
 *
 * Send and Incinerator: a ComputeBudget unit price picked from getRecentPrioritizationFees at a
 * percentile, with a floor and a hard cap on the total priority fee, plus a compute unit limit
 * sized from simulation. Swap: Jupiter picks the price ("high", maxLamports cap); the client
 * re-reads the compute budget in the exact bytes it signs and refuses anything over the cap.
 */

export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** Solana's per-transaction ceiling, and what an unset limit can reach in the worst case. */
export const MAX_COMPUTE_UNITS = 1_400_000;

/** Swap: Jupiter's dynamic priority fee, "high" level, capped at 0.0002 SOL. */
export const SWAP_PRIORITY_LEVEL = "high" as const;
export const SWAP_PRIORITY_MAX_LAMPORTS = 200_000;
/** Client-side ceiling on the priority fee in a swap it signs (cap + rounding slack). */
export const SWAP_PRIORITY_GUARD_LAMPORTS = SWAP_PRIORITY_MAX_LAMPORTS + 1_000;

/** Send / Incinerator: percentile of recent fees, floor, per-unit cap and total cap. */
export const SEND_PRIORITY_PERCENTILE = 0.75;
export const SEND_PRIORITY_FLOOR_MICRO_LAMPORTS = 10_000;
export const SEND_PRIORITY_MAX_MICRO_LAMPORTS = 2_000_000;
/** Most a Send or Incinerator transaction pays in priority fee: 0.00005 SOL. */
export const SEND_PRIORITY_MAX_LAMPORTS = 50_000;

/**
 * dApp / site transactions (extension approvals and the web app's mainnet bridge): the most
 * priority fee a site may make the wallet pay, 0.001 SOL (audit H1). Without it a site could send
 * a no-op transaction with a huge SetComputeUnitPrice x limit that simulates ~0 outflow and
 * still drains SOL as fees.
 */
export const DAPP_PRIORITY_MAX_LAMPORTS = 1_000_000;
/** Base network fee per signature (Solana's lamports_per_signature). */
export const BASE_FEE_LAMPORTS_PER_SIGNATURE = 5_000;

/** The value at percentile p (0..1) of the non-negative samples; 0 for none. */
export function percentile(samples: number[], p: number): number {
  const v = samples.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const idx = Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1));
  return v[idx]!;
}

/** Total priority fee in lamports for a unit limit and a micro-lamport unit price (rounded up). */
export function priorityLamports(units: number, microLamports: number): number {
  return Math.ceil((units * microLamports) / 1_000_000);
}

/**
 * Picks the unit price for Send / Incinerator: the percentile of recent fees, at least the floor,
 * at most the per-unit cap, and never more than SEND_PRIORITY_MAX_LAMPORTS in total for `units`.
 */
export function pickPriorityMicroLamports(
  recentFees: number[],
  units: number,
  opts: { percentile?: number; floor?: number; maxMicroLamports?: number; maxLamports?: number } = {},
): number {
  const p = percentile(recentFees, opts.percentile ?? SEND_PRIORITY_PERCENTILE);
  const floor = opts.floor ?? SEND_PRIORITY_FLOOR_MICRO_LAMPORTS;
  const perUnitCap = opts.maxMicroLamports ?? SEND_PRIORITY_MAX_MICRO_LAMPORTS;
  const totalCap = opts.maxLamports ?? SEND_PRIORITY_MAX_LAMPORTS;
  const byTotal = Math.floor((totalCap * 1_000_000) / Math.max(1, units));
  return Math.max(0, Math.min(Math.max(p, floor), perUnitCap, byTotal));
}

/** Compute unit limit from simulation: +20% and +1,000 headroom, within Solana's bounds. */
export function sizeComputeUnits(unitsConsumed: number | null | undefined, fallback: number): number {
  if (typeof unitsConsumed !== "number" || !Number.isFinite(unitsConsumed) || unitsConsumed <= 0) return Math.min(fallback, MAX_COMPUTE_UNITS);
  return Math.min(MAX_COMPUTE_UNITS, Math.ceil(unitsConsumed * 1.2) + 1_000);
}

export type ComputeBudgetRead = { unitLimit: number | null; microLamports: number | null; unknown: boolean };

/**
 * Reads SetComputeUnitLimit (2, u32) and SetComputeUnitPrice (3, u64) from a transaction's
 * instructions. `unknown` flags any other ComputeBudget instruction (heap frame, loaded data size).
 */
export function readComputeBudget(ixs: Array<{ programId: string; data: Uint8Array }>): ComputeBudgetRead {
  let unitLimit: number | null = null;
  let microLamports: number | null = null;
  let unknown = false;
  for (const ix of ixs) {
    if (ix.programId !== COMPUTE_BUDGET_PROGRAM) continue;
    const d = ix.data;
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d[0] === 2 && d.length >= 5) unitLimit = view.getUint32(1, true);
    else if (d[0] === 3 && d.length >= 9) microLamports = Number(view.getBigUint64(1, true));
    else if (d[0] === 1 || d[0] === 4) continue; // heap frame / loaded accounts data size: no fee impact
    else unknown = true;
  }
  return { unitLimit, microLamports, unknown };
}

/** Worst-case priority fee a transaction can pay (an unset limit counts as the 1.4M maximum). */
export function maxPriorityLamports(cb: ComputeBudgetRead): number {
  if (!cb.microLamports) return 0;
  return priorityLamports(cb.unitLimit ?? MAX_COMPUTE_UNITS, cb.microLamports);
}

/** Throws when a transaction about to be signed pays more priority fee than `capLamports`. */
export function assertPriorityWithinCap(cb: ComputeBudgetRead, capLamports: number): void {
  if (cb.unknown) throw new Error("Unexpected compute budget instruction. Nothing was sent.");
  const fee = maxPriorityLamports(cb);
  if (fee > capLamports) {
    throw new Error(`Priority fee too high (${(fee / 1e9).toFixed(6)} SOL, max ${(capLamports / 1e9).toFixed(6)} SOL). Nothing was sent.`);
  }
}
