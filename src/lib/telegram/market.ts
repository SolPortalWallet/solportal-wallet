// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Market policy. Telegram gets its own TON-first Market, never the web's
 * multichain board: the Market tab is TON only, and Solana prices live secondarily
 * under Tools for Solana. TON reads its own expanded feed (/api/telegram-ton-market: the same
 * GeckoTerminal TON pools without the web's Instaswap-swappable filter, as a
 * price source only); Solana still reads the shared /api/market-coins feed.
 * The web/dApp Market is unchanged. Either way the list is filtered again here by
 * network + contract, so a feed that ever came back mixed still cannot put another
 * chain on the screen.
 *
 * The TON list is native GRAM plus the pinned tradable jettons ONLY
 * (Joe, 2026-12-13: rework the list so everything on it can actually be
 * bought and sold). Prices-only dead ends, unpinned coins and copycats
 * are dropped here whatever the feed carried; the feed only supplies
 * price, picture and graph for an exact pinned master (or native GRAM),
 * blank when it misses — never invented, never another token's. A
 * pinned row's tap opens its coin screen (real feed chart plus Buy/Sell
 * right there) carrying ONLY the local table id into the existing trade
 * panel — never a feed address, pool, decimals or price. Jetton Check
 * stays reachable for any contract: Tools, and a pasted unpinned address
 * in search offers "Check this contract", never a coin row or a trade.
 * Owned unverified holdings still show in Home's jettons section,
 * view-only. No external DEX link. Native GRAM opens its own coin screen
 * (Joe, 2026-12-13: not straight to a Receive QR), reusing the pinned
 * USDT and Instaswap routes; locked and private-key wallets read prices
 * only. A Solana coin opens the existing in-app Solana swap, with its
 * Token Check, caps, fees and guards; the Solana list is unchanged.
 */
import { sortMarketCoins, type MarketCoin, type MarketSortKey, type MarketWindow } from "@/lib/vela/market-coins";
import { friendlyTonAddress, isValidTonAddress, tonAddressIdentity } from "@/lib/vela/ton-parse";
import { formatUsd } from "@/lib/vela/format";
import { USDT_MASTER } from "@/lib/vela/ton-jetton";
import { DEDUST_NATIVE_GAS_NANO, STONFI_BUY_GAS_NANO, DEDUST_TRADE_CAP_NANO, DEDUST_TRADE_CAP_TON, MARKET_JETTONS, TRADABLE_JETTONS, type DedustDirection, type MarketJetton, type MarketJettonId, type TradableJetton, type TradableJettonId } from "@/lib/vela/mainnet-core";
import { formatPinnedUnits, parsePinnedAmount } from "@/lib/vela/ton-jetton-registry";
import { parseTonAmount, TON_FEE_RESERVE_NANO } from "@/lib/vela/ton-send";
import { TON_MARKET_FAILURE_COOLDOWN_MS } from "@/lib/telegram/ton-market";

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
 * Waits before TON auto-retry 1 and 2, each counted from the last answer
 * settling. Derived from the origin's failure cooldown, never restated:
 * a retry inside the cooldown would only re-read the same parked blank,
 * so each wait lands past it (the cooldown starts when the server's
 * upstream call settled, before this client even saw the answer).
 */
export const TON_MARKET_RETRY_DELAYS_MS = [TON_MARKET_FAILURE_COOLDOWN_MS + 5_000, TON_MARKET_FAILURE_COOLDOWN_MS + 15_000] as const;
/** Most a retry's jitter may add, so clients that blanked together do not all ask in the same instant. */
export const TON_MARKET_RETRY_JITTER_MS = 10_000;

/**
 * Bounded auto-retry for a blank TON Market (Joe's phone 2026-12-13: one
 * transient native-only answer, then nothing asked again until he did).
 * TON unavailable only, twice at most; a real answer — fresh, partial or
 * stale last-good — and the Solana list are never retried. Unavailable
 * answers are no-store and never client-cached, so each retry really
 * reaches the origin, whose per-instance cooldown (not the client) is
 * what bounds GeckoTerminal calls while degraded. `jitter` is the
 * caller's random fraction in [0, 1] — an input, so this stays pure —
 * clamped, junk read as none, and only ever added: no jitter can pull a
 * retry back inside the cooldown. Null means stop: Try again stays.
 */
export function tonMarketRetryDelayMs(network: TelegramMarketNetwork, feed: { unavailable?: boolean } | null, retriesDone: number, jitter = 0): number | null {
  if (network !== "ton" || !feed?.unavailable) return null;
  const base = TON_MARKET_RETRY_DELAYS_MS[retriesDone];
  if (base === undefined) return null;
  const fraction = Number.isFinite(jitter) ? Math.min(1, Math.max(0, jitter)) : 0;
  return base + Math.round(fraction * TON_MARKET_RETRY_JITTER_MS);
}

