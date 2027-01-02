// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure helpers for the multichain Market list: parse GeckoTerminal pools and
 * DexScreener pairs, keep only Instaswap-swappable coins off Solana, and sort.
 */
import { asArray, asNumber, asRecord, asString, httpImageUrl } from "@/lib/vela/helius-parse";
import { matchInstaswapCoin, xchainTargetFor, type InstaswapIndex, type InstaswapToken } from "@/lib/vela/instaswap-match";
import { chainForXchainId, isBigXchainId, type XchainDestination } from "@/lib/vela/xchain-targets";
import { OTHER_ECOSYSTEM_COINS, isBnbMarketGatedCoinId, isEthMarketCoinId, isPinnedOtherEcosystemRow, isXchainBuyableRegistryCoinId, otherEcosystemCoin, otherEcosystemDisplayName } from "@/lib/vela/other-ecosystem-registry";
import { geckoPoolDisplayStats } from "@/lib/vela/token-check";
import type { WatchItem } from "@/lib/vela/store";

export type MarketTab = "trending" | "top" | "surge";
export type MarketWindow = "1h" | "24h";
export type MarketSortKey = "popularity" | "volume" | "change";

export type MarketCoin = {
  id: string;
  network: string;
  address: string | null;
  symbol: string;
  name: string;
  image: string | null;
  decimals: number | null;
  verified: boolean;
  priceUsd: number | null;
  change1hPct: number | null;
  change24hPct: number | null;
  volume1hUsd: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  txns1h: number | null;
  txns24h: number | null;
  /** Instaswap token id ("eth.pepe") when the sheet can open this coin; null on Solana and for unswappable coins. */
  xchainTarget: string | null;
  native: boolean;
  rank: number;
  /** Exact GeckoTerminal pool this row's liquidity/txns came from (Telegram chart pool, big-native top pool, or feed pool row). */
  poolAddress?: string | null;
  /** That pool's GeckoTerminal name, for the coin-detail explain sheet. */
  poolName?: string | null;
  /** That one pool's reserve in USD, spoof-guarded; null/absent = dash, never a total. */
  liquidityUsd?: number | null;
  /**
   * Price is the hour-cached catalog fallback because every fresh leg
   * (CoinGecko quote, GeckoTerminal exact-contract price) missed: the
   * row labels it delayed instead of posing live beside fresher prices
   * for the same asset on Home (Joe, 2027-01-02 ETH $1,511 vs $1,500).
   */
  priceDelayed?: boolean;
};

export function isMarketTab(value: string | null): value is MarketTab {
  return value === "trending" || value === "top" || value === "surge";
}

function txnCount(node: Record<string, unknown> | null): number | null {
  if (!node) return null;
  const buys = asNumber(node.buys);
  const sells = asNumber(node.sells);
  if (buys === null && sells === null) return null;
  return (buys ?? 0) + (sells ?? 0);
}

function num(value: unknown): number | null {
  const n = asNumber(value);
  return n !== null && Number.isFinite(n) ? n : null;
}

