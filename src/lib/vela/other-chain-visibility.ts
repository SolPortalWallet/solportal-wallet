// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Held-only Home rule for native coins on other chains (Joe, 2026-12-22: they "only show
 * up if you buy them"), shared by mainnet Home and Practice Home. Pure: no balances are
 * read here, and no row is ever invented from an unknown.
 *
 * - Known balance >0 shows, dust included (the amount itself, no float threshold).
 * - Known 0 hides.
 * - Unknown (null/invalid: locked, private-key/imported, watch-only, still loading, or a
 *   failed read) shows only when a hold is evidenced — this session already saw >0 for
 *   that exact wallet+chain, or a buy/credit evidences one — and then renders as —,
 *   never as a fake 0. Without evidence it hides.
 *
 * Tradeoff, stated plainly: a first-ever load during an outage can hide a held coin until
 * the next successful read. The balance is not lost; the row returns then. Showing every
 * unknown as — instead would rebuild the wall of empty rows Joe removed.
 */
export function otherChainRowVisible(amount: number | null, evidencedHold: boolean): boolean {
  if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0) return amount > 0;
  return evidencedHold;
}
