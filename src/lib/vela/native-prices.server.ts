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
 * instance in a budget drought shows the delayed price, not a dash.
 */
import { spendUpstream } from "@/lib/upstream-budget.server";
import { sharedChartKv, type ChartKv } from "@/lib/vela/chart-store.server";
import {
  NATIVE_PRICE_SOURCES,
  NATIVE_QUOTE_STALE_MS,
  NO_NATIVE_QUOTE,
  parseGeckoSimplePrice,
  parseStoredNativeQuote,
  type NativePriceId,
  type NativeQuote,
} from "@/lib/vela/native-prices";

export type NativePriceQuote = NativeQuote & { at: number | null };
export type NativePrices = Record<NativePriceId, NativePriceQuote>;

const CACHE_MS = 45_000;
const TIMEOUT_MS = 5_000;

const urlFor = (id: NativePriceId) => {
  const { network, address } = NATIVE_PRICE_SOURCES[id];
  return `https://api.geckoterminal.com/api/v2/simple/networks/${network}/token_price/${address}?include_24hr_price_change=true`;
};

export type NativePricesDeps = {
  fetchJson: (url: string) => Promise<unknown | null>;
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
};

type CoinState = {
  quote: NativePriceQuote;
  /** When the last attempt finished, whatever its outcome; null = never tried. */
  attemptAt: number | null;
  /** When the shared store was last read for a cache-only caller (throttles Redis reads). */
  storedReadAt: number | null;
  inflight: Promise<NativePriceQuote> | null;
};

const freshState = (): CoinState => ({ quote: { ...NO_NATIVE_QUOTE, at: null }, attemptAt: null, storedReadAt: null, inflight: null });
const freshCoins = (): Record<NativePriceId, CoinState> =>
  Object.fromEntries((Object.keys(NATIVE_PRICE_SOURCES) as NativePriceId[]).map((id) => [id, freshState()])) as Record<
    NativePriceId,
    CoinState
  >;
let coins = freshCoins();

export function clearNativePricesCache(): void {
  coins = freshCoins();
}

async function attemptOne(id: NativePriceId, deps: NativePricesDeps): Promise<NativePriceQuote> {
  const url = urlFor(id);
  if (!(await deps.spend(url))) return { ...NO_NATIVE_QUOTE, at: null };
  const payload = await deps.fetchJson(url);
  if (payload === null) return { ...NO_NATIVE_QUOTE, at: null };
  const quote = parseGeckoSimplePrice(payload, NATIVE_PRICE_SOURCES[id].address);
  return quote.priceUsd === null ? { ...NO_NATIVE_QUOTE, at: null } : { ...quote, at: deps.now() };
}

const kvOf = (deps: NativePricesDeps): ChartKv | null => (deps.kv === undefined ? sharedChartKv : deps.kv);
const storedKey = (id: NativePriceId) => `nativeprice:v1:${id}`;

/**
 * The shared last-good quote for a cold instance, re-validated on read
 * (bounded age, sane numbers). This is the #449 lesson applied to Home
 * prices: per-instance memory alone meant a cold instance in a shared-
 * budget drought dashed BNB/GRAM beside priced ETH/BTC.
 */
async function readStored(id: NativePriceId, deps: NativePricesDeps): Promise<NativePriceQuote | null> {
  const kv = kvOf(deps);
  if (!kv) return null;
  const stored = parseStoredNativeQuote(await kv.get(storedKey(id)).catch(() => null), deps.now());
  return stored ? { priceUsd: stored.priceUsd, change24hPct: stored.change24hPct, at: stored.at } : null;
}

function loadOne(id: NativePriceId, deps: NativePricesDeps, cacheOnly: boolean): Promise<NativePriceQuote> {
  const coin = coins[id];
  // Per-coin attempt cache: inside 45s of the last attempt — priced, failed,
  // malformed, budget-denied or 429 — serve what we have and spend nothing.
  if (coin.attemptAt !== null && deps.now() - coin.attemptAt < CACHE_MS) {
    if (coin.quote.at !== null || !cacheOnly) return Promise.resolve(coin.quote);
    // A failed attempt here must not hide another instance's stored quote
    // from a cache-only caller; the shared read spends nothing upstream
    // and is throttled per coin so limited callers can't hammer Redis.
    if (coin.storedReadAt !== null && deps.now() - coin.storedReadAt < CACHE_MS) return Promise.resolve(coin.quote);
    coin.storedReadAt = deps.now();
    return readStored(id, deps).then((stored) => {
      if (stored) coin.quote = stored;
      return coin.quote;
    });
  }
  if (coin.inflight) return coin.inflight;
  coin.inflight = (async (): Promise<NativePriceQuote> => {
    // Cold or never-priced: the shared last-good quote first, so a fresh
    // instance shows the bounded-delayed price instead of a dash while it
    // waits for budget. Cache-only callers (per-IP limited) stop here:
    // serving a stored quote spends nothing upstream.
    if (coin.quote.at === null && !(cacheOnly && coin.storedReadAt !== null && deps.now() - coin.storedReadAt < CACHE_MS)) {
      if (cacheOnly) coin.storedReadAt = deps.now();
      const stored = await readStored(id, deps);
      if (stored) coin.quote = stored;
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
    } else if (coin.quote.at === null) {
      // Budget denied / upstream down on a cold instance: one shared read
      // before dashing (another instance may have priced it meanwhile).
      const stored = await readStored(id, deps);
      if (stored) coin.quote = stored;
    }
    return coin.quote;
  })().finally(() => {
    coin.inflight = null;
  });
  return coin.inflight;
}

/**
 * Native BNB/GRAM quotes. `cacheOnly` serves memory/shared last-good only
 * and never spends the shared budget or fetches upstream — for callers the
 * per-IP limit already refused, so a limited Home poll still shows the
 * bounded-delayed price instead of dashing beside priced ETH/BTC.
 */
export async function loadNativePrices(
  deps: NativePricesDeps = defaultDeps,
  options: { cacheOnly?: boolean } = {},
): Promise<NativePrices> {
  const ids = Object.keys(NATIVE_PRICE_SOURCES) as NativePriceId[];
  const quotes = await Promise.all(ids.map((id) => loadOne(id, deps, options.cacheOnly === true)));
  const out = {} as NativePrices;
  ids.forEach((id, i) => {
    out[id] = quotes[i]!;
  });
  return out;
}
