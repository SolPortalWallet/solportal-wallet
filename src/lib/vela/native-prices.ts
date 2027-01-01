// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Honest USD prices for the native BNB and GRAM coins on mainnet Home.
 *
 * ETH/BTC price from their Solana Portal wrapped mints (Jupiter). No
 * wrapped BNB/GRAM mint is pinned in this repo, and guessing one is the
 * copycat problem, so these two price from GeckoTerminal's free keyless
 * simple-price endpoint by exact identity: the WBNB contract on BNB Chain
 * (wrapped native, price == BNB) and GeckoTerminal's TON native placeholder
 * (the zero-address native ton-market.ts already documents). Never by symbol.
 * Anything malformed, zero, negative or absurd is unknown (dash), never 0,
 * and a quote older than the fresh window dashes instead of posing as live.
 */

export type NativePriceId = "bnb" | "gram";

/**
 * All four Home other-chain coins share one quote treatment (Joe,
 * 2026-12-23: "ETH BNB BTC GRAM all"): ETH/BTC arrive from their Portal
 * wrapped mints, BNB/GRAM from GeckoTerminal below, but freshness,
 * bounded labelled last-good and dashing are judged identically for
 * every leg, so one leg's failure window never dashes beside the others.
 */
export type BigFourPriceId = "eth" | "btc" | NativePriceId;
export const BIG_FOUR_PRICE_IDS: BigFourPriceId[] = ["eth", "btc", "bnb", "gram"];

