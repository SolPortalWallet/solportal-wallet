// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Market policy. Telegram gets its own TON-first Market, never the web's
 * multichain board: the Market tab is TON only, and Solana prices live secondarily
 * under Tools for Solana. TON reads its own expanded feed (/api/telegram-ton-market: the same
 * GeckoTerminal TON pools without the web's Instaswap-swappable filter, because
 * jettons here are read-only); Solana still reads the shared /api/market-coins feed.
 * The web/dApp Market is unchanged. Either way the list is filtered again here by
 * network + contract, so a feed that ever came back mixed still cannot put another
 * chain on the screen.
 *
 * The three pinned tradable jettons (USDT/NOT/DOGS, by contract identity
 * only) always sit in the TON list right after native GRAM, as ordinary
 * Market rows (Joe, 2026-12-13: the plain Home boxes with Show buttons are
 * gone). Their price, picture and graph are the feed row's own when the feed
 * carries that exact master, and blank when it does not — never invented,
 * never another token's. A pinned row's tap opens its coin screen (real
 * feed chart plus Buy/Sell right there, Joe 2026-12-13) carrying ONLY the
 * local table id into the existing trade panel — never a feed address,
 * pool, decimals or price — and everything else is prices plus Jetton
 * Check, with no Buy/Sell at all. No
 * external DEX link. Native TON goes to TON Home,
 * where Send and Receive already handle locked and private-key wallets. A Solana coin
 * opens the existing in-app Solana swap, with its Token Check, caps, fees and guards.
 */
import { sortMarketCoins, type MarketCoin, type MarketSortKey, type MarketWindow } from "@/lib/vela/market-coins";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import { formatTiny, formatUsd } from "@/lib/vela/format";
import { USDT_MASTER } from "@/lib/vela/ton-jetton";
import { DEDUST_NATIVE_GAS_NANO, DEDUST_TRADE_CAP_NANO, TRADABLE_JETTONS, type DedustDirection, type TradableJetton, type TradableJettonId } from "@/lib/vela/mainnet-core";
import { formatPinnedUnits, parsePinnedAmount } from "@/lib/vela/ton-jetton-registry";
import { TON_FEE_RESERVE_NANO } from "@/lib/vela/ton-send";

export type TelegramMarketNetwork = "ton" | "sol";

/** The Market tab in Telegram always opens on TON. Solana is only reached from Tools for Solana. */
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
 * One pinned tradable jetton as a Market row. Identity (master, symbol, name,
 * decimals) always comes from the local table, so a feed row for that master
 * cannot rename it and a copycat can never become it. Market data comes only
 * from the feed row for that exact master: a real positive price keeps its
 * change, volume and the exact pool its graph is drawn from; no feed row (or
 * a broken price) leaves price and graph blank, never a made-up number and
 * never the pinned DeDust pool dressed up as a market price. The picture is
 * likewise that row's own (USDT's local logo is added by telegramCoinLogo,
 * by identity); with no feed row the tile falls back to initials.
 */
function pinnedTonMarketRow(entry: TradableJetton, feed: MarketCoin | undefined): MarketCoin {
  const priced = feed && feed.priceUsd !== null && Number.isFinite(feed.priceUsd) && feed.priceUsd > 0 ? feed : undefined;
  const finite = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id: `ton:${tonAddressIdentity(entry.master)}`,
    network: "ton",
    address: entry.master,
    symbol: entry.symbol,
    name: entry.name,
    image: feed?.image ?? null,
    decimals: entry.decimals,
    verified: false, // an identity pin, not a safe or audited token
    priceUsd: priced ? priced.priceUsd : null,
    change1hPct: priced ? finite(priced.change1hPct) : null,
    change24hPct: priced ? finite(priced.change24hPct) : null,
    volume1hUsd: priced ? finite(priced.volume1hUsd) : null,
    volume24hUsd: priced ? finite(priced.volume24hUsd) : null,
    marketCapUsd: priced ? finite(priced.marketCapUsd) : null,
    txns1h: priced ? finite(priced.txns1h) : null,
    txns24h: priced ? finite(priced.txns24h) : null,
    xchainTarget: null,
    native: false,
    rank: feed?.rank ?? 0,
    poolAddress: priced?.poolAddress && tonAddressIdentity(priced.poolAddress) ? priced.poolAddress : null,
  };
}

/**
 * Only this network's coins, matched on network + contract (never symbol): a token row
 * needs its contract address, and the one address-less row allowed is that network's
 * native coin. Cross-chain swap targets are stripped, so nothing here can open a
 * cross-chain Market sheet even by accident. On TON the three pinned tradable
 * jettons are always present (pinnedTonMarketRow), whether or not this tab's
 * feed page happened to carry them; Solana is untouched.
 */