/**
 * One pinned tradable jetton as a Market row. Identity (master, symbol, name,
 * decimals) always comes from the local table, so a feed row for that master
 * cannot rename it and a copycat can never become it. Market data comes only
 * from the feed row for that exact master: a real positive price keeps its
 * change, volume and the exact pool its graph is drawn from; no feed row (or
 * a broken price) leaves price and graph blank, never a made-up number and
 * never the pinned DeDust pool dressed up as a market price. The picture is
 * likewise that row's own (USDT's and VOLYA's local marks are added by
 * telegramCoinLogo, by identity); with no feed row other tiles fall back to initials.
 */
function pinnedTonMarketRow(entry: MarketJetton, feed: MarketCoin | undefined): MarketCoin {
  // Defence in depth behind the server validation: only the exact pinned
  // pool may price a pin — another pool for the same master is a dash.
  const priced = feed && feed.priceUsd !== null && Number.isFinite(feed.priceUsd) && feed.priceUsd > 0
    && feed.poolAddress && tonAddressIdentity(feed.poolAddress) === tonAddressIdentity(entry.pool) ? feed : undefined;
  const finite = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id: `ton:${tonAddressIdentity(entry.master)}`,
    network: "ton",
    address: entry.master,
    symbol: entry.symbol,
    name: entry.name,
    image: priced?.image ?? null,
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
    poolAddress: priced ? entry.pool : null,
    liquidityUsd: priced ? finite(priced.liquidityUsd) : null,
  };
}

/**
 * Native GRAM as a Market row: identity fixed here (no address, GRAM,
 * 9 decimals), market data only from the feed's native row when its
 * price is real and positive, blank otherwise — so GRAM is always on
 * the list even when the feed misses it, and a feed row can never rename
 * it or dress a jetton up as native.
 */
function nativeTonMarketRow(feed: MarketCoin | undefined): MarketCoin {
  const priced = feed && feed.priceUsd !== null && Number.isFinite(feed.priceUsd) && feed.priceUsd > 0 ? feed : undefined;
  const finite = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id: "ton:native", network: "ton", address: null, symbol: "GRAM", name: "Gram",
    image: null, decimals: 9, verified: false,
    priceUsd: priced ? priced.priceUsd : null,
    change1hPct: priced ? finite(priced.change1hPct) : null,
    change24hPct: priced ? finite(priced.change24hPct) : null,
    volume1hUsd: priced ? finite(priced.volume1hUsd) : null,
    volume24hUsd: priced ? finite(priced.volume24hUsd) : null,
    marketCapUsd: priced ? finite(priced.marketCapUsd) : null,
    txns1h: priced ? finite(priced.txns1h) : null,
    txns24h: priced ? finite(priced.txns24h) : null,
    xchainTarget: null, native: true, rank: feed?.rank ?? 0,
    poolAddress: priced?.poolAddress && tonAddressIdentity(priced.poolAddress) ? priced.poolAddress : null,
  };
}

/**
 * Only this network's coins, matched on network + contract (never symbol).
 * Solana is untouched: a token row needs its contract, the one
 * address-less row allowed is native, cross-chain targets stripped.
 * TON is native GRAM plus the pinned tradable table ONLY, in table
 * order: the feed is consulted solely for the native row and for each
 * exact pinned master (first row per master), and every unpinned,
 * copycat or prices-only row is dropped — so no feed, tab or sort can
 * put a dead end on the Market tab or Home preview.
 */
