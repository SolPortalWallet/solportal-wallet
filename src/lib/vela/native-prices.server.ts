// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server fetch for the native BNB/GRAM Home prices (see native-prices.ts for
 * identity and honesty rules). Two fixed GeckoTerminal simple-price URLs —
 * local constants only, no user input — each attempt spends the shared
 * GeckoTerminal budget, bounded at 5s, and a 429 is a hard stop for that
 * attempt (no retry loop; the next Home poll after the cache window is the
 * retry). Each coin is cached independently for 45s per ATTEMPT, success or
 * failure: a failed BNB refresh must not refetch GRAM and vice versa, and a
 * failing coin must not re-spend the shared budget (Token Check / charts /
 * Radar ride it too) on every /api/prices?native=1 call. A failed refresh
 * keeps the last value WITH its old timestamp, so the client's fresh/delayed
 * windows label it or dash it; never-priced stays unknown. Last-good quotes
 * persist in the shared store (bounded, re-validated on read) so a cold
 * instance in a budget drought shows the delayed price, not a dash. The
 * same store and bound cover ETH/BTC: their Portal-mint quotes (handed in
 * by /api/prices) persist as last-good too, so a Jupiter failure window
 * dashes no leg of the big four while a bounded quote exists (Joe,
 * 2026-12-23). An expired in-memory quote adopts a fresher stored one —
 * memory being non-empty must never hide the shared quote.
 */
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { sharedChartKv, type ChartKv } from "@/lib/vela/chart-store.server";
import {
  BSC_TOKEN_PRICE_IDS,
  BSC_TOKEN_PRICE_SOURCES,
  nativeQuoteState,
  NATIVE_PRICE_SOURCES,
  NATIVE_QUOTE_FRESH_MS,
  NATIVE_QUOTE_STALE_MS,
  NO_NATIVE_QUOTE,
  parseGeckoSimplePrice,
  parseStoredNativeQuote,
  type BigFourPriceId,
  type BscTokenPriceId,
  type NativePriceId,
  type NativeQuote,
} from "@/lib/vela/native-prices";

export type NativePriceQuote = NativeQuote & { at: number | null };
/** All four Home legs, judged by the same freshness/last-good rules. */
export type NativePrices = Record<BigFourPriceId, NativePriceQuote> & {
  /** BNB Market 5 token legs, keyed by registry id, same rules. */
  bscTokens: Record<BscTokenPriceId, NativePriceQuote>;
};

/** Every GeckoTerminal-priced leg: natives plus BSC Market 5 tokens. */
type PriceLegId = NativePriceId | BscTokenPriceId;
const PRICE_LEG_SOURCES: Record<PriceLegId, { network: string; address: string }> = {
  ...NATIVE_PRICE_SOURCES,
  ...BSC_TOKEN_PRICE_SOURCES,
};

const CACHE_MS = 45_000;
const TIMEOUT_MS = 5_000;

const urlFor = (id: PriceLegId) => {
  const { network, address } = PRICE_LEG_SOURCES[id];
  return `https://api.geckoterminal.com/api/v2/simple/networks/${network}/token_price/${address}?include_24hr_price_change=true`;
};

export type NativePricesDeps = {
  fetchJson: (url: string) => Promise<unknown | null>;
  /** DexScreener exact-contract fallback; omitted in tests = no fallback. */
  fetchDexJson?: (url: string) => Promise<unknown | null>;
  spend: (url: string) => Promise<boolean>;
  now: () => number;
  /** Shared last-good store; omitted = the real Redis, null = memory only. */
  kv?: ChartKv | null;
};

const defaultDeps: NativePricesDeps = {
  fetchJson: async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
      if (!res.ok) return null; // includes 429: hard stop, no retry
      return (await res.json()) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },
  spend: (url) => spendUpstream(url),
  now: () => Date.now(),
  fetchDexJson: async (url) => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
      if (!res.ok) return null; // 429 hard stop
      const text = await readBoundedResponseText(res, 512_000);
      return text ? JSON.parse(text) as unknown : null;
    } catch { return null; }
  },
};

