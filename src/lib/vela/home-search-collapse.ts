// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Collapse the held-assets box while searching when it has nothing to show. */
export function heldAssetsBoxVisible(input: {
  query: string;
  heldMatches: number;
  otherMatches: number;
  isAddress: boolean;
  loading?: boolean;
}): boolean {
  if (!input.query.trim() || input.loading) return true;
  return input.heldMatches > 0 || input.otherMatches > 0 || input.isAddress;
}