export function telegramMarketCoins(coins: readonly MarketCoin[], network: TelegramMarketNetwork): MarketCoin[] {
  const seen = new Set<string>();
  const out: MarketCoin[] = [];
  for (const coin of coins) {
    if (coin.network !== network) continue;
    if (!coin.native && !coin.address) continue;
    // TON contracts arrive as EQ..., UQ... and raw forms of one account: canonical
    // identity here too, so even the shared fallback list cannot draw a coin twice.
    const contract = coin.address ? (network === "ton" ? (tonAddressIdentity(coin.address) ?? coin.address.toLowerCase()) : coin.address.toLowerCase()) : "";
    const key = coin.native ? `${network}:native` : `${network}:${contract}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...coin, xchainTarget: null });
  }
  if (network !== "ton") return out;
  const feedPinned = new Map<TradableJettonId, MarketCoin>();
  const rest = out.filter((coin) => {
    const id = tradableJettonIdForCoin(coin);
    if (!id) return true;
    feedPinned.set(id, coin);
    return false;
  });
  const pinned = TRADABLE_JETTONS.map((entry) => pinnedTonMarketRow(entry, feedPinned.get(entry.id)));
  // Native coin first on the TON tab: TON itself leads its own Market.
  return [...pinned, ...rest].sort((a, b) => Number(b.native) - Number(a.native));
}

/** Local search over the loaded list only (symbol, name or contract). No extra upstream calls. */
export function searchTelegramMarket(coins: readonly MarketCoin[], query: string): MarketCoin[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...coins];
  const identity = tonAddressIdentity(query.trim());
  return coins.filter(
    (coin) =>
      coin.symbol.toLowerCase().includes(q) ||
      coin.name.toLowerCase().includes(q) ||
      (coin.address ?? "").toLowerCase() === q ||
      // A pasted EQ... address finds the row the feed listed as UQ... or raw, and back.
      (identity !== null && coin.network === "ton" && coin.address !== null && tonAddressIdentity(coin.address) === identity),
  );
}

/** Existing Market sort, except native TON leads and the tradable jettons follow it in table order, so a sort or a quiet feed page can never bury the coins SolPortal actually trades. Everything else sorts as before. */
export function sortTelegramMarket(
  coins: readonly MarketCoin[],
  network: TelegramMarketNetwork,
  sort: MarketSortKey,
  window: MarketWindow,
): MarketCoin[] {
  const sorted = sortMarketCoins([...coins], sort, window);
  if (network !== "ton") return sorted;
  const pinned = TRADABLE_JETTONS.flatMap((entry) => sorted.filter((coin) => tradableJettonIdForCoin(coin) === entry.id));
  return [
    ...sorted.filter((coin) => coin.native),
    ...pinned,
    ...sorted.filter((coin) => !coin.native && tradableJettonIdForCoin(coin) === null),
  ];
}

export type TelegramMarketAction = "ton-home" | "read-only" | "solana-swap" | "none";

/** What a tap may do. TON tokens are read-only in Market; nothing links out. */
export function telegramMarketAction(coin: Pick<MarketCoin, "network" | "native" | "address">): TelegramMarketAction {
  if (coin.network === "ton") return coin.native ? "ton-home" : "read-only";
  if (coin.network === "sol" && coin.address) return "solana-swap";
  return "none";
}

export const JETTON_READ_ONLY_COPY =
  "Prices only for this token. You can't buy or swap it in SolPortal yet. GRAM, USDT, NOT and DOGS are at the top of the Market list.";
export const USDT_SHEET_COPY =
  "USDT works in SolPortal: trade GRAM ↔ USDT from this row, send USDT from this row on Home when you hold it, and SOL → USDT is under SOL → GRAM. USDT → SOL isn't available yet.";
/**
 * The tradable table id for a Market row, by pinned master identity only —
 * never symbol, name or the feed's pool (its most-liquid pool may be another
 * DEX or a fake). A copycat NOT/DOGS/USDT is null and stays prices-only.
 */
export function tradableJettonIdForCoin(coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean }): TradableJettonId | null {
  if (coin.network !== "ton" || coin.native || coin.address === null) return null;
  const id = tonAddressIdentity(coin.address);
  return id ? TRADABLE_JETTONS.find((e) => tonAddressIdentity(e.master) === id)?.id ?? null : null;
}

/** Sheet copy by pinned contract identity, never symbol: a copycat stays prices-only. */
export function jettonSheetCopy(coin: Pick<MarketCoin, "network" | "address">): string {
  if (coin.network === "ton" && coin.address !== null && tonAddressIdentity(coin.address) === tonAddressIdentity(USDT_MASTER))
    return USDT_SHEET_COPY;
  const id = tradableJettonIdForCoin(coin);
  const entry = id ? TRADABLE_JETTONS.find((e) => e.id === id) : null;
  return entry
    ? `${entry.symbol} trades in SolPortal, in a thin, volatile DeDust pool with beta caps. That is an identity pin, not a safe or audited token — run Jetton Check first. Any price above is the market feed's; the trade panel quotes the pinned pool itself.`
    : JETTON_READ_ONLY_COPY;
}

/**
 * "You hold …" for one Market row, or null. Only the exact pinned master can
 * carry a holding (a copycat NOT with a balance in hand still shows nothing),
 * only a proven non-zero digit balance counts, and zero or unknown is simply
 * no line — never a claimed zero and never a placeholder row. Units are
 * formatted with the table's decimals, never the feed's.
 */
export type PinnedMarketHoldings = Partial<Record<TradableJettonId, string>>;
export function pinnedHoldingText(
  coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean },
  holdings: PinnedMarketHoldings | undefined,
): string | null {
  const id = tradableJettonIdForCoin(coin);
  const entry = id ? TRADABLE_JETTONS.find((e) => e.id === id) : null;
  const units = id ? holdings?.[id] : undefined;
  if (!entry || typeof units !== "string" || !/^\d{1,40}$/.test(units) || BigInt(units) === 0n) return null;
  return `You hold ${formatPinnedUnits(units, entry.decimals)} ${entry.symbol}`;
}

