// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Why the owner cannot close a token account (so its rent is NOT reclaimable by them):
 * - "withheld-fees": Token-2022 transfer-fee extension holds withheld fees; the program
 *   refuses close until the withdraw authority harvests them, even at zero balance.
 * - "close-authority": a closeAuthority other than the owner is set; only they can close.
 * - "unknown": close-relevant fields are present but malformed — fail closed, never
 *   promise rent we cannot prove the owner can reclaim.
 * Null means nothing in the parsed info blocks the owner closing it.
 */
export type CloseBlocked = "withheld-fees" | "close-authority" | "unknown";

export const CLOSE_BLOCKED_LABEL: Record<CloseBlocked, string> = {
  "withheld-fees": "Can't close: withheld transfer fees",
  "close-authority": "Can't close: close authority is another wallet",
  unknown: "Can't close: close rules unreadable",
};

function rec(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Parsed token-account `info` (+ owner when known) → close blocker, or null. */
export function closeBlockedFor(info: unknown, owner?: string | null): CloseBlocked | null {
  const r = rec(info);
  if (!r) return "unknown";
  const own = typeof owner === "string" && owner ? owner : typeof r.owner === "string" && r.owner ? r.owner : null;

  if (r.closeAuthority !== undefined && r.closeAuthority !== null) {
    if (typeof r.closeAuthority !== "string" || !r.closeAuthority || !own) return "unknown";
    if (r.closeAuthority !== own) return "close-authority";
  }

  if (r.extensions !== undefined && r.extensions !== null) {
    if (!Array.isArray(r.extensions)) return "unknown";
    for (const ext of r.extensions) {
      const e = rec(ext);
      if (!e || typeof e.extension !== "string") return "unknown";
      if (e.extension !== "transferFeeAmount") continue;
      const state = rec(e.state);
      const withheld = state?.withheldAmount;
      if (typeof withheld !== "string" || !/^\d+$/.test(withheld)) return "unknown";
      if (BigInt(withheld) > 0n) return "withheld-fees";
    }
  }
  return null;
}