/** GeckoTerminal pools (`trending_pools` or `pools`) with `include=base_token`. */
export function parseGeckoPools(payload: unknown, network: string): MarketCoin[] {
  const root = asRecord(payload);
  const tokens = new Map<string, Record<string, unknown>>();
  for (const item of asArray(root?.included)) {
    const rec = asRecord(item);
    if (asString(rec?.type) !== "token") continue;
    const id = asString(rec?.id);
    const attrs = asRecord(rec?.attributes);
    if (id && attrs) tokens.set(id, attrs);
  }
  const best = new Map<string, MarketCoin>();
  let rank = 0;
  for (const item of asArray(root?.data)) {
    const attrs = asRecord(asRecord(item)?.attributes);
    const rel = asRecord(asRecord(item)?.relationships);
    if (!attrs) continue;
    const baseId = asString(asRecord(asRecord(rel?.base_token)?.data)?.id);
    const token = baseId ? tokens.get(baseId) : undefined;
    const address = asString(token?.address);
    if (!address) continue;
    const symbol = (asString(token?.symbol) ?? "?").toUpperCase();
    const vol = asRecord(attrs.volume_usd);
    const change = asRecord(attrs.price_change_percentage);
    const tx = asRecord(attrs.transactions);
    const id = `${network}:${address.toLowerCase()}`;
    // This row IS one GeckoTerminal pool with the token proven as its
    // base side: its reserve is that pool's liquidity, spoof-guarded.
    const tx24 = asRecord(tx?.h24);
    const display = geckoPoolDisplayStats({
      reserveUsd: num(attrs.reserve_in_usd),
      volume24hUsd: num(vol?.h24),
      buys24h: num(tx24?.buys),
      sells24h: num(tx24?.sells),
    });
    // eslint-disable-next-line no-control-regex -- strip control chars from upstream pool names
    const poolNameRaw = asString(attrs.name)?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    const coin: MarketCoin = {
      id,
      network,
      address,
      symbol,
      name: asString(token?.name) ?? symbol,
      image: httpImageUrl(token?.image_url),
      decimals: num(token?.decimals),
      verified: false,
      priceUsd: num(attrs.base_token_price_usd),
      change1hPct: num(change?.h1),
      change24hPct: num(change?.h24),
      volume1hUsd: num(vol?.h1),
      volume24hUsd: num(vol?.h24),
      marketCapUsd: num(attrs.market_cap_usd) ?? num(attrs.fdv_usd),
      txns1h: txnCount(asRecord(tx?.h1)),
      txns24h: txnCount(asRecord(tx?.h24)),
      xchainTarget: null,
      native: false,
      rank,
      liquidityUsd: display.poolLiquidityUsd,
      poolAddress: display.poolLiquidityUsd !== null ? asString(attrs.address) : null,
      poolName: display.poolLiquidityUsd !== null && poolNameRaw ? poolNameRaw.slice(0, 64) : null,
    };
    rank += 1;
    const prev = best.get(id);
    if (!prev || (coin.volume24hUsd ?? 0) > (prev.volume24hUsd ?? 0)) best.set(id, { ...coin, rank: prev?.rank ?? coin.rank });
  }
  return [...best.values()].sort((a, b) => a.rank - b.rank);
}

/** DexScreener `/tokens/v1/{chain}/{addresses}` pair list. Most liquid pair per base token. */
export function parseDexPairs(payload: unknown, network: string): MarketCoin[] {
  const best = new Map<string, { liq: number; coin: MarketCoin }>();
  let rank = 0;
  for (const item of asArray(payload)) {
    const pair = asRecord(item);
    if (!pair) continue;
    const base = asRecord(pair.baseToken);
    const address = asString(base?.address);
    if (!address) continue;
    const symbol = (asString(base?.symbol) ?? "?").toUpperCase();
    const liq = num(asRecord(pair.liquidity)?.usd) ?? 0;
    const vol = asRecord(pair.volume);
    const change = asRecord(pair.priceChange);
    const tx = asRecord(pair.txns);
    const info = asRecord(pair.info);
    const id = `${network}:${address.toLowerCase()}`;
    const coin: MarketCoin = {
      id,
      network,
      address,
      symbol,
      name: asString(base?.name) ?? symbol,
      image: httpImageUrl(info?.imageUrl),
      decimals: null,
      verified: false,
      priceUsd: num(pair.priceUsd),
      change1hPct: num(change?.h1),
      change24hPct: num(change?.h24),
      volume1hUsd: num(vol?.h1),
      volume24hUsd: num(vol?.h24),
      marketCapUsd: num(pair.marketCap) ?? num(pair.fdv),
      txns1h: txnCount(asRecord(tx?.h1)),
      txns24h: txnCount(asRecord(tx?.h24)),
      xchainTarget: null,
      native: false,
      rank,
      // No liquidityUsd here: pool liquidity is GeckoTerminal-only, so a
      // DexScreener-sourced row dashes it rather than mixing sources.
    };
    rank += 1;
    const prev = best.get(id);
    if (!prev || liq >= prev.liq) best.set(id, { liq, coin: { ...coin, rank: prev?.coin.rank ?? coin.rank } });
  }
  return [...best.values()].sort((a, b) => a.coin.rank - b.coin.rank).map((entry) => entry.coin);
}

