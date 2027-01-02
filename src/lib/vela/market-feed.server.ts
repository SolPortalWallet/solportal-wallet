// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Multichain market list. GeckoTerminal first, DexScreener when that comes back
 * empty. Results cached ~45s. The Instaswap catalog (GET /tokens, which carries
 * contract_address; tokens-lite does not) is cached for an hour.
 * Off Solana, coins that are not on that list are dropped.
 */
import { asArray, asRecord, asString } from "@/lib/vela/helius-parse";
import { indexInstaswap, parseInstaswapTokens, type InstaswapIndex } from "@/lib/vela/instaswap-match";
import {
  filterSwappable,
  nativeCoins,
  isMarketTab,
  parseDexPairs,
  parseGeckoPools,
  withNatives,
  type MarketCoin,
  type MarketTab,
} from "@/lib/vela/market-coins";
import { ALL_NETWORK, ALL_NETWORK_PARTS, dexChain, geckoSlug, isNetworkId, mergeNetworks, type MarketNetworkInfo } from "@/lib/vela/market-networks";
import { TOKENS } from "@/lib/vela/tokens";
import { isXchainChainId } from "@/lib/vela/xchain-targets";
import { BIG_NATIVE_STAT_SOURCES, enrichBigNativeCoins } from "@/lib/vela/market-native-stats";
import { clearBigNativeStatsCache, loadBigNativeStats } from "@/lib/vela/market-native-stats.server";
import { feedCacheTtlMs } from "@/lib/vela/market-stats-retry";
import { withTransientRetry } from "@/lib/retry-429.server";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { ECOSYSTEM_TOP30_BOARD, parseJupiterVerifiedTop30 } from "@/lib/vela/ecosystem-top30";
import { jupHeaders, JUP_BASE } from "@/lib/vela/jupiter-api.server";

const INSTASWAP_TOKENS = "https://walletlessapi.instaswap.com/tokens";
const GECKO = "https://api.geckoterminal.com/api/v2/networks";
const DEX_BOOSTS = "https://api.dexscreener.com/token-boosts/top/v1";
const DEX_TOKENS = "https://api.dexscreener.com/tokens/v1";

const FEED_TTL_MS = 45_000;
const LIST_TTL_MS = 60 * 60_000;
const FAIL_TTL_MS = 5_000; // after bounded retries; Try again should not sit out a long failure cache
// The verified set is the whole tag list (not paginated), so the parsed
// top 30 is cached longer than a feed page; a last-good copy may serve
// for up to an hour rather than ever falling back to unverified pools.
const TOP30_TTL_MS = 5 * 60_000;
const TOP30_MAX_STALE_MS = 60 * 60_000;
const JUPITER_VERIFIED_URL = `${JUP_BASE}/tokens/v2/tag?query=verified`;

const SOL_VERIFIED = new Set(TOKENS.map((token) => token.mint));

type Stamp<T> = { at: number; value: T };

export type MarketCoinFeed = {
  network: string;
  tab: MarketTab;
  coins: MarketCoin[];
  networks: Array<Pick<MarketNetworkInfo, "id" | "name" | "icon">>;
  updatedAt: number;
  stale: boolean;
  unavailable: boolean;
  sources: string[];
};

let listCache: Stamp<InstaswapIndex> | null = null;
let listInflight: Promise<InstaswapIndex | null> | null = null;
let top30Cache: Stamp<MarketCoin[]> | null = null;
let top30Inflight: Promise<MarketCoin[]> | null = null;
const geckoCache = new Map<string, Stamp<unknown | null>>();
const geckoInflight = new Map<string, Promise<unknown | null>>();
const feedCache = new Map<string, Stamp<MarketCoinFeed>>();
const feedInflight = new Map<string, Promise<MarketCoinFeed>>();

export function clearMarketCoinCache(): void {
  listCache = null;
  listInflight = null;
  top30Cache = null;
  top30Inflight = null;
  geckoCache.clear();
  geckoInflight.clear();
  feedCache.clear();
  feedInflight.clear();
  clearBigNativeStatsCache();
}

