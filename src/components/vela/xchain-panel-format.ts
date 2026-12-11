// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Figures both cross-chain directions spell the same way. */

export const XCHAIN_GOLD = "#e0b86a";

/** Missing or unparseable expiry counts as expired: an order whose life can't be checked is never signable. */
export function xchainExpired(iso: string | null): boolean {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  return !Number.isFinite(t) || t <= Date.now();
}

export function xchainEtaText(sec: number | null): string {
  if (sec === null || sec <= 0) return "—";
  return sec < 90 ? `~${Math.round(sec)} s` : `~${Math.round(sec / 60)} min`;
}