/**
 * Quick amounts for the coin screen's Buy/Sell, or none. Percentages only
 * ever come from a balance the app already proved (Home's GRAM read, a
 * proven non-zero pinned holding) — never a fresh automatic read and never
 * a guess — and they are shares of what may actually trade: a buy keeps the
 * fixed DeDust gas plus the fee reserve back, and both sides stop at the
 * beta cap, so "Max" is the cap when the cap binds. An unknown GRAM balance
 * (the Market tab has no Home read) gets plain fixed sizes well under the
 * cap; the explicit quote tap still re-reads both balances and refuses
 * what the wallet cannot cover. An unknown holding gets no sell shortcuts.
 * Junk, zero and too-small balances get none rather than a dead button.
 */
export type TradeQuickAmount = { label: string; value: string };
export function tradeQuickAmounts(args: {
  entry: TradableJetton;
  direction: DedustDirection;
  /** Home's proven GRAM balance as a decimal string; null/undefined = unknown. */
  gramBalance?: string | null;
  /** Proven non-zero pinned holding in elementary units, if Home read one. */
  holdingUnits?: string;
}): TradeQuickAmount[] {
  const shares = (spendable: bigint, decimals: number): TradeQuickAmount[] => {
    if (spendable <= 0n) return [];
    const seen = new Set<string>();
    return ([[25, "25%"], [50, "50%"], [75, "75%"], [100, "Max"]] as const).flatMap(([pct, label]) => {
      const units = (spendable * BigInt(pct)) / 100n;
      const value = formatPinnedUnits(units.toString(), decimals);
      if (units <= 0n || seen.has(value)) return [];
      seen.add(value);
      return [{ label, value }];
    });
  };
  if (args.direction === "JETTON_TO_TON") {
    const units = args.holdingUnits;
    if (typeof units !== "string" || !/^\d{1,40}$/.test(units)) return [];
    const held = BigInt(units);
    return shares(held < args.entry.jettonCapUnits ? held : args.entry.jettonCapUnits, args.entry.decimals);
  }
  if (args.gramBalance === null || args.gramBalance === undefined)
    return [1, 5, 10].map((n) => ({ label: `${n} GRAM`, value: String(n) }));
  const nano = parsePinnedAmount(args.gramBalance, 9);
  if (nano === null) return [];
  const spendable = nano - DEDUST_NATIVE_GAS_NANO - TON_FEE_RESERVE_NANO;
  return shares(spendable < DEDUST_TRADE_CAP_NANO ? spendable : DEDUST_TRADE_CAP_NANO, 9);
}