/** Swap-sheet destination for a market coin, or null when the tap must fall back to the toast. ETH Market 5 coins swap with ETH on Uniswap, so they never become an Instaswap/SOL destination. */
export function xchainDestinationForCoin(coin: MarketCoin): XchainDestination | null {
  // ETH Market 5 swaps with ETH on Uniswap and BNB Market 5 is
  // gated: neither ever becomes a SOL-in swap destination.
  if (!coin.xchainTarget || isEthMarketCoinId(coin.xchainTarget) || isBnbMarketGatedCoinId(coin.xchainTarget)) return null;
  const chain = chainForXchainId(coin.xchainTarget);
  if (!chain) return null;
  return { id: coin.xchainTarget, chain, symbol: coin.symbol, name: coin.name, native: coin.native };
}

function decorate(coin: MarketCoin, hit: InstaswapToken): MarketCoin {
  const target = xchainTargetFor(hit);
  // Renamed coin, native identity only: a jetton calling itself TON/GRAM is not native and keeps its feed label/logo.
  const gram = coin.network === "ton" && hit.native && (target === "ton.ton" || target === "ton.gram");
  return { ...coin, ...(gram ? { symbol: "GRAM", name: "Gram" } : {}), xchainTarget: target, verified: target !== null || coin.verified, native: hit.native };
}

/**
 * Solana stays unfiltered (Jupiter). Every other network keeps only the big
 * natives (Joe, 2026-12-22) plus pinned registry coins on exact contract
 * (Ethereum stables Batch 1; BNB Market 5). Random other-chain tokens
 * (CAP on BNB Chain) and copycat stablecoins are dropped here, mainnet
 * and Practice alike (same feed), so the list, the tap and the server
 * gate can never disagree.
 */
export function filterSwappable(coins: MarketCoin[], index: InstaswapIndex): MarketCoin[] {
  const out: MarketCoin[] = [];
  for (const coin of coins) {
    if (coin.network === "sol") {
      out.push(coin);
      continue;
    }
    const hit = matchInstaswapCoin({ network: coin.network, contract: coin.address, symbol: coin.symbol }, index);
    if (!hit) continue;
    const decorated = decorate(coin, hit);
    if (!decorated.xchainTarget) continue;
    // Big natives pass; registry coins pass ONLY on exact pinned contract (copycat symbol refused).
    // ETH Market 5 rows list for the Uniswap ETH swap doors; BNB
    // Market 5 rows list for viewing/Send/Receive, doors gated.
    if (!isBigXchainId(decorated.xchainTarget) && !((isXchainBuyableRegistryCoinId(decorated.xchainTarget) || isEthMarketCoinId(decorated.xchainTarget) || isBnbMarketGatedCoinId(decorated.xchainTarget)) && isPinnedOtherEcosystemRow(coin.network, coin.address, decorated.xchainTarget))) continue;
    // ETH/BNB Market 5 wear their pinned local logo + short display
    // name, never the feed's remote art or long name: identity is
    // already exact-contract proven above, so a copycat row (dropped)
    // can never borrow the real mark, and a feed-miss day cannot drop
    // the coin to a letter or a truncated "Aster on B…".
    const pinned = isEthMarketCoinId(decorated.xchainTarget) || isBnbMarketGatedCoinId(decorated.xchainTarget) ? otherEcosystemCoin(decorated.xchainTarget) : null;
    out.push(pinned ? { ...decorated, image: pinned.icon, name: otherEcosystemDisplayName(pinned) } : decorated);
  }
  return out;
}

/** Native Instaswap coins for one network that the pool list did not already include.
 * Only big natives are returned; the feed calls this for non-Solana networks
 * only, so Solana stays unfiltered. Telegram's GRAM row rides this too. */
