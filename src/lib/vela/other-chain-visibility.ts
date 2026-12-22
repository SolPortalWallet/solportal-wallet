// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Visibility rule for extra credited practice coins beyond the big four. The big
 * four themselves always list on Home (Joe, 2026-12-22, later the same day); this
 * rule only gates non-fixture rows so an unknown or zero extra invents nothing.
 *
 * - Known balance >0 shows, dust included (the amount itself, no float threshold).
 * - Known 0 hides.
 * - Unknown (null/invalid) shows only when a hold is evidenced, rendered as —,
 *   never as a fake 0. Without evidence it hides.
 */
export function otherChainRowVisible(amount: number | null, evidencedHold: boolean): boolean {
  if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0) return amount > 0;
  return evidencedHold;
}