export function telegramMarketCoins(coins: readonly MarketCoin[], network: TelegramMarketNetwork): MarketCoin[] {
  if (network === "ton") {
    const feedPinned = new Map<MarketJettonId, MarketCoin>();
    let native: MarketCoin | undefined;
    for (const coin of coins) {
      if (coin.network !== "ton") continue;
      if (coin.native) { if (!coin.address) native ??= coin; continue; }
      const id = marketJettonIdForCoin(coin);
      if (id && !feedPinned.has(id)) feedPinned.set(id, coin);
    }
    return [nativeTonMarketRow(native), ...MARKET_JETTONS.map((entry) => pinnedTonMarketRow(entry, feedPinned.get(entry.id)))];
  }
  const seen = new Set<string>();
  const out: MarketCoin[] = [];
  for (const coin of coins) {
    if (coin.network !== network) continue;
    if (!coin.native && !coin.address) continue;
    const key = coin.native ? `${network}:native` : `${network}:${(coin.address ?? "").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...coin, xchainTarget: null });
  }
  return out;
}

/**
 * A pasted contract search that is NOT a pinned master: the friendly
 * address Jetton Check may open, or null. Checksum-valid workchain-0
 * only (raw forms included), never the zero address, never a pinned
 * coin (its own row already matched) — and this is a read-only check
 * affordance, never a coin row, price or trade.
 */
export function unpinnedJettonCheckAddress(query: string): string | null {
  const q = query.trim();
  if (!isValidTonAddress(q)) return null;
  const identity = tonAddressIdentity(q);
  if (!identity || identity === `0:${"0".repeat(64)}`) return null;
  if (marketJettonIdForCoin({ network: "ton", address: q })) return null;
  return friendlyTonAddress(q);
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

/**
 * Solana keeps the existing Market sort. TON has no tabs or sorts any
 * more — nine tradable rows in one honest order (GRAM, then the pinned
 * table) — so this ignores the sort keys on TON and drops anything
 * unpinned a caller handed it, defence in depth behind
 * telegramMarketCoins. A searched subset stays a subset.
 */
export function sortTelegramMarket(
  coins: readonly MarketCoin[],
  network: TelegramMarketNetwork,
  sort: MarketSortKey,
  window: MarketWindow,
): MarketCoin[] {
  if (network !== "ton") return sortMarketCoins([...coins], sort, window);
  return [
    ...coins.filter((coin) => coin.network === "ton" && coin.native).slice(0, 1),
    ...MARKET_JETTONS.flatMap((entry) => coins.filter((coin) => marketJettonIdForCoin(coin) === entry.id).slice(0, 1)),
  ];
}

export type TelegramMarketAction = "ton-gram" | "read-only" | "solana-swap" | "none";

/**
 * What a tap may do. Only the address-less native row this file built may
 * open the GRAM screen: a feed jetton merely flagged native gets nothing,
 * so no contract can borrow GRAM's routes. Nothing links out.
 */
export function telegramMarketAction(coin: Pick<MarketCoin, "network" | "native" | "address">): TelegramMarketAction {
  if (coin.network === "ton") return coin.native ? (coin.address === null ? "ton-gram" : "none") : "read-only";
  if (coin.network === "sol" && coin.address) return "solana-swap";
  return "none";
}

export const JETTON_READ_ONLY_COPY =
  "This token isn't in SolPortal's tradable list, so there's no buy or sell for it here. Run Jetton Check before trusting it anywhere.";
export const USDT_SHEET_COPY =
  "USDT works in SolPortal: trade GRAM ↔ USDT from this row, send USDT from this row on Home when you hold it, and SOL → USDT is under SOL → GRAM. USDT → SOL isn't available yet.";
/**
 * The tradable table id for a Market row, by pinned master identity only —
 * never symbol, name or the feed's pool (its most-liquid pool may be another
 * DEX or a fake). A copycat of any pin is null and never reaches the list.
 */
export function tradableJettonIdForCoin(coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean }): TradableJettonId | null {
  if (coin.network !== "ton" || coin.native || coin.address === null) return null;
  const id = tonAddressIdentity(coin.address);
  return id ? TRADABLE_JETTONS.find((e) => tonAddressIdentity(e.master) === id)?.id ?? null : null;
}
/** Market pin id. Display lookup only; never a trading door. */
export function marketJettonIdForCoin(coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean }): MarketJettonId | null {
  if (coin.network !== "ton" || coin.native || coin.address === null) return null;
  const id = tonAddressIdentity(coin.address);
  return id ? MARKET_JETTONS.find((e) => tonAddressIdentity(e.master) === id)?.id ?? null : null;
}

/** Sheet copy by pinned contract identity, never symbol (defensive: unpinned rows no longer list). */
export function jettonSheetCopy(coin: Pick<MarketCoin, "network" | "address">): string {
  if (coin.network === "ton" && coin.address !== null && tonAddressIdentity(coin.address) === tonAddressIdentity(USDT_MASTER))
    return USDT_SHEET_COPY;
  if (marketJettonIdForCoin(coin) === "volya")
    return "VOLYA is a thin, volatile meme in an older STON.fi v2.1 pool with liquidity provision disabled. Open beta, not independently audited, no SolPortal fill yet, 25 GRAM buys and sells up to 25 GRAM estimated receive plus a fixed cap — a pin is the contract, not a safe or audited token. Run Jetton Check first.";
  const id = tradableJettonIdForCoin(coin);
  const entry = id ? TRADABLE_JETTONS.find((e) => e.id === id) : null;
  return entry
    ? `${entry.symbol} trades in SolPortal, in a thin, volatile ${entry.venue === "stonfi" ? "STON.fi" : "DeDust"} pool with beta caps. That is an identity pin, not a safe or audited token — run Jetton Check first. Any price above is the market feed's; the trade panel quotes the pinned pool itself.`
    : JETTON_READ_ONLY_COPY;
}

/**
 * "You hold …" for one Market row, or null. Only the exact pinned master can
 * carry a holding (a copycat NOT with a balance in hand still shows nothing),
 * only a proven non-zero digit balance counts, and zero or unknown is simply
 * no line — never a claimed zero and never a placeholder row. Units are
 * formatted with the table's decimals, never the feed's.
 */
export type PinnedMarketHoldings = Partial<Record<MarketJettonId, string>>;
export function pinnedHoldingText(
  coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean },
  holdings: PinnedMarketHoldings | undefined,
): string | null {
  const id = marketJettonIdForCoin(coin);
  const entry = id ? MARKET_JETTONS.find((e) => e.id === id) : null;
  const units = id ? holdings?.[id] : undefined;
  if (!entry || typeof units !== "string" || !/^\d{1,40}$/.test(units) || BigInt(units) === 0n) return null;
  return `You hold ${formatPinnedUnits(units, entry.decimals)} ${entry.symbol}`;
}