/** Exact-contract DexScreener fallback identities. Wrapped native price = native; pTON price = GRAM. */
const DEX_FALLBACK: Record<BigFourPriceId | BscTokenPriceId, { chain: string; address: string; minLiquidity: number }> = {
  eth: { chain: "ethereum", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", minLiquidity: 100_000 },
  btc: { chain: "ethereum", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", minLiquidity: 100_000 },
  bnb: { chain: "bsc", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", minLiquidity: 100_000 },
  gram: { chain: "ton", address: "EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S", minLiquidity: 10_000 },
  // Same $100k exact-contract liquidity floor as the send-price legs:
  // thin ASTER/TWT books refuse rather than price off a shallow pool.
  "bsc.aster": { chain: "bsc", address: BSC_TOKEN_PRICE_SOURCES["bsc.aster"].address, minLiquidity: 100_000 },
  "bsc.cake": { chain: "bsc", address: BSC_TOKEN_PRICE_SOURCES["bsc.cake"].address, minLiquidity: 100_000 },
  "bsc.twt": { chain: "bsc", address: BSC_TOKEN_PRICE_SOURCES["bsc.twt"].address, minLiquidity: 100_000 },
};
export function parseDexExactPrice(body: unknown, address: string, minLiquidity: number, caseSensitive = false): number | null {
  if (!Array.isArray(body)) return null;
  let best: { price: number; liquidity: number } | null = null;
  for (const pair of body as Array<Record<string, unknown>>) {
    const base = pair.baseToken as Record<string, unknown> | undefined;
    if (typeof base?.address !== "string" || (caseSensitive ? base.address !== address : base.address.toLowerCase() !== address.toLowerCase())) continue;
    const price = typeof pair.priceUsd === "string" ? Number(pair.priceUsd) : NaN;
    const liquidity = typeof (pair.liquidity as Record<string, unknown> | undefined)?.usd === "number" ? (pair.liquidity as Record<string, unknown>).usd as number : 0;
    if (Number.isFinite(price) && price > 0 && price < 10_000_000 && liquidity >= minLiquidity && (!best || liquidity > best.liquidity)) best = { price, liquidity };
  }
  return best?.price ?? null;
}
async function dexFallback(id: BigFourPriceId | BscTokenPriceId, deps: NativePricesDeps): Promise<NativePriceQuote> {
  if (!deps.fetchDexJson) return { ...NO_NATIVE_QUOTE, at: null };
  const src = DEX_FALLBACK[id];
  const url = `https://api.dexscreener.com/tokens/v1/${src.chain}/${encodeURIComponent(src.address)}`;
  if (!(await deps.spend(url))) return { ...NO_NATIVE_QUOTE, at: null };
  const price = parseDexExactPrice(await deps.fetchDexJson(url).catch(() => null), src.address, src.minLiquidity, src.chain === "ton");
  return price === null ? { ...NO_NATIVE_QUOTE, at: null } : { priceUsd: price, change24hPct: null, at: deps.now() };
}

type CoinState = {
  quote: NativePriceQuote;
  /** When the last attempt finished, whatever its outcome; null = never tried. */
  attemptAt: number | null;
  /** When the shared store was last read for a cache-only caller (throttles Redis reads). */
  storedReadAt: number | null;
  inflight: Promise<NativePriceQuote> | null;
};

const freshState = (): CoinState => ({ quote: { ...NO_NATIVE_QUOTE, at: null }, attemptAt: null, storedReadAt: null, inflight: null });
const freshCoins = (): Record<PriceLegId, CoinState> =>
  Object.fromEntries((Object.keys(PRICE_LEG_SOURCES) as PriceLegId[]).map((id) => [id, freshState()])) as Record<
    PriceLegId,
    CoinState
  >;
let coins = freshCoins();
/** Last shared-store write per mint leg, so Home polls don't rewrite Redis every 30s. */
let mintStoredAt: Partial<Record<"eth" | "btc", number>> = {};
/** Last shared-store read per mint leg (throttles Redis reads like the native legs). */
let mintReadCache: Partial<Record<"eth" | "btc", { at: number; quote: NativePriceQuote }>> = {};
let mintDexAttemptAt: Partial<Record<"eth" | "btc", number>> = {};

export function clearNativePricesCache(): void {
  coins = freshCoins();
  mintStoredAt = {};
  mintReadCache = {};
  mintDexAttemptAt = {};
}

async function attemptOne(id: PriceLegId, deps: NativePricesDeps): Promise<NativePriceQuote> {
  const url = urlFor(id);
  if (!(await deps.spend(url))) return { ...NO_NATIVE_QUOTE, at: null };
  const payload = await deps.fetchJson(url);
  if (payload !== null) {
    const quote = parseGeckoSimplePrice(payload, PRICE_LEG_SOURCES[id].address);
    if (quote.priceUsd !== null) return { ...quote, at: deps.now() };
  }
  return dexFallback(id, deps);
}

const kvOf = (deps: NativePricesDeps): ChartKv | null => (deps.kv === undefined ? sharedChartKv : deps.kv);
const storedKey = (id: BigFourPriceId | BscTokenPriceId) => `nativeprice:v1:${id}`;

/**
 * The shared last-good quote, re-validated on read (bounded age, sane
 * numbers). This is the #449 lesson applied to Home prices: per-instance
 * memory alone meant a cold instance in a shared-budget drought dashed
 * BNB/GRAM beside priced ETH/BTC.
 */
async function readStored(id: BigFourPriceId | BscTokenPriceId, deps: NativePricesDeps): Promise<NativePriceQuote | null> {
  const kv = kvOf(deps);
  if (!kv) return null;
  const stored = parseStoredNativeQuote(await kv.get(storedKey(id)).catch(() => null), deps.now());
  return stored ? { priceUsd: stored.priceUsd, change24hPct: stored.change24hPct, at: stored.at } : null;
}

/** True when this instance's quote may not display (never priced or past the bound). */
const undisplayable = (coin: CoinState, deps: NativePricesDeps): boolean =>
  nativeQuoteState(coin.quote, coin.quote.at, deps.now()) === "none";

/**
 * Adopt the shared last-good when memory cannot display and the stored
 * quote is newer. The pre-fix code read the store only when memory was
 * never-priced, so an instance holding an expired quote dashed forever
 * in a budget drought even while another instance's fresher quote sat
 * in the shared store (Joe's 2026-12-23 mainnet screenshot recurrence).
 */
async function adoptStored(id: PriceLegId, coin: CoinState, deps: NativePricesDeps): Promise<void> {
  if (!undisplayable(coin, deps)) return;
  const stored = await readStored(id, deps);
  if (stored && (stored.at ?? 0) > (coin.quote.at ?? 0)) coin.quote = stored;
}

function loadOne(id: PriceLegId, deps: NativePricesDeps, cacheOnly: boolean): Promise<NativePriceQuote> {
  const coin = coins[id];
  // Per-coin attempt cache: inside 45s of the last attempt — priced, failed,
  // malformed, budget-denied or 429 — serve what we have and spend nothing.
  if (coin.attemptAt !== null && deps.now() - coin.attemptAt < CACHE_MS) {
    if (!undisplayable(coin, deps)) return Promise.resolve(coin.quote);
    // An undisplayable memory quote must not hide another instance's
    // stored quote; the shared read spends nothing upstream and is
    // throttled per coin so limited callers can't hammer Redis.
    if (coin.storedReadAt !== null && deps.now() - coin.storedReadAt < CACHE_MS) return Promise.resolve(coin.quote);
    coin.storedReadAt = deps.now();
    return adoptStored(id, coin, deps).then(() => coin.quote);
  }
  if (coin.inflight) return coin.inflight;
  coin.inflight = (async (): Promise<NativePriceQuote> => {
    // Undisplayable memory: the shared last-good quote first, so a fresh
    // (or long-drought) instance shows the bounded-delayed price instead
    // of a dash while it waits for budget. Cache-only callers (per-IP
    // limited) stop here: serving a stored quote spends nothing upstream.
    if (undisplayable(coin, deps) && !(cacheOnly && coin.storedReadAt !== null && deps.now() - coin.storedReadAt < CACHE_MS)) {
      if (cacheOnly) coin.storedReadAt = deps.now();
      await adoptStored(id, coin, deps);
    }
    if (cacheOnly) return coin.quote;
    const fresh = await attemptOne(id, deps).catch(() => ({ ...NO_NATIVE_QUOTE, at: null }) as NativePriceQuote);
    coin.attemptAt = deps.now();
    // A failed refresh keeps the last value with its old timestamp; the
    // client's fresh/delayed windows decide how it may display.
    if (fresh.at !== null) {
      coin.quote = fresh;
      const kv = kvOf(deps);
      if (kv) await kv.set(storedKey(id), fresh, NATIVE_QUOTE_STALE_MS).catch(() => {});
    } else {
      // Budget denied / upstream down: one shared read before dashing
      // (another instance may have priced it meanwhile).
      await adoptStored(id, coin, deps);
    }
    return coin.quote;
  })().finally(() => {
    coin.inflight = null;
  });
  return coin.inflight;
}

/**
 * One mint leg (ETH/BTC): a sane displayable Portal-mint quote stands and,
 * while fresh, persists as the shared last-good (throttled per instance);
 * a missing/junk/expired mint quote falls back to that stored quote,
 * re-validated and bounded exactly like BNB/GRAM. Cache-only never writes.
 */
async function loadMintLeg(
  id: "eth" | "btc",
  mintQuote: NativePriceQuote | null | undefined,
  deps: NativePricesDeps,
  cacheOnly: boolean,
): Promise<NativePriceQuote> {
  const now = deps.now();
  const sane = mintQuote ? parseStoredNativeQuote(mintQuote, now) : null;
  if ((!sane || now - sane.at > NATIVE_QUOTE_FRESH_MS) && !cacheOnly && (mintDexAttemptAt[id] === undefined || now - mintDexAttemptAt[id]! >= CACHE_MS)) {
    mintDexAttemptAt[id] = now;
    const dex = await dexFallback(id, deps).catch(() => ({ ...NO_NATIVE_QUOTE, at: null }) as NativePriceQuote);
    if (dex.at !== null) {
      const kv = kvOf(deps);
      if (kv) await kv.set(storedKey(id), dex, NATIVE_QUOTE_STALE_MS).catch(() => {});
      return dex;
    }
  }
  if (sane) {
    const quote: NativePriceQuote = { priceUsd: sane.priceUsd, change24hPct: sane.change24hPct, at: sane.at };
    const kv = kvOf(deps);
    if (!cacheOnly && kv && now - sane.at <= NATIVE_QUOTE_FRESH_MS && (mintStoredAt[id] === undefined || now - mintStoredAt[id]! >= CACHE_MS)) {
      mintStoredAt[id] = now;
      await kv.set(storedKey(id), quote, NATIVE_QUOTE_STALE_MS).catch(() => {});
    }
    return quote;
  }
  const cached = mintReadCache[id];
  if (cached && now - cached.at < CACHE_MS) return cached.quote;
  const stored = (await readStored(id, deps)) ?? { ...NO_NATIVE_QUOTE, at: null };
  mintReadCache[id] = { at: now, quote: stored };
  return stored;
}

/**
 * Big-four Home quotes: BNB/GRAM from GeckoTerminal, ETH/BTC from the
 * Portal-mint quotes the caller just fetched — one bounded labelled
 * last-good treatment for all four. `cacheOnly` serves memory/shared
 * last-good only and never spends the shared budget or fetches upstream —
 * for callers the per-IP limit already refused, so a limited Home poll
 * still shows the bounded-delayed prices instead of dashing.
 */
export async function loadNativePrices(
  deps: NativePricesDeps = defaultDeps,
  options: { cacheOnly?: boolean; mintQuotes?: Partial<Record<"eth" | "btc", NativePriceQuote | null>> } = {},
): Promise<NativePrices> {
  const cacheOnly = options.cacheOnly === true;
  const [bnb, gram, eth, btc, ...bscTokenQuotes] = await Promise.all([
    loadOne("bnb", deps, cacheOnly),
    loadOne("gram", deps, cacheOnly),
    loadMintLeg("eth", options.mintQuotes?.eth, deps, cacheOnly),
    loadMintLeg("btc", options.mintQuotes?.btc, deps, cacheOnly),
    ...BSC_TOKEN_PRICE_IDS.map((id) => loadOne(id, deps, cacheOnly)),
  ]);
  const bscTokens = Object.fromEntries(
    BSC_TOKEN_PRICE_IDS.map((id, i) => [id, bscTokenQuotes[i]!]),
  ) as Record<BscTokenPriceId, NativePriceQuote>;
  return { eth, btc, bnb, gram, bscTokens };
}
