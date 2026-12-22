// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wider Home token search (Joe, 2026-12-22): Home Assets search used to
 * filter only held/default rows, so a coin the wallet doesn't hold read as
 * "No assets match". Name/symbol search now also asks the existing
 * budgeted Jupiter token search (same /api/token-search as Market and the
 * Swap picker) and lists VERIFIED Solana tokens in their own section,
 * separated from held assets — no balance is implied and nothing here
 * claims a coin is safe or buyable; the tap opens the existing asset
 * sheet with its Token Check door and swap guards.
 *
 * Verified-only is the scam-duplicate guard: an unverified coin wearing a
 * known symbol never lists on a name/symbol search. A pasted mint keeps
 * the existing exact-lookup path (TokenAddressResult) with its own
 * unproven warnings, so this search never runs for a full address.
 * Other chains stay big-four only — this widens Solana alone.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { matchScore, type PickerToken } from "@/lib/vela/token-picker";

export const HOME_SEARCH_LIMIT = 8;
export const HOME_SEARCH_MIN_CHARS = 2;

/** True when a Home query should run the wider verified search. */
export function shouldSearchHomeTokens(query: string): boolean {
  const q = query.trim();
  return q.length >= HOME_SEARCH_MIN_CHARS && !isSolanaAddress(q);
}

/**
 * Verified, well-formed, matching results that are not already shown as
 * held/default rows. Duplicates stay listed (the UI shows the short mint
 * on every row); one row per mint; best match first.
 */
export function filterHomeSearchResults(
  results: PickerToken[],
  knownMints: string[],
  query: string,
  limit = HOME_SEARCH_LIMIT,
): PickerToken[] {
  if (!shouldSearchHomeTokens(query)) return [];
  const known = new Set(knownMints);
  const seen = new Set<string>();
  const scored: Array<{ token: PickerToken; score: number }> = [];
  for (const row of results as Array<Partial<PickerToken> | null>) {
    if (!row || typeof row !== "object") continue;
    const mint = validSolanaMint(row.mint);
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    const decimals = validCoinDecimals(row.decimals);
    if (!mint || !symbol || decimals === null) continue;
    if (row.verified !== true) continue;
    if (known.has(mint) || seen.has(mint)) continue;
    const token: PickerToken = {
      mint,
      symbol: symbol.slice(0, 16),
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 48) : symbol,
      decimals,
      icon: typeof row.icon === "string" && /^https:\/\//.test(row.icon) ? row.icon : null,
      verified: true,
      priceUsd: typeof row.priceUsd === "number" && Number.isFinite(row.priceUsd) && row.priceUsd > 0 ? row.priceUsd : null,
      token2022: row.token2022 === true,
    };
    const score = matchScore(token, query);
    if (score < 0) continue;
    seen.add(mint);
    scored.push({ token, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.token.symbol.localeCompare(b.token.symbol))
    .slice(0, limit)
    .map((item) => item.token);
}