/** Honest feed state line: stale and unavailable are said out loud, sources are credited. */
export function telegramMarketStatus(feed: { stale?: boolean; unavailable?: boolean; sources?: string[] } | null): string {
  if (!feed || feed.unavailable) return "Market prices are unavailable right now. Try again in a moment.";
  const names = (feed.sources ?? []).map((s) => (s === "geckoterminal" ? "GeckoTerminal" : s === "dexscreener" ? "DexScreener" : s));
  const credit = names.length ? `Prices from ${names.join(" and ")}.` : "Prices from the market feed.";
  return feed.stale ? `Showing the last prices we could load. They may be out of date. ${credit}` : credit;
}

/** Rows on TON Home before a search: GRAM, the three tradable jettons and the feed's next few, short enough to scroll past. */
export const TON_HOME_MARKET_LIMIT = 9;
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
 * leak. A tap goes to Tools for Solana, never a swap, a Buy button or a link out.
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

/** Existing in-repo logos. Local files only, never a hotlink or a symbol lookup. */
export const TON_NATIVE_LOGO = "/tokens/ton.svg";
export const SOL_HOME_LOGO = "/networks/sol.svg";
/** The in-repo Tether logo, earned only by the pinned USDT master. */
export const TON_USDT_LOGO = "/tokens/usdt.webp";

/**
 * Picture for one Telegram Market row. The native TON logo is earned by native
 * identity on the TON network only, and the local Tether logo only by the
 * pinned USDT master, so a jetton calling itself TON, GRAM or USDT keeps its
 * own feed picture (or initials) and can never inherit a real logo. NOT and
 * DOGS use their own feed row's picture; no feed row means initials, never a
 * symbol lookup.
 */
export function telegramCoinLogo(coin: Pick<MarketCoin, "network" | "native" | "image"> & { address?: string | null }): string | null {
  if (coin.network === "ton" && coin.native) return TON_NATIVE_LOGO;
  if (tradableJettonIdForCoin({ ...coin, address: coin.address ?? null }) === "usdt") return TON_USDT_LOGO;
  return coin.image;
}

/**
 * Telegram Market price. A positive price is never shown as zero: the old 8-decimal
 * cap rendered FISH as $0.00000000 on the phone. Tiny prices use the app's own
 * formatTiny (significant digits, "< 0.000000001" at the floor). Telegram only;
 * the web Market keeps its own formatter untouched.
 */
export function telegramPriceText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0.00";
  if (Math.abs(value) >= 0.01) return formatUsd(value);
  const tiny = formatTiny(value);
  return tiny.startsWith("< ") ? `< $${tiny.slice(2)}` : `$${tiny}`;
}

/** The /api/price single-mint answer, read only when it names the SOL mint (or names none, the route default). */
export function solHomeQuoteSingle(body: unknown, now = Date.now()): SolHomeQuote {
  const none: SolHomeQuote = { priceUsd: null, change24hPct: null };
  if (!body || typeof body !== "object") return none;
  const root = body as { at?: unknown; mint?: unknown; priceUsd?: unknown; change24hPct?: unknown };
  if (typeof root.mint === "string" && root.mint !== SOL_HOME_MINT) return none;
  if (typeof root.at === "number" && now - root.at > SOL_HOME_QUOTE_MAX_AGE_MS) return none;
  if (typeof root.priceUsd !== "number" || !Number.isFinite(root.priceUsd) || root.priceUsd <= 0) return none;
  return {
    priceUsd: root.priceUsd,
    change24hPct: typeof root.change24hPct === "number" && Number.isFinite(root.change24hPct) ? root.change24hPct : null,
  };
}

export type SolHomeQuoteDeps = {
  get: (url: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
};

/**
 * One SOL quote with the same two existing routes More uses, bounded: batch prices,
 * then the single-mint route (a separate cache and Jupiter call), then batch once
 * more after a short wait. The phone showed "Price unavailable" because the row
 * asked once and gave up on an empty upstream answer. No polling loop, no RPC, and
 * a price is only ever a real fresh answer: stale or broken stays unavailable, and
 * 24h only rides along when the answering route supplied it.
 */
export async function loadSolHomeQuote(deps: SolHomeQuoteDeps): Promise<SolHomeQuote> {
  const now = deps.now ?? Date.now;
  const batch = async () => solHomeQuote(await deps.get(`/api/prices?mints=${SOL_HOME_MINT}`).catch(() => null), now());
  const first = await batch();
  if (first.priceUsd !== null) return first;
  const single = solHomeQuoteSingle(await deps.get(`/api/price?mint=${SOL_HOME_MINT}`).catch(() => null), now());
  if (single.priceUsd !== null) return single;
  await deps.sleep(1_500);
  return batch();
}