/**
 * The balance on one TON Market row (Joe, 2026-12-14: they should all
 * have a balance, like the SOL row's "Solana · 0 SOL"), or null for a row
 * that is not native GRAM or an exact pinned master. Only balances Home
 * already proved for the same unlocked wallet may be handed in: a true
 * zero shows 0, unknown, failed and locked show "—", never a fake zero.
 * Exact digits only — GRAM through the string formatter, jettons through
 * the table's decimals, never a float and never the feed's decimals. A
 * copycat sharing a symbol gets no balance at all, and a jetton flagged
 * native can never borrow GRAM's.
 */
export function tonMarketBalanceText(
  coin: Pick<MarketCoin, "network" | "address"> & { native?: boolean },
  proven: { gramBalance?: string | null; holdings?: PinnedMarketHoldings } | null | undefined,
): string | null {
  if (coin.network !== "ton") return null;
  if (coin.native) {
    if (coin.address !== null) return null;
    const gram = tonMarketYourGramText(proven?.gramBalance);
    return gram === null ? "— GRAM" : `${gram} GRAM`;
  }
  const id = marketJettonIdForCoin(coin);
  const entry = id ? MARKET_JETTONS.find((e) => e.id === id) : null;
  if (!entry || !id) return null;
  const units = proven?.holdings?.[id];
  return typeof units === "string" && /^\d{1,40}$/.test(units)
    ? `${formatPinnedUnits(units, entry.decimals)} ${entry.symbol}`
    : `— ${entry.symbol}`;
}

/**
 * The balance on one Solana Market row, from the wallet's ONE batched
 * holdings read (balance plus both token programs) — never a read per
 * coin. Identity is network + exact, case-sensitive mint, never the
 * lowercased row id, symbol or a trusted native flag: the exact wrapped-SOL
 * mint (however the feed flags or labels it) is native lamports only, with
 * wSOL token accounts never added; a native flag with no address is SOL,
 * and a native flag carrying any other address is that exact token. Token
 * accounts are summed in bigint with their own decimals, but only from a
 * read proven complete (getHoldings' tokensComplete): an incomplete read
 * can neither prove a sum nor an absent mint's 0, so tokens read unknown
 * while native SOL still shows. Conflicting decimals, junk amounts and
 * decimals over 18 read unknown too. `amountText` null is unknown; the
 * whole result null is a row that gets no balance line at all.
 */
export type SolMarketCoin = Pick<MarketCoin, "network" | "address" | "symbol"> & { native?: boolean };
export type SolMarketHoldings = {
  solLamports: number | null;
  tokens: readonly { mint: string; amountRaw: string; decimals: number }[];
  /** Only a raw-reply-proven complete token read may prove sums and zeros. */
  tokensComplete?: boolean;
};
export type SolMarketBalance = { amountText: string | null; symbol: string };

export function solMarketBalance(coin: SolMarketCoin, holdings: SolMarketHoldings | null): SolMarketBalance | null {
  if (coin.network !== "sol") return null;
  const nativeSol = coin.address === SOL_HOME_MINT || (Boolean(coin.native) && !coin.address);
  const symbol = nativeSol ? "SOL" : coin.symbol;
  const unknown = { amountText: null, symbol };
  if (!holdings) return unknown;
  if (nativeSol) {
    const lamports = holdings.solLamports;
    return lamports !== null && Number.isSafeInteger(lamports) && lamports >= 0
      ? { amountText: formatPinnedUnits(String(lamports), 9), symbol }
      : unknown;
  }
  if (!coin.address || holdings.tokensComplete !== true) return unknown;
  const accounts = holdings.tokens.filter((t) => t.mint === coin.address);
  if (!accounts.length) return { amountText: "0", symbol };
  const decimals = accounts[0]!.decimals;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return unknown;
  if (!accounts.every((t) => t.decimals === decimals && /^\d{1,40}$/.test(t.amountRaw))) return unknown;
  const text = formatPinnedUnits(accounts.reduce((sum, t) => sum + BigInt(t.amountRaw), 0n).toString(), decimals);
  return text === "—" ? unknown : { amountText: text, symbol };
}

/** One balance line: exact digits, or a dash for unknown — never a fake zero. */
export function solMarketBalanceLine(balance: SolMarketBalance | null): string | null {
  return balance ? `${balance.amountText ?? "—"} ${balance.symbol}` : null;
}