export const NATIVE_PRICE_SOURCES: Record<NativePriceId, { network: string; address: string }> = {
  bnb: { network: "bsc", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" },
  gram: { network: "ton", address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c" },
};

/**
 * BNB Market 5 native tokens (ASTER/CAKE/TWT) have no Solana price
 * mint, so Home prices the exact pinned BSC contract through the
 * same GeckoTerminal simple-price + DexScreener exact-contract legs,
 * freshness and bounded-delayed rules as BNB/GRAM. Contracts mirror
 * other-ecosystem-registry.ts (drift-tested); never symbol-priced.
 */
export const BSC_TOKEN_PRICE_IDS = ["bsc.aster", "bsc.cake", "bsc.twt"] as const;
export type BscTokenPriceId = (typeof BSC_TOKEN_PRICE_IDS)[number];
export const BSC_TOKEN_PRICE_SOURCES: Record<BscTokenPriceId, { network: string; address: string }> = {
  "bsc.aster": { network: "bsc", address: "0x000ae314e2a2172a039b26378814c252734f556a" },
  "bsc.cake": { network: "bsc", address: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82" },
  "bsc.twt": { network: "bsc", address: "0x4b0f1812e5df2a09796481ff14017e6005508003" },
};

export type NativeQuote = { priceUsd: number | null; change24hPct: number | null };

export const NO_NATIVE_QUOTE: NativeQuote = { priceUsd: null, change24hPct: null };

/** A native quote may price a Home row as live only while this fresh. */
export const NATIVE_QUOTE_FRESH_MS = 120_000;

/**
 * Past the fresh window a last-good quote may still DISPLAY (labelled
 * delayed, never counted in a USD total) up to this bound, then it dashes.
 * The shared GeckoTerminal budget is contended (charts, Token Check, Radar
 * ride it too), so a budget drought must not blank BNB/GRAM on Home while
 * ETH/BTC keep their wrapped-mint prices — bounded and labelled beats dash.
 */
export const NATIVE_QUOTE_STALE_MS = 60 * 60_000;

export type NativeQuoteState = "fresh" | "delayed" | "none";

/** Fresh, bounded-delayed, or unknown. Future timestamps are junk. */
export function nativeQuoteState(
  quote: NativeQuote | null | undefined,
  at: number | null | undefined,
  now: number,
): NativeQuoteState {
  if (!quote || typeof quote.priceUsd !== "number" || !Number.isFinite(quote.priceUsd) || quote.priceUsd <= 0) return "none";
  if (typeof at !== "number" || !Number.isFinite(at) || at > now) return "none";
  if (now - at <= NATIVE_QUOTE_FRESH_MS) return "fresh";
  return now - at <= NATIVE_QUOTE_STALE_MS ? "delayed" : "none";
}

/**
 * A stored last-good quote read back from the shared store, re-validated:
 * sane price/change and a fetch time inside the stale bound, or null.
 * The store is never trusted — a poisoned or ancient entry dashes.
 */
export function parseStoredNativeQuote(value: unknown, now: number): (NativeQuote & { at: number }) | null {
  const root = asRecord(value);
  if (!root) return null;
  const price = decimal(root.priceUsd);
  const at = decimal(root.at);
  if (price === null || price <= 0 || price > MAX_PRICE_USD || at === null) return null;
  const change = decimal(root.change24hPct);
  const quote: NativeQuote = {
    priceUsd: price,
    change24hPct: change !== null && Math.abs(change) <= MAX_CHANGE_24H_PCT ? change : null,
  };
  return nativeQuoteState(quote, at, now) === "none" ? null : { ...quote, at };
}

/** Sanity bounds: past these the upstream answer is broken data, not a coin. */
const MAX_PRICE_USD = 1_000_000;
const MAX_CHANGE_24H_PCT = 10_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A plain decimal string or finite number; hex/exponent/comma junk is unknown. */
function decimal(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?\d+(\.\d+)?$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function keyed(map: Record<string, unknown> | null, address: string): unknown {
  if (!map) return undefined;
  if (address in map) return map[address];
  const lower = address.toLowerCase();
  for (const key of Object.keys(map)) {
    if (key.toLowerCase() === lower) return map[key];
  }
  return undefined;
}

/**
 * One coin's quote from a GeckoTerminal simple-price answer
 * (`data.attributes.token_prices` / `h24_price_change_percentage`, keyed by
 * address). Only the exact pinned address prices the coin; a junk 24h change
 * drops the change, not the real price.
 */
export function parseGeckoSimplePrice(payload: unknown, address: string): NativeQuote {
  const attrs = asRecord(asRecord(asRecord(payload)?.data)?.attributes);
  const price = decimal(keyed(asRecord(attrs?.token_prices), address));
  if (price === null || price <= 0 || price > MAX_PRICE_USD) return NO_NATIVE_QUOTE;
  const change = decimal(keyed(asRecord(attrs?.h24_price_change_percentage), address));
  return {
    priceUsd: price,
    change24hPct: change !== null && Math.abs(change) <= MAX_CHANGE_24H_PCT ? change : null,
  };
}

/** The quote if it was fetched inside the fresh window, else unknown. Future timestamps are junk. */
export function freshNativeQuote(quote: NativeQuote | null | undefined, at: number | null | undefined, now: number): NativeQuote {
  if (!quote || typeof at !== "number" || !Number.isFinite(at)) return NO_NATIVE_QUOTE;
  if (at > now || now - at > NATIVE_QUOTE_FRESH_MS) return NO_NATIVE_QUOTE;
  return quote;
}

/** A big-four quote on the wire: price/change plus when it was fetched. */
export type NativeWireQuote = NativeQuote & { at: number | null };

/** A big-four quote for display: delayed quotes show labelled, never totalled as live. */
export type DisplayNativeQuote = NativeQuote & { delayed: boolean };

export function displayNativeQuote(wire: NativeWireQuote | null | undefined, now: number): DisplayNativeQuote {
  const state = nativeQuoteState(wire, wire?.at, now);
  return state === "none"
    ? { ...NO_NATIVE_QUOTE, delayed: false }
    : { priceUsd: wire!.priceUsd, change24hPct: wire!.change24hPct, delayed: state === "delayed" };
}

/**
 * Merge one poll into the quotes already on screen, per coin: the newest
 * displayable quote wins, and a null/older/expired poll answer never
 * dashes a quote that is still inside its bounded window (Joe,
 * 2026-12-23: BNB/GRAM dashed beside priced ETH/BTC on mainnet Home).
 * Past the bound the kept quote dashes through displayNativeQuote, so
 * keeping it here can never pose stale as live.
 */
export function mergeWireQuotes<Id extends string>(
  ids: readonly Id[],
  prev: Partial<Record<Id, NativeWireQuote>> | null | undefined,
  next: Partial<Record<Id, NativeWireQuote>> | null | undefined,
  now: number,
): Record<Id, NativeWireQuote> {
  const out = {} as Record<Id, NativeWireQuote>;
  for (const id of ids) {
    const before = prev?.[id];
    const incoming = next?.[id];
    const beforeState = nativeQuoteState(before, before?.at, now);
    const incomingState = nativeQuoteState(incoming, incoming?.at, now);
    if (incoming && incomingState !== "none" && (beforeState === "none" || (incoming.at ?? 0) >= (before?.at ?? 0))) {
      out[id] = incoming;
    } else if (before && beforeState !== "none") {
      out[id] = before;
    } else {
      out[id] = incoming ?? before ?? { ...NO_NATIVE_QUOTE, at: null };
    }
  }
  return out;
}

export function mergeNativeWireQuotes(
  prev: Partial<Record<BigFourPriceId, NativeWireQuote>> | null | undefined,
  next: Partial<Record<BigFourPriceId, NativeWireQuote>> | null | undefined,
  now: number,
): Record<BigFourPriceId, NativeWireQuote> {
  return mergeWireQuotes(BIG_FOUR_PRICE_IDS, prev, next, now);
}
