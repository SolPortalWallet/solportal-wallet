// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server fetch for the native BNB/GRAM Home prices (see native-prices.ts for
 * identity and honesty rules). Two fixed GeckoTerminal simple-price URLs —
 * local constants only, no user input — each attempt spends the shared
 * GeckoTerminal budget, bounded at 5s, and a 429 is a hard stop for that
 * attempt (no retry loop; the next Home poll is the retry). Answers are
 * cached 45s per coin with the fetch time attached; a failed refresh keeps
 * the last value WITH its old timestamp, so the client's fresh window
 * dashes it instead of stale posing as live.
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

let cache: NativePrices | null = null;
let inflight: Promise<NativePrices> | null = null;

export function clearNativePricesCache(): void {
  cache = null;
  inflight = null;
}

async function loadOne(id: NativePriceId, deps: NativePricesDeps): Promise<NativePriceQuote> {
  const url = urlFor(id);
  if (!(await deps.spend(url))) return { ...NO_NATIVE_QUOTE, at: null };
  const payload = await deps.fetchJson(url);
  if (payload === null) return { ...NO_NATIVE_QUOTE, at: null };
  const quote = parseGeckoSimplePrice(payload, NATIVE_PRICE_SOURCES[id].address);
  return quote.priceUsd === null ? { ...NO_NATIVE_QUOTE, at: null } : { ...quote, at: deps.now() };
}

export async function loadNativePrices(deps: NativePricesDeps = defaultDeps): Promise<NativePrices> {
  const now = deps.now();
  if (cache && (Object.keys(NATIVE_PRICE_SOURCES) as NativePriceId[]).every((id) => cache![id].at !== null && now - cache![id].at! < CACHE_MS)) {
    return cache;
  }
  if (inflight) return inflight;
  inflight = (async () => {
    const ids = Object.keys(NATIVE_PRICE_SOURCES) as NativePriceId[];
    const fresh = await Promise.all(ids.map((id) => loadOne(id, deps)));
    const out = {} as NativePrices;
    ids.forEach((id, i) => {
      // A failed refresh keeps the last value with its old timestamp; the
      // client's fresh window decides when it dashes.
      out[id] = fresh[i]!.at !== null ? fresh[i]! : (cache?.[id] ?? fresh[i]!);
    });
    cache = out;
    return out;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