export function solMarketBalanceText(coin: SolMarketCoin, holdings: SolMarketHoldings | null): string | null {
  return solMarketBalanceLine(solMarketBalance(coin, holdings));
}

/**
 * Whether the web Market may show this wallet's balance on a row at all.
 * Only a ready, mainnet, non-watched wallet with an address is eligible —
 * sandbox, watch and not-ready get no line, and neither does a non-Solana
 * coin. An eligible Solana row always gets one: locked, loading, failed
 * and a snapshot bound to any other address are a dash, never another
 * wallet's digits and never a zero.
 */
export function solMarketBalanceForWallet(
  coin: SolMarketCoin,
  wallet: {
    ready: boolean;
    walletNetwork: string;
    address: string | null;
    watching: boolean;
    unlocked: boolean;
    holdings: (SolMarketHoldings & { address?: string | null; loading?: boolean; error?: string | null }) | null;
  },
): SolMarketBalance | null {
  if (coin.network !== "sol" || !wallet.ready || wallet.walletNetwork !== "mainnet" || !wallet.address || wallet.watching) return null;
  const holdings = wallet.holdings;
  if (!wallet.unlocked || !holdings || holdings.loading || holdings.error || (holdings.address !== undefined && holdings.address !== wallet.address))
    return solMarketBalance(coin, null);
  return solMarketBalance(coin, holdings);
}

/**
 * Quick amounts for the coin screen's Buy/Sell, or none. Percentages only
 * ever come from a balance the app already proved (Home's or the Market
 * mount's one shared read, a proven non-zero pinned holding) — this
 * function reads nothing and never guesses — and they are shares of what
 * may actually trade: a buy keeps the fixed DeDust gas plus the fee
 * reserve back, and both sides stop at the
 * beta cap, so "Max" is the cap when the cap binds. An unknown GRAM balance
 * (no proven read yet, or it failed) gets plain fixed sizes well under the
 * cap; the explicit quote tap still re-reads both balances and refuses
 * what the wallet cannot cover. An unknown holding gets no sell shortcuts.
 * Junk, zero and too-small balances get none rather than a dead button.
 */
