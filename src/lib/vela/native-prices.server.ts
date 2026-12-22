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
 * keeps the last value WITH its old timestamp, so the client's fresh window
 * dashes it instead of stale posing as live; never-priced stays unknown.
 */
import { spendUpstream } from "@/lib/upstream-budget.server";
import {
  NATIVE_PRICE_SOURCES,
  NO_NATIVE_QUOTE,
  parseGeckoSimplePrice,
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
  inflight: Promise<NativePriceQuote> | null;
};

const freshState = (): CoinState => ({ quote: { ...NO_NATIVE_QUOTE, at: null }, attemptAt: null, inflight: null });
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

function loadOne(id: NativePriceId, deps: NativePricesDeps): Promise<NativePriceQuote> {
  const coin = coins[id];
  // Per-coin attempt cache: inside 45s of the last attempt — priced, failed,
  // malformed, budget-denied or 429 — serve what we have and spend nothing.
  if (coin.attemptAt !== null && deps.now() - coin.attemptAt < CACHE_MS) return Promise.resolve(coin.quote);
  if (coin.inflight) return coin.inflight;
  coin.inflight = attemptOne(id, deps)
    .catch(() => ({ ...NO_NATIVE_QUOTE, at: null }) as NativePriceQuote)
    .then((fresh) => {
      coin.attemptAt = deps.now();
      // A failed refresh keeps the last value with its old timestamp; the
      // client's fresh window decides when it dashes.
      if (fresh.at !== null) coin.quote = fresh;
      return coin.quote;
    })
    .finally(() => {
      coin.inflight = null;
    });
  return coin.inflight;
}

export async function loadNativePrices(deps: NativePricesDeps = defaultDeps): Promise<NativePrices> {
  const ids = Object.keys(NATIVE_PRICE_SOURCES) as NativePriceId[];
  const quotes = await Promise.all(ids.map((id) => loadOne(id, deps)));
  const out = {} as NativePrices;
  ids.forEach((id, i) => {
    out[id] = quotes[i]!;
  });
  return out;
}