/** Read-only upstream GET, bounded per attempt, 429/5xx/network retried (phone: one unretried GeckoTerminal 429 on a cold cache read as "prices unavailable"). */
async function getJson(url: string, timeoutMs = 5_000): Promise<unknown | null> {
  try {
    const res = await withTransientRetry(async () => {
      if (!(await spendUpstream(url))) return new Response(null, { status: 403 }); // shared ceiling: no retry, DexScreener/stale fallback
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try { return await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } }); }
      finally { clearTimeout(timer); }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function loadIndex(): Promise<InstaswapIndex | null> {
  const now = Date.now();
  if (listCache && now - listCache.at < LIST_TTL_MS) return listCache.value;
  if (listInflight) return listInflight;
  listInflight = getJson(INSTASWAP_TOKENS, 6_000)
    .then((payload) => {
      if (!payload) return listCache?.value ?? null;
      const index = indexInstaswap(parseInstaswapTokens(payload));
      if (!index.tokens.length) return listCache?.value ?? null;
      listCache = { at: Date.now(), value: index };
      return index;
    })
    .finally(() => {
      listInflight = null;
    });
  return listInflight;
}

/**
 * Fixed GeckoTerminal pools URL for a known slug, tab and page. Exported for the
 * Telegram-only TON feed, which reads a second page of the same list; the slug is
 * always a fixed map value and the page a small integer, never raw user input.
 */
export function geckoUrl(slug: string, tab: MarketTab, page = 1): string {
  const base = `${GECKO}/${slug}`;
  if (tab === "top") return `${base}/pools?include=base_token&page=${page}&sort=h24_volume_usd_desc`;
  if (tab === "surge") return `${base}/pools?include=base_token&page=${page}&sort=h24_price_change_percentage_desc`;
  return `${base}/trending_pools?include=base_token&page=${page}&duration=1h`;
}

/** The cached first GeckoTerminal page this feed already loads, shared so Telegram does not refetch it. */
export function loadGeckoFirstPage(slug: string, tab: MarketTab): Promise<unknown | null> {
  return loadGecko(slug, tab);
}

/** Native rows from the cached Instaswap catalog only — no pool/discovery call.
 * Telegram TON prices its pinned jettons itself and must not spend a trending
 * GeckoTerminal call just to learn GRAM's Instaswap price. Web feed unchanged. */
export async function loadNativeMarketCoins(network: string): Promise<MarketCoin[]> {
  const index = await loadIndex();
  return index ? nativeCoins(index, network) : [];
}

async function loadGecko(slug: string, tab: MarketTab): Promise<unknown | null> {
  const key = `${slug}:${tab}`;
  const now = Date.now();
  const hit = geckoCache.get(key);
  if (hit && now - hit.at < (hit.value ? FEED_TTL_MS : FAIL_TTL_MS)) return hit.value;
  const running = geckoInflight.get(key);
  if (running) return running;
  const job = (async () => {
    let payload = await getJson(geckoUrl(slug, tab));
    if (!payload && tab === "surge") payload = await getJson(geckoUrl(slug, "trending"));
    geckoCache.set(key, { at: Date.now(), value: payload });
    return payload;
  })().finally(() => geckoInflight.delete(key));
  geckoInflight.set(key, job);
  return job;
}

async function loadDex(network: string): Promise<MarketCoin[]> {
  const chain = dexChain(network);
  if (!chain) return [];
  const boosts = await getJson(DEX_BOOSTS);
  const addresses: string[] = [];
  const seen = new Set<string>();
  for (const item of asArray(boosts)) {
    const rec = asRecord(item);
    if ((asString(rec?.chainId) ?? "").toLowerCase() !== chain) continue;
    const address = asString(rec?.tokenAddress);
    if (!address || seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    addresses.push(address);
    if (addresses.length >= 30) break;
  }
  if (!addresses.length) return [];
  const pairs = await getJson(`${DEX_TOKENS}/${chain}/${addresses.map(encodeURIComponent).join(",")}`);
  return parseDexPairs(pairs, network);
}

function markSolana(coins: MarketCoin[]): MarketCoin[] {
  return coins.map((coin) => (coin.network === "sol" && coin.address && SOL_VERIFIED.has(coin.address) ? { ...coin, verified: true } : coin));
}

/**
 * Web ECOSYSTEM top 30: Jupiter's verified set ranked by market cap (see
 * ecosystem-top30.ts). One budgeted Jupiter call per cache window, shared
 * by every tab and both twins (live + Practice read the same feed). A
 * denied budget or a failed call serves the bounded last-good copy or
 * nothing — never the unverified pool list, which is the bug Joe saw.
 */
async function loadSolanaTop30(): Promise<MarketCoin[]> {
  const now = Date.now();
  if (top30Cache && now - top30Cache.at < TOP30_TTL_MS) return top30Cache.value;
  if (top30Inflight) return top30Inflight;
  const lastGood = () => (top30Cache && Date.now() - top30Cache.at < TOP30_MAX_STALE_MS ? top30Cache.value : []);
  top30Inflight = (async () => {
    if (!(await spendUpstream(JUPITER_VERIFIED_URL))) return lastGood();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(JUPITER_VERIFIED_URL, { signal: controller.signal, headers: jupHeaders() });
      if (!res.ok) return lastGood();
      const coins = parseJupiterVerifiedTop30(await res.json());
      if (!coins.length) return lastGood();
      top30Cache = { at: Date.now(), value: coins };
      return coins;
    } catch {
      return lastGood();
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    top30Inflight = null;
  });
  return top30Inflight;
}

async function coinsFor(network: string, tab: MarketTab, index: InstaswapIndex | null, board: string | null): Promise<{ coins: MarketCoin[]; sources: string[] }> {
  // Web ECOSYSTEM board only (board=top30): Solana is the verified top 30
  // on every tab; the tab/sort chips reorder inside that universe. Without
  // the opt-in (Telegram's Solana list) the pool feed is unchanged.
  if (network === "sol" && board === ECOSYSTEM_TOP30_BOARD) {
    const coins = await loadSolanaTop30();
    return { coins, sources: coins.length ? ["jupiter"] : [] };
  }
  const sources: string[] = [];
  const slug = geckoSlug(network);
  let coins: MarketCoin[] = [];
  if (slug) {
    const payload = await loadGecko(slug, tab);
    if (payload) {
      coins = parseGeckoPools(payload, network);
      if (coins.length) sources.push("geckoterminal");
    }
  }
  if (!coins.length && network !== "btc") {
    const dex = await loadDex(network);
    if (dex.length) {
      coins = dex;
      sources.push("dexscreener");
    }
  }
  if (network === "sol") return { coins: markSolana(coins), sources };
  if (!index) return { coins: [], sources };
  const filtered = withNatives(filterSwappable(coins, index), index, network);
  return { coins: filtered, sources };
}

/**
 * Picker list. Off Solana a coin only shows when Swap to other chains can open it, and the sheet
 * only speaks its own chains (isXchainChainId). Every other Instaswap network (Arbitrum, Worldchain…)
 * always came back empty, so it stays out of the picker until the sheet supports it.
 */
export function pickerNetworks(index: InstaswapIndex | null): MarketCoinFeed["networks"] {
  const extra: Array<{ id: string; name: string }> = [];
  if (index) {
    const seen = new Set<string>();
    for (const token of index.tokens) {
      if (seen.has(token.network) || !isXchainChainId(token.network)) continue;
      seen.add(token.network);
      extra.push({ id: token.network, name: token.networkName || token.network });
    }
  }
  return mergeNetworks(extra).map(({ id, name, icon }) => ({ id, name, icon }));
}

function networkList(index: InstaswapIndex | null): MarketCoinFeed["networks"] {
  return pickerNetworks(index);
}

function dedupe(coins: MarketCoin[]): MarketCoin[] {
  const byId = new Map<string, MarketCoin>();
  for (const coin of coins) {
    const prev = byId.get(coin.id);
    if (!prev || (coin.volume24hUsd ?? 0) > (prev.volume24hUsd ?? 0)) byId.set(coin.id, coin);
  }
  return [...byId.values()];
}

async function build(network: string, tab: MarketTab, board: string | null): Promise<MarketCoinFeed> {
  const index = await loadIndex();
  const parts = network === ALL_NETWORK ? [...ALL_NETWORK_PARTS] : [network];
  const sources = new Set<string>();
  const coins: MarketCoin[] = [];
  let unavailable = false;
  const results = await Promise.all(parts.map((part) => coinsFor(part, tab, index, board)));
  for (const result of results) {
    for (const source of result.sources) sources.add(source);
    coins.push(...result.coins);
    if (!result.coins.length && !index && parts.length === 1 && parts[0] !== "sol") unavailable = true;
  }
  // An empty verified top 30 is unavailable, not an empty board: the web
  // board shows its honest couldn't-load state with Try again.
  if (board === ECOSYSTEM_TOP30_BOARD && network === "sol" && !coins.length) unavailable = true;
  if (network !== "sol" && network !== ALL_NETWORK && !index) unavailable = true;
  // Big-four native rows carry price only from the hour-cached Instaswap
  // catalog; enrich with a proven fresh CoinGecko price/MC (same budgeted
  // call, catalog fallback) plus GeckoTerminal Vol/change (dash when
  // unknown, CoinGecko change only as fallback). Web feed only — Telegram
  // prices its own GRAM row and stays untouched. Solana rows are never
  // enriched. Same feed, so mainnet and Practice agree.
  let rows = dedupe(coins).slice(0, 80);
  // Network + exact address identity (mirror enrichBigNativeCoins): a
  // same-address row on another chain never spends stats budget.
  const bigNatives = rows.filter((c) => c.xchainTarget && c.network === c.xchainTarget.split(".")[0] && BIG_NATIVE_STAT_SOURCES[c.xchainTarget] && (c.native || (c.address && c.address.toLowerCase() === BIG_NATIVE_STAT_SOURCES[c.xchainTarget]!.address.toLowerCase())));
  if (bigNatives.length) {
    try {
      const priceByTarget: Record<string, number | null> = {};
      for (const coin of bigNatives) priceByTarget[coin.xchainTarget!] = coin.priceUsd;
      const { stats, quotes } = await loadBigNativeStats(bigNatives.map((c) => c.xchainTarget!), priceByTarget);
      const enriched = enrichBigNativeCoins(rows, stats, quotes);
      // Attribute each source only for the fields it actually filled: a
      // 24h change GeckoTerminal dashed and CoinGecko filled is CoinGecko's.
      enriched.forEach((c, i) => {
        const before = rows[i]!;
        if (c === before) return;
        const gtChange24h = c.xchainTarget ? stats[c.xchainTarget]?.change24hPct ?? null : null;
        const cgQuote = c.xchainTarget ? quotes[c.xchainTarget] ?? null : null;
        if (
          (cgQuote && (c.priceUsd !== before.priceUsd || c.marketCapUsd !== before.marketCapUsd)) ||
          (c.change24hPct !== before.change24hPct && gtChange24h === null)
        ) sources.add("coingecko");
        if (!cgQuote && c.marketCapUsd !== before.marketCapUsd && c.xchainTarget && stats[c.xchainTarget]?.tokenMarketCapUsd) sources.add("geckoterminal");
        if (
          c.volume1hUsd !== before.volume1hUsd || c.volume24hUsd !== before.volume24hUsd ||
          c.change1hPct !== before.change1hPct ||
          c.txns24h !== before.txns24h || c.liquidityUsd !== (before.liquidityUsd ?? null) ||
          (c.change24hPct !== before.change24hPct && gtChange24h !== null)
        ) sources.add("geckoterminal");
      });
      rows = enriched;
    } catch {
      // Stats are decoration on a priced row: dash, never a broken feed.
    }
  }
  return {
    network,
    tab,
    coins: rows,
    networks: networkList(index),
    updatedAt: Date.now(),
    stale: false,
    unavailable,
    sources: [...sources],
  };
}

export async function loadMarketCoins(networkRaw: string, tabRaw: string, boardRaw?: string | null): Promise<MarketCoinFeed> {
  const network = isNetworkId(networkRaw) ? networkRaw : ALL_NETWORK;
  const tab: MarketTab = isMarketTab(tabRaw) ? tabRaw : "trending";
  // Only the exact opt-in switches Solana to the verified top 30; any
  // other value is the legacy feed, so a junk param can never widen it.
  const board = boardRaw === ECOSYSTEM_TOP30_BOARD ? ECOSYSTEM_TOP30_BOARD : null;
  const key = `${network}:${tab}:${board ?? ""}`;
  const now = Date.now();
  const hit = feedCache.get(key);
  // A feed whose enriched rows still dash Vol (transient GeckoTerminal
  // leg failure) caches only briefly, so the next look can heal instead
  // of serving dashes for the full TTL (Joe, 2027-01-02 BNB Chain).
  if (hit && now - hit.at < feedCacheTtlMs(hit.value.coins)) return hit.value;
  const running = feedInflight.get(key);
  if (running) return running;
  const job = build(network, tab, board)
    .then((feed) => {
      feedCache.set(key, { at: Date.now(), value: feed });
      return feed;
    })
    .catch(() => {
      const last = feedCache.get(key);
      if (last) return { ...last.value, stale: true };
      return {
        network,
        tab,
        coins: [],
        networks: networkList(null),
        updatedAt: Date.now(),
        stale: false,
        unavailable: true,
        sources: [],
      } satisfies MarketCoinFeed;
    })
    .finally(() => feedInflight.delete(key));
  feedInflight.set(key, job);
  return job;
}