export type TradeQuickAmount = { label: string; value: string };
export function tradeQuickAmounts(args: {
  entry: TradableJetton;
  direction: DedustDirection;
  /** Proven GRAM balance as a decimal string; null/undefined = unknown. */
  gramBalance?: string | null;
  /** Proven non-zero pinned holding in elementary units, if a read proved one. */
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
  const spendable = nano - (args.entry.venue === "stonfi" ? STONFI_BUY_GAS_NANO : DEDUST_NATIVE_GAS_NANO) - TON_FEE_RESERVE_NANO;
  return shares(spendable < DEDUST_TRADE_CAP_NANO ? spendable : DEDUST_TRADE_CAP_NANO, 9);
}

/**
 * UI cap check on the exact keypad string, through the same BigInt parsers
 * the quote uses. Over-cap is a plain refusal and Get quote disables —
 * never a clamp, never float. Zero/junk returns null here because the
 * panel already disables/refuses those; prepare and the signer still run
 * their own cap check on the units they would sign.
 */
export function tradeCapError(entry: TradableJetton, direction: DedustDirection, amount: string): string | null {
  const units = direction === "TON_TO_JETTON" ? parseTonAmount(amount) : parsePinnedAmount(amount, entry.decimals);
  if (units === null) return null;
  if (direction === "TON_TO_JETTON" && units > DEDUST_TRADE_CAP_NANO)
    return `Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM per trade.`;
  if (direction === "JETTON_TO_TON" && units > entry.jettonCapUnits)
    return `Beta cap: up to ${entry.jettonCapText} ${entry.symbol} per trade.`;
  return null;
}

/**
 * Balances already proved, kept in memory for the Market tab.
 * Joe's phone showed why: FISH opened from Market said "Balance checked
 * at quote" with dash cards, DUREV opened from Home proved 0 GRAM — the
 * Market tab simply never received Home's read. Home remembers its own
 * proven GRAM/holdings keyed to the active wallet, and Market reuses a
 * complete same-wallet snapshot as-is; only a missing or partial one
 * earns the Market mount's one shared read (use-market-ton-balances.ts,
 * Home's own three reads, never one per coin), merged back in here. A lock
 * clears it, another wallet never sees it, nothing is persisted, and the
 * quote tap still re-reads both balances before anything can sign.
 * Holdings keep proven zeros; a missing coin is unknown, never a
 * claimed zero. A read sequence guards refreshes: a newer snapshot
 * replaces the old one whole, and a stale one can never overwrite it.
 */
export type ProvenTonBalances = { gramBalance: string | null; holdings: PinnedMarketHoldings };
let provenTon: { wallet: string; seq?: number } & ProvenTonBalances | null = null;

export function rememberProvenTonBalances(args: {
  wallet?: string | null;
  unlocked: boolean;
  gramBalance?: string | null;
  holdings?: PinnedMarketHoldings;
  /** Home's refresh count for this read; lower than the stored one is stale. */
  seq?: number;
}): void {
  if (!args.unlocked) { provenTon = null; return; }
  if (!args.wallet) return;
  const gram = typeof args.gramBalance === "string" && /^\d{1,12}(\.\d{1,9})?$/.test(args.gramBalance) ? args.gramBalance : null;
  if (gram === null && args.holdings === undefined) return;
  const same = provenTon?.wallet === args.wallet ? provenTon : null;
  if (same && args.seq !== undefined && same.seq !== undefined && args.seq < same.seq) return;
  // A newer refresh is a new snapshot: parts still loading read unknown,
  // never the previous refresh's balance dressed as current.
  const old = same && !(args.seq !== undefined && same.seq !== undefined && args.seq > same.seq) ? same : null;
  const holdings: PinnedMarketHoldings = {};
  if (args.holdings !== undefined) {
    for (const entry of MARKET_JETTONS) {
      const units = args.holdings[entry.id];
      if (typeof units === "string" && /^\d{1,40}$/.test(units)) holdings[entry.id] = BigInt(units).toString();
    }
  }
  provenTon = {
    wallet: args.wallet,
    gramBalance: gram ?? old?.gramBalance ?? null,
    holdings: args.holdings !== undefined ? holdings : old?.holdings ?? {},
    seq: args.seq ?? old?.seq,
  };
}

/** A settled Market trade makes the read stale; drop it until a fresh read proves balances. */
export function forgetProvenTonBalances(): void { provenTon = null; }

export function provenTonBalances(wallet: string | null | undefined, unlocked: boolean): ProvenTonBalances | null {
  if (!unlocked) { provenTon = null; return null; }
  if (!wallet || provenTon?.wallet !== wallet) return null;
  return { gramBalance: provenTon.gramBalance, holdings: { ...provenTon.holdings } };
}

const validGram = (v: unknown): v is string => typeof v === "string" && /^\d{1,12}(\.\d{1,9})?$/.test(v);
const validUnits = (v: unknown): v is string => typeof v === "string" && /^\d{1,40}$/.test(v);

/**
 * Whether a Market mount still needs its one shared balance read. Only a
 * complete snapshot — a valid GRAM balance AND a valid digit balance for
 * every MARKET_JETTONS pin, proven zeros included — needs none. Null,
 * empty, a missing pin, junk or an invalid GRAM balance all need the
 * read; completeness is never assumed from a partial Home snapshot.
 */
export function tonMarketBalancesNeedRead(proven: ProvenTonBalances | null | undefined): boolean {
  if (!proven || !validGram(proven.gramBalance)) return true;
  return MARKET_JETTONS.some((entry) => !validUnits(proven.holdings?.[entry.id]));
}

/**
 * One snapshot from the snapshot a mount started with and what its shared
 * read proved. A valid fresh part always wins, a fresh "0" included — a
 * coin spent since Home read it must not keep Home's old digits — while a
 * failed, missing or junk fresh part keeps the valid base part rather
 * than flashing a dash over a proven balance. Only MARKET_JETTONS ids
 * survive, units are normalised digits, and nothing is manufactured: a
 * part neither side proved stays missing (GRAM null), never a zero.
 */
export function mergeTonMarketBalances(
  base: ProvenTonBalances | null | undefined,
  fresh: { gramBalance?: string | null; holdings?: PinnedMarketHoldings } | null | undefined,
): ProvenTonBalances {
  const holdings: PinnedMarketHoldings = {};
  for (const entry of MARKET_JETTONS) {
    const freshUnits = fresh?.holdings?.[entry.id];
    const baseUnits = base?.holdings?.[entry.id];
    const units = validUnits(freshUnits) ? freshUnits : validUnits(baseUnits) ? baseUnits : undefined;
    if (units !== undefined) holdings[entry.id] = BigInt(units).toString();
  }
  const freshGram = fresh?.gramBalance;
  const baseGram = base?.gramBalance;
  return {
    gramBalance: validGram(freshGram) ? freshGram : validGram(baseGram) ? baseGram : null,
    holdings,
  };
}

/**
 * How old a stale answer is, in plain words, or null when its time is
 * missing or junk — an age is never invented. A time slightly ahead of
 * this clock (the server tolerates a few minutes) reads as just loaded,
 * never negative; hours carry their minutes, so 1h59m is never rounded
 * down to a younger-looking "1 hour".
 */
export function marketStaleAgeText(updatedAt: number | undefined, now = Date.now()): string | null {
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0 || !Number.isFinite(now)) return null;
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""} ago`;
  }
  const days = Math.floor(minutes / (24 * 60));
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/**
 * The stale warning for one feed, age included, or null for a fresh or
 * unavailable one. One wording for the list's status line and the coin
 * sheet, so a price can never look live in one place and old in another.
 * TON's updatedAt is when the pinned jettons actually came from upstream
 * (GRAM is read separately), so this is never shown on the GRAM sheet.
 */
export function telegramMarketStaleNotice(feed: { stale?: boolean; unavailable?: boolean; updatedAt?: number } | null, now = Date.now()): string | null {
  if (!feed?.stale || feed.unavailable) return null;
  const age = marketStaleAgeText(feed.updatedAt, now);
  return age
    ? `Showing the last prices we could load, from ${age}. They may be out of date.`
    : "Showing the last prices we could load. They may be out of date.";
}

/** Honest feed state line: stale (with its age) and unavailable are said out loud, sources are credited. */
export function telegramMarketStatus(feed: { stale?: boolean; unavailable?: boolean; sources?: string[]; updatedAt?: number } | null, now = Date.now()): string {
  if (!feed || feed.unavailable) return "Market prices are unavailable right now. Try again in a moment.";
  const names = (feed.sources ?? []).map((s) => (s === "geckoterminal" ? "GeckoTerminal" : s === "dexscreener" ? "DexScreener" : s));
  const credit = names.length ? `Prices from ${names.join(" and ")}.` : "Prices from the market feed.";
  const stale = telegramMarketStaleNotice(feed, now);
  return stale ? `${stale} ${credit}` : credit;
}

/**
 * The one coin in the Market tab's banner, or null (Joe, 2026-12-13:
 * something separating the search bar from the list). Data-driven, never
 * a sponsor or a hardcoded partner: the pinned tradable jetton with the
 * largest 24h GAIN in the feed Market already loaded — no new read, and
 * the rows are rebuilt through telegramMarketCoins here, so only an
 * exact pinned master priced from its exact pinned pool can ever qualify,
 * whatever a caller handed in. The slide's art is a charging bull, so a
 * loser can never headline it however far it fell (Joe's phone,
 * 2026-12-13: NOT -2.4% under the bull while FISH was +1.9%), and the
 * label says Top gainer, not Top mover. A real positive price AND a gain
 * that still shows above zero at the banner's one decimal are both
 * required; all red, flat, or only +0.0% gets no slide and the carousel
 * starts at Jetton Check. Ties keep pinned-table order, so the same feed
 * always picks the same coin. Searching, a stale feed and an unavailable
 * feed get no banner at all: results are never pushed down, and old
 * prices are never dressed up as today's gainer. GRAM is not a candidate
 * — it already leads the list with its own coin screen, and the feed
 * carries no honest native 24h for it.
 */
export function tonMarketBannerCoin(
  coins: readonly MarketCoin[],
  feed: { stale?: boolean; unavailable?: boolean } | null,
  query: string,
): MarketCoin | null {
  if (!feed || feed.stale || feed.unavailable || query.trim()) return null;
  let best: MarketCoin | null = null;
  for (const coin of telegramMarketCoins(coins, "ton")) {
    const tid = tradableJettonIdForCoin(coin); if (!tid || tid === "volya") continue; // thin v2.1 meme never headlines
    if (coin.priceUsd === null || !Number.isFinite(coin.priceUsd) || coin.priceUsd <= 0) continue;
    if (coin.change24hPct === null || !Number.isFinite(coin.change24hPct)) continue;
    // Gainers only, and only a gain the banner can actually show: +0.04%
    // prints +0.0%, which is not a top gainer under a bull.
    if (Number(coin.change24hPct.toFixed(1)) <= 0) continue;
    if (!best || coin.change24hPct > best.change24hPct!) best = coin;
  }
  return best;
}

/**
 * The Market header chip's amount, or null (Joe, 2026-12-13: the GRAM
 * price there looked like a balance — the price already sits on the GRAM
 * row). Only a proven same-wallet GRAM balance may be handed in
 * (provenTonBalances above), so locked, another wallet and a failed or
 * still-loading read arrive as null and the chip hides: no fake zero and
 * no price fallback. A proven zero is real and shows 0. String work only, never
 * a float: the exact digits keep their value, with commas added and
 * padding zeros dropped, so 0.000000001 never rounds away.
 */
export function tonMarketYourGramText(balance: string | null | undefined): string | null {
  if (typeof balance !== "string" || !/^\d{1,12}(\.\d{1,9})?$/.test(balance)) return null;
  const [whole = "0", fraction = ""] = balance.split(".");
  const digits = whole.replace(/^0+(?=\d)/, "");
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const rest = fraction.replace(/0+$/, "");
  return rest ? `${grouped}.${rest}` : grouped;
}

/** Rows on TON Home: GRAM plus every Market pin (tradable), nothing else. */
export const TON_HOME_MARKET_LIMIT = 13;
/** A search filters those same rows; the bound stays so the preview can never grow past the table. */
export const TON_HOME_MARKET_SEARCH_LIMIT = 13;

/**
 * TON Home market rows, from the same cached TON feed as the Market tab. Same rules:
 * GRAM plus the pinned tradable table only, local search only. No query shows
 * all twelve; a query filters them (a pasted unpinned contract gets Jetton
 * Check in the UI, never a row).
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
export const TON_NATIVE_LOGO = "/tokens/gram-v2.svg";
export const SOL_HOME_LOGO = "/networks/sol.svg";
/** The in-repo Tether logo, earned only by the pinned USDT master. */
export const TON_USDT_LOGO = "/tokens/usdt.webp";
/**
 * VOLYA coin mark, earned only by the pinned VOLYA master. Team-supplied by
 * Brett Pitt on 2026-12-15 for the VOLYA Market listing, coin-mark use only,
 * never SolPortal marketing and not a Telegram endorsement; removable here.
 * The feed's picture for this coin was wrong on Joe's phone, and identity
 * validation never validates a third-party image_url.
 */
export const TON_VOLYA_LOGO = "/tokens/volya.webp";

/**
 * Picture for one Telegram Market row. The native TON logo is earned by native
 * identity on the TON network only, and the local Tether and VOLYA marks only
 * by their pinned masters, so a jetton calling itself TON, GRAM, USDT or
 * VOLYA keeps its own feed picture (or initials) and can never inherit a real
 * logo. Other pinned jettons use their own feed row's picture; no feed row
 * means initials, never a symbol lookup.
 */
export function telegramCoinLogo(coin: Pick<MarketCoin, "network" | "native" | "image"> & { address?: string | null }): string | null {
  if (coin.network === "ton" && coin.native) return TON_NATIVE_LOGO;
  if (tradableJettonIdForCoin({ ...coin, address: coin.address ?? null }) === "usdt") return TON_USDT_LOGO;
  if (marketJettonIdForCoin({ ...coin, address: coin.address ?? null }) === "volya") return TON_VOLYA_LOGO;
  return coin.image;
}

/**
 * Telegram Market price. A positive price is never shown as zero, and a
 * tiny one never becomes a wall of zeros: FISH at $0.0000000022 on Joe's
 * phone reads $0.0₈22 (the subscript counts the zeros after the point).
 * Three significant digits, trailing zeros trimmed; the chart axis asks
 * for more below so neighbouring ticks stay distinct. Display only — the
 * quote still comes from the pinned pool's exact units. Telegram only;
 * the web Market keeps its own formatter untouched.
 */
const SUBSCRIPT = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];

function priceWithSignificant(value: number, significant: number, keepTrailing: boolean): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  let exponent = Math.floor(Math.log10(abs));
  let mantissa = abs / 10 ** exponent;
  // Round first, then carry 9.99… -> 10.0 into the next exponent.
  mantissa = Number(mantissa.toFixed(significant - 1));
  if (mantissa >= 10) { mantissa /= 10; exponent += 1; }
  if (abs < 0.0001 && exponent < -3) {
    let digits = mantissa.toFixed(significant - 1).replace(".", "");
    if (!keepTrailing) digits = digits.replace(/0+$/, "") || "0";
    const zeros = String(-exponent - 1).split("").map((d) => SUBSCRIPT[Number(d)]).join("");
    return `${sign}$0.0${zeros}${digits}`;
  }
  const decimals = Math.max(0, significant - 1 - exponent);
  let text = (mantissa * 10 ** exponent).toFixed(decimals);
  if (!keepTrailing && text.includes(".")) text = text.replace(/0+$/, "").replace(/\.$/, "");
  const [whole, frac] = text.split(".");
  return `${sign}$${Number(whole).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

export function telegramPriceText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0.00";
  if (Math.abs(value) >= 1) return formatUsd(value);
  // $0.01-$1 needs real digits: UTYA read $0.02 over a $0.01709-$0.01843 axis.
  if (Math.abs(value) >= 0.01) return priceWithSignificant(value, 4, false);
  return priceWithSignificant(value, 3, false);
}

/**
 * Chart axis labels that cannot repeat: precision rises (4 to 9
 * significant digits) until every tick reads differently, so a thin
 * FISH range or a flat USDT range never draws the same label twice.
 * Identical input ticks (a degenerate axis) stay identical — precision
 * cannot invent a difference that is not there.
 */
export function chartAxisPriceTexts(values: readonly number[]): string[] {
  const distinct = new Set(values).size;
  for (let significant = 4; significant <= 9; significant++) {
    const texts = values.map((v) => (Number.isFinite(v) && v !== 0 ? priceWithSignificant(v, significant, true) : telegramPriceText(v)));
    if (new Set(texts).size >= distinct || significant === 9) return texts;
  }
  return values.map((v) => telegramPriceText(v));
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
