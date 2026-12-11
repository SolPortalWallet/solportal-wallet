// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Market policy. Telegram gets its own TON-first Market, never the web's
 * multichain board: the Market tab is TON only, and Solana prices live secondarily
 * under Assets. TON reads its own expanded feed (/api/telegram-ton-market: the same
 * GeckoTerminal TON pools without the web's Instaswap-swappable filter, because
 * jettons here are read-only); Solana still reads the shared /api/market-coins feed.
 * The web/dApp Market is unchanged. Either way the list is filtered again here by
 * network + contract, so a feed that ever came back mixed still cannot put another
 * chain on the screen.
 *
 * Jetton balances and TON token swaps are not shipped, so TON tokens are read-only
 * prices: no Buy or Swap button, no external DEX link. Native TON goes to TON Home,
 * where Send and Receive already handle locked and private-key wallets. A Solana coin
 * opens the existing in-app Solana swap, with its Token Check, caps, fees and guards.
 */
import { sortMarketCoins, type MarketCoin, type MarketSortKey, type MarketWindow } from "@/lib/vela/market-coins";

export type TelegramMarketNetwork = "ton" | "sol";

/** The Market tab in Telegram always opens on TON. Solana is only reached from Assets. */
export const TELEGRAM_MARKET_DEFAULT: TelegramMarketNetwork = "ton";

/**
 * Feed URL for one network. Never "all": Telegram never asks for the multichain board.
 * TON has its own expanded endpoint; Solana keeps the shared feed, exactly as the web reads it.
 */
export function telegramMarketUrl(network: TelegramMarketNetwork, tab: string): string {
  if (network === "ton") return `/api/telegram-ton-market?tab=${encodeURIComponent(tab)}`;
  return `/api/market-coins?network=sol&tab=${encodeURIComponent(tab)}`;
}

/**
 * Only this network's coins, matched on network + contract (never symbol): a token row
 * needs its contract address, and the one address-less row allowed is that network's
 * native coin. Cross-chain swap targets are stripped, so nothing here can open a
 * cross-chain Market sheet even by accident.
 */