export function nativeCoins(index: InstaswapIndex, network: string): MarketCoin[] {
  const rows: MarketCoin[] = [];
  let rank = 500;
  const hasTonTon = index.tokens.some((t) => t.network === "ton" && t.native && xchainTargetFor(t) === "ton.ton");
  for (const token of index.tokens) {
    if (token.network !== network || !token.native) continue;
    if (/deprecated/i.test(token.symbol) || /deprecated/i.test(token.name)) continue;
    const target = xchainTargetFor(token);
    if (!target || !isBigXchainId(target)) continue;
    if (hasTonTon && target === "ton.gram") continue; // one native GRAM row; ids unchanged, ton.ton kept for Telegram
    const gram = network === "ton" && (target === "ton.ton" || target === "ton.gram");
    rows.push({
      id: `${network}:native:${token.symbol}`,
      network,
      address: null,
      symbol: gram ? "GRAM" : token.symbol,
      name: gram ? "Gram" : token.name,
      image: null,
      decimals: token.decimals,
      verified: target !== null,
      priceUsd: token.usdPrice,
      change1hPct: null,
      change24hPct: null,
      volume1hUsd: null,
      volume24hUsd: null,
      marketCapUsd: null,
      txns1h: null,
      txns24h: null,
      xchainTarget: target,
      native: true,
      rank,
    });
    rank += 1;
  }
  return rows;
}

/**
 * Pinned registry coins (Ethereum stables; ETH/BNB Market 5) the pool
 * feed did not already include. Buyable rows inject ONLY when
 * Instaswap's index carries the exact pinned contract, so the buy
 * door is real; gated Market 5 rows always inject (Home/Send/Receive
 * are real, price rides only an exact-contract hit). Symbol alone
 * never injects.
 */
export function pinnedOtherEcosystemCoins(index: InstaswapIndex, network: string): MarketCoin[] {
  const rows: MarketCoin[] = [];
  let rank = 600;
  for (const pin of OTHER_ECOSYSTEM_COINS.filter((coin) => isXchainBuyableRegistryCoinId(coin.id) || isEthMarketCoinId(coin.id) || isBnbMarketGatedCoinId(coin.id))) {
    if (pin.chain !== network) continue;
    const hit = index.byContract.get(`${network}:${pin.contract.toLowerCase()}`);
    // Buyable rows inject only on an exact-contract index match (the buy
    // door must be real). ETH/BNB Market 5 rows always inject — Home
    // already reads the balance and Send/Receive work; price rides
    // only an exact-contract index hit, else it dashes.
    if (isXchainBuyableRegistryCoinId(pin.id) && (!hit || hit.id !== pin.id)) continue;
    rows.push({
      id: `${network}:${pin.contract.toLowerCase()}`,
      network,
      address: pin.contract,
      symbol: pin.symbol,
      name: otherEcosystemDisplayName(pin),
      image: pin.icon,
      decimals: pin.decimals,
      verified: true,
      priceUsd: hit && hit.id === pin.id ? hit.usdPrice : null,
      change1hPct: null,
      change24hPct: null,
      volume1hUsd: null,
      volume24hUsd: null,
      marketCapUsd: null,
      txns1h: null,
      txns24h: null,
      xchainTarget: pin.id,
      native: false,
      rank,
    });
    rank += 1;
  }
  return rows;
}

export function withNatives(coins: MarketCoin[], index: InstaswapIndex, network: string): MarketCoin[] {
  const present = new Set(coins.filter((coin) => coin.native).map((coin) => coin.symbol));
  const extra = nativeCoins(index, network).filter((coin) => !present.has(coin.symbol));
  const presentAddresses = new Set(coins.map((coin) => coin.address?.toLowerCase()).filter(Boolean));
  const pinned = pinnedOtherEcosystemCoins(index, network).filter((coin) => !presentAddresses.has(coin.address?.toLowerCase()));
  const all = [...extra, ...pinned];
  return all.length ? [...coins, ...all] : coins;
}

function metric(coin: MarketCoin, sort: MarketSortKey, window: MarketWindow): number | null {
  if (sort === "volume") return window === "1h" ? coin.volume1hUsd : coin.volume24hUsd;
  if (sort === "change") return window === "1h" ? coin.change1hPct : coin.change24hPct;
  return window === "1h" ? coin.txns1h : coin.txns24h;
}

