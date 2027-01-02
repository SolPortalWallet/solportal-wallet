// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wider Home token search (Joe, 2026-12-22): Home Assets search used to
 * filter only held/default rows, so a coin the wallet doesn't hold read as
 * "No assets match". Name/symbol search now also asks the existing
 * budgeted Jupiter token search (same /api/token-search as Market and the
 * Swap picker) and lists VERIFIED Solana tokens in their own section,
 * separated from held assets — no balance is implied and nothing here
 * claims a coin is safe or buyable; the tap opens the coin detail page
 * with its Token Check door and swap guards.
 *
 * ECOSYSTEM top 30 (Joe, 2026-12-30): the 30 Solana coins on the
 * ECOSYSTEM board are always in Home search by exact mint, even when the
 * wider token search misses or caps them out. They come from the same
 * board=top30 feed the ECOSYSTEM board reads (Jupiter-verified, one row
 * per mint and per symbol), held/default rows above stay first, and a
 * different mint wearing a top-30 coin's symbol never lists beside (or
 * instead of) the canonical coin. A 1-char query reaches the top 30
 * locally; the wider search still waits for 2 chars.
 *
 * Verified-only is the scam-duplicate guard: an unverified coin wearing a
 * known symbol never lists on a name/symbol search. A pasted mint keeps
 * the existing exact-lookup path (TokenAddressResult) with its own
 * unproven warnings, so this search never runs for a full address.
 * Other chains stay big-four only — this widens Solana alone.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { ECOSYSTEM_TOP30_LIMIT } from "@/lib/vela/ecosystem-top30";
import { PINNED_SOLANA_MARKET_COINS, pinnedSolanaMarketCoin } from "@/lib/vela/pinned-solana-market";
import { matchScore, type PickerToken } from "@/lib/vela/token-picker";

export const HOME_SEARCH_LIMIT = 8;
export const HOME_SEARCH_MIN_CHARS = 2;

/** One Home search row: a verified Solana coin, top-30 rows flagged. */
export type HomeSearchCoin = PickerToken & {
  ecosystemTop30: boolean;
  change24hPct: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  txns24h: number | null;
};

/** True when a Home query should run the wider verified search. */
export function shouldSearchHomeTokens(query: string): boolean {
  const q = query.trim();
  return q.length >= HOME_SEARCH_MIN_CHARS && !isSolanaAddress(q);
}

/** True when the Home search section shows at all (top 30 from 1 char). */
export function shouldShowHomeSearch(query: string): boolean {
  const q = query.trim();
  return q.length >= 1 && !isSolanaAddress(q);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value: unknown): number | null {
  const n = finiteOrNull(value);
  return n !== null && n > 0 ? n : null;
}

function httpsIcon(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/[^\s"'<>]+$/i.test(value) ? value : null;
}

/**
 * The board=top30 feed body -> Home search rows. The feed must be the
 * Solana one (a body for another network is refused whole, never
 * relabelled); every row must be a verified Solana coin with an exact
 * 32-byte mint and proven decimals. One row per mint and per symbol —
 * the feed's rank order wins — capped at the ECOSYSTEM board size.
 */
export function parseHomeTop30Coins(body: unknown): HomeSearchCoin[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const feed = body as Record<string, unknown>;
  if (feed.network !== "sol" || feed.tab !== "top" || !Array.isArray(feed.coins)) return [];
  const seenMints = new Set<string>();
  const seenSymbols = new Set<string>();
  const coins: HomeSearchCoin[] = [];
  for (const raw of feed.coins) {
    // Board size is top 30 plus the Joe-pinned coins that always list.
    if (coins.length >= ECOSYSTEM_TOP30_LIMIT + PINNED_SOLANA_MARKET_COINS.length) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (row.network !== "sol" || row.verified !== true) continue;
    const mint = validSolanaMint(row.address);
    const decimals = validCoinDecimals(row.decimals);
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    if (!mint || decimals === null || !symbol) continue;
    const symbolKey = symbol.toLowerCase();
    if (seenMints.has(mint) || seenSymbols.has(symbolKey)) continue;
    seenMints.add(mint);
    seenSymbols.add(symbolKey);
    coins.push({
      mint,
      symbol: symbol.slice(0, 16),
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 48) : symbol,
      decimals,
      // Pinned coins wear their hash-pinned local logo; the https-only
      // rule for feed art would otherwise drop it to a letter.
      icon: pinnedSolanaMarketCoin(mint)?.icon ?? httpsIcon(row.image),
      verified: true,
      priceUsd: positiveOrNull(row.priceUsd),
      ecosystemTop30: true,
      change24hPct: finiteOrNull(row.change24hPct),
      marketCapUsd: positiveOrNull(row.marketCapUsd),
      volume24hUsd: positiveOrNull(row.volume24hUsd),
      txns24h: finiteOrNull(row.txns24h),
    });
  }
  return coins;
}

