// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Market policy. Telegram gets its own TON-first Market, never the web's
 * multichain board: the Market tab is TON only, and Solana prices live secondarily
 * under Assets. The data is the existing cached /api/market-coins feed (GeckoTerminal,
 * DexScreener when that is empty, Instaswap catalog for the off-Solana list), asked for
 * one network at a time and filtered again here by network + contract, so a feed that
 * ever came back mixed still cannot put another chain on the screen.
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

/** Feed URL for one network. Never "all": Telegram never asks for the multichain board. */
export function telegramMarketUrl(network: TelegramMarketNetwork, tab: string): string {
  return `/api/market-coins?network=${network}&tab=${encodeURIComponent(tab)}`;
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