export function telegramMarketCoins(coins: readonly MarketCoin[], network: TelegramMarketNetwork): MarketCoin[] {
  const seen = new Set<string>();
  const out: MarketCoin[] = [];
  for (const coin of coins) {
    if (coin.network !== network) continue;
    if (!coin.native && !coin.address) continue;
    const key = coin.native ? `${network}:native` : `${network}:${coin.address!.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...coin, xchainTarget: null });
  }
  // Native coin first on the TON tab: TON itself leads its own Market.
  if (network === "ton") out.sort((a, b) => Number(b.native) - Number(a.native));
  return out;
}

/** Local search over the loaded list only (symbol, name or contract). No extra upstream calls. */
export function searchTelegramMarket(coins: readonly MarketCoin[], query: string): MarketCoin[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...coins];
  return coins.filter(
    (coin) => coin.symbol.toLowerCase().includes(q) || coin.name.toLowerCase().includes(q) || (coin.address ?? "").toLowerCase() === q,
  );
}

/** Existing Market sort, except native TON stays pinned first on the TON tab. */
export function sortTelegramMarket(
  coins: readonly MarketCoin[],
  network: TelegramMarketNetwork,
  sort: MarketSortKey,
  window: MarketWindow,
): MarketCoin[] {
  const sorted = sortMarketCoins([...coins], sort, window);
  if (network !== "ton") return sorted;
  return [...sorted.filter((coin) => coin.native), ...sorted.filter((coin) => !coin.native)];
}

export type TelegramMarketAction = "ton-home" | "read-only" | "solana-swap" | "none";

/** What a tap may do. TON tokens are read-only until jettons ship; nothing links out. */
export function telegramMarketAction(coin: Pick<MarketCoin, "network" | "native" | "address">): TelegramMarketAction {
  if (coin.network === "ton") return coin.native ? "ton-home" : "read-only";
  if (coin.network === "sol" && coin.address) return "solana-swap";
  return "none";
}

export const JETTON_READ_ONLY_COPY =
  "Prices only for now. SolPortal doesn't hold or swap TON tokens yet, so there's nothing to buy here. Native TON send and receive are on Home.";

/** Honest feed state line: stale and unavailable are said out loud, sources are credited. */
export function telegramMarketStatus(feed: { stale?: boolean; unavailable?: boolean; sources?: string[] } | null): string {
  if (!feed || feed.unavailable) return "Market prices are unavailable right now. Try again in a moment.";
  const names = (feed.sources ?? []).map((s) => (s === "geckoterminal" ? "GeckoTerminal" : s === "dexscreener" ? "DexScreener" : s));
  const credit = names.length ? `Prices from ${names.join(" and ")}.` : "Prices from the market feed.";
  return feed.stale ? `Showing the last prices we could load. They may be out of date. ${credit}` : credit;
}

/** Rows on TON Home before a search: enough to feel like the web Home, short enough to scroll past. */
export const TON_HOME_MARKET_LIMIT = 6;
/** A search may expand past that, still bounded so one letter cannot render the whole feed. */
export const TON_HOME_MARKET_SEARCH_LIMIT = 20;

/**
 * TON Home market rows, from the same cached TON feed as the Market tab. Same rules:
 * TON only by network + contract, native TON pinned first, cross-chain targets stripped,
 * local search only. No query shows the first few; a query filters the whole loaded list.
 */
export function tonHomeMarketRows(coins: readonly MarketCoin[], query: string): MarketCoin[] {
  const rows = sortTelegramMarket(searchTelegramMarket(telegramMarketCoins(coins, "ton"), query), "ton", "popularity", "24h");
  return rows.slice(0, query.trim() ? TON_HOME_MARKET_SEARCH_LIMIT : TON_HOME_MARKET_LIMIT);
}

/**
 * The one secondary row under the TON Home Market: "Your other assets", the user's
 * own SOL. TON coins, rankings and search come first and are never mixed with it;
 * the row sits below a divider, only for an unlocked wallet with a Solana account
 * (a private-key wallet counts, it has one), and never during a TON search. Locked,
 * loading and no-wallet states get no section at all, so no balance or address can
 * leak. A tap goes to Assets, never a swap, a Buy button or a link out.
 */
export const SOL_HOME_ROW_ACTION = "assets" as const;
/** Wrapped SOL mint: the price feed is asked by mint, never by symbol. */
export const SOL_HOME_MINT = "So11111111111111111111111111111111111111112";
/** A quote older than this is not shown as a live price. */
export const SOL_HOME_QUOTE_MAX_AGE_MS = 5 * 60_000;

export function showSolHomeRow(input: { query: string; unlocked: boolean; solAddress: string | null }): boolean {
  return !input.query.trim() && input.unlocked && Boolean(input.solAddress);
}

export type SolHomeQuote = { priceUsd: number | null; change24hPct: number | null };

/**
 * The SOL quote from the existing /api/prices answer, or nulls said plainly:
 * a missing, broken, non-positive or too-old price is unavailable, never a
 * stale number dressed as live. The 24h change only rides along with a real price.
 */
export function solHomeQuote(body: unknown, now = Date.now()): SolHomeQuote {
  const none: SolHomeQuote = { priceUsd: null, change24hPct: null };
  if (!body || typeof body !== "object") return none;
  const root = body as { at?: unknown; prices?: Record<string, { priceUsd?: unknown; change24hPct?: unknown }> };
  if (typeof root.at === "number" && now - root.at > SOL_HOME_QUOTE_MAX_AGE_MS) return none;
  const quote = root.prices?.[SOL_HOME_MINT];
  const price = quote?.priceUsd;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return none;
  const change = quote?.change24hPct;
  return { priceUsd: price, change24hPct: typeof change === "number" && Number.isFinite(change) ? change : null };
}