function normalizeSearchRow(row: Partial<PickerToken> | null): HomeSearchCoin | null {
  if (!row || typeof row !== "object") return null;
  const mint = validSolanaMint(row.mint);
  const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
  const decimals = validCoinDecimals(row.decimals);
  if (!mint || !symbol || decimals === null) return null;
  if (row.verified !== true) return null;
  return {
    mint,
    symbol: symbol.slice(0, 16),
    name: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 48) : symbol,
    decimals,
    icon: httpsIcon(row.icon),
    verified: true,
    priceUsd: positiveOrNull(row.priceUsd),
    token2022: row.token2022 === true,
    ecosystemTop30: false,
    change24hPct: null,
    marketCapUsd: null,
    volume24hUsd: null,
    txns24h: null,
  };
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
    const token = normalizeSearchRow(row);
    if (!token) continue;
    if (known.has(token.mint) || seen.has(token.mint)) continue;
    const score = matchScore(token, query);
    if (score < 0) continue;
    seen.add(token.mint);
    scored.push({ token, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.token.symbol.localeCompare(b.token.symbol))
    .slice(0, limit)
    .map((item) => item.token);
}

/**
 * The Home search section rows: matching ECOSYSTEM top-30 coins (exact
 * mint, feed rank order) guaranteed a slot, then other verified search
 * results filling the rest. Held/default mints are excluded (their rows
 * above are first), and any wider-search row wearing a top-30 symbol on
 * a different mint is a copycat and never lists — even when the
 * canonical coin is held above. Display order is best match first, with
 * the top-30 coin winning a tie.
 */
export function mergeHomeSearchResults(args: {
  top30: HomeSearchCoin[];
  results: PickerToken[];
  knownMints: string[];
  query: string;
  limit?: number;
}): HomeSearchCoin[] {
  const { top30, results, knownMints, query } = args;
  const limit = args.limit ?? HOME_SEARCH_LIMIT;
  if (!shouldShowHomeSearch(query) || limit <= 0) return [];
  const known = new Set(knownMints);
  const canonicalBySymbol = new Map(top30.map((coin) => [coin.symbol.toLowerCase(), coin.mint]));

  const topScored = top30
    .map((coin, rank) => ({ coin, rank, score: matchScore(coin, query) }))
    .filter((item) => item.score >= 0 && !known.has(item.coin.mint))
    .sort((a, b) => a.score - b.score || a.rank - b.rank);

  const wider: Array<{ coin: HomeSearchCoin; rank: number; score: number }> = [];
  if (shouldSearchHomeTokens(query)) {
    const seen = new Set(top30.map((coin) => coin.mint));
    for (const row of results as Array<Partial<PickerToken> | null>) {
      const coin = normalizeSearchRow(row);
      if (!coin || known.has(coin.mint) || seen.has(coin.mint)) continue;
      const canonical = canonicalBySymbol.get(coin.symbol.toLowerCase());
      if (canonical && canonical !== coin.mint) continue; // copycat of a top-30 coin
      const score = matchScore(coin, query);
      if (score < 0) continue;
      seen.add(coin.mint);
      wider.push({ coin, rank: wider.length, score });
    }
    wider.sort((a, b) => a.score - b.score || a.coin.symbol.localeCompare(b.coin.symbol));
  }

  // Top-30 matches take their slots first so the cap can never push the
  // canonical coin out; the rows then display best-match first.
  const picked = [...topScored.slice(0, limit)];
  for (const item of wider) {
    if (picked.length >= limit) break;
    picked.push(item);
  }
  return picked
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(b.coin.ecosystemTop30) - Number(a.coin.ecosystemTop30) ||
        a.rank - b.rank ||
        a.coin.symbol.localeCompare(b.coin.symbol),
    )
    .map((item) => item.coin);
}