/** Highest metric first. Coins missing that number sink, then keep source rank. */
export function sortMarketCoins(coins: MarketCoin[], sort: MarketSortKey, window: MarketWindow): MarketCoin[] {
  return [...coins].sort((a, b) => {
    const av = metric(a, sort, window);
    const bv = metric(b, sort, window);
    if (av === null && bv === null) return a.rank - b.rank;
    if (av === null) return 1;
    if (bv === null) return -1;
    if (bv !== av) return bv - av;
    return a.rank - b.rank;
  });
}

export function defaultSort(tab: MarketTab): MarketSortKey {
  if (tab === "top") return "volume";
  if (tab === "surge") return "change";
  return "popularity";
}

/** Watchlist key: the Solana mint, or "network:address" (else "network:id") for a coin on another chain. */
export function watchKey(coin: Pick<MarketCoin, "id" | "network" | "address">): string {
  if (coin.network === "sol" && coin.address) return coin.address;
  return `${coin.network}:${coin.address ?? coin.id}`;
}

/** The watchlist entry the Market star saves, for any network. Other chains keep a price snapshot and their swap target. */
export function watchItemForCoin(coin: MarketCoin, image: string | null): Omit<WatchItem, "addedAt"> {
  const base = { mint: watchKey(coin), symbol: coin.symbol, name: coin.name, decimals: coin.decimals, image };
  if (coin.network === "sol" && coin.address) return base;
  return {
    ...base,
    network: coin.network,
    xchain: xchainDestinationForCoin(coin) ?? (isEthMarketCoinId(coin.xchainTarget)
      ? { id: coin.xchainTarget, chain: "eth" as const, symbol: coin.symbol, name: coin.name, native: false }
      : isBnbMarketGatedCoinId(coin.xchainTarget)
        ? { id: coin.xchainTarget, chain: "bsc" as const, symbol: coin.symbol, name: coin.name, native: false }
        : null),
    priceUsd: coin.priceUsd,
    change24hPct: coin.change24hPct,
    marketCapUsd: coin.marketCapUsd && coin.marketCapUsd > 0 ? coin.marketCapUsd : null,
  };
}

/**
 * A watchlist entry as a Market row (the Watchlist tab). Keys round-trip: watchKey(row) === item.mint,
 * so the row's star removes the same entry. Solana rows take live prices from the caller.
 */
export function coinFromWatchItem(item: WatchItem, live?: { priceUsd: number | null; change24hPct: number | null } | null): MarketCoin {
  const network = item.network && item.network !== "sol" ? item.network : "sol";
  const other = network !== "sol";
  const prefix = `${network}:`;
  return {
    id: other ? (item.mint.startsWith(prefix) ? item.mint.slice(prefix.length) : item.mint) : item.mint,
    network,
    address: other ? null : item.mint,
    symbol: item.symbol,
    name: item.name,
    image: item.image,
    decimals: item.decimals,
    verified: other ? Boolean(item.xchain) : false,
    priceUsd: live?.priceUsd ?? item.priceUsd ?? null,
    change1hPct: null,
    change24hPct: live?.change24hPct ?? item.change24hPct ?? null,
    volume1hUsd: null,
    volume24hUsd: null,
    marketCapUsd: item.marketCapUsd ?? null,
    txns1h: null,
    txns24h: null,
    xchainTarget: other ? (item.xchain?.id ?? null) : null,
    native: other ? Boolean(item.xchain?.native) : false,
    rank: -item.addedAt,
  };
}

/**
 * May a starred coin still list on web/Practice? Solana always; another chain
 * only when its swap target is a big native. A CAP starred before the
 * big-coins rule stops listing (and its tap can no longer buy it); the star
 * itself is left in storage, untouched.
 */
export function isBigWatchItem(item: WatchItem): boolean {
  if (!item.network || item.network === "sol") return true;
  return Boolean(item.xchain && (isBigXchainId(item.xchain.id) || isXchainBuyableRegistryCoinId(item.xchain.id) || isEthMarketCoinId(item.xchain.id) || isBnbMarketGatedCoinId(item.xchain.id)));
}
