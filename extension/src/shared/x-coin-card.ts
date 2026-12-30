// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X coin hover card (Design 2 Solomon Yellow/Black): pure detection and
 * resolution rules. No DOM, no fetch, no keys. Identity is an exact Solana
 * mint only — a $TICKER resolves to a buy door only when exactly one
 * verified token carries that symbol; copycats/unverified stay check-only.
 */
export type XCoinToken = {
  mint: string;
  symbol: string;
  name: string;
  verified: boolean;
  priceUsd: number | null;
  icon: string | null;
};

export type XCoinHit = { kind: "ticker"; ticker: string } | { kind: "mint"; mint: string };

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMintLike = (s: string): boolean => BASE58.test(s);

/** Find $TICKER (2-10 chars) and bare mint hits in post text. */
export function findCoinHits(text: string): Array<{ hit: XCoinHit; index: number; length: number }> {
  const out: Array<{ hit: XCoinHit; index: number; length: number }> = [];
  const re = /\$([A-Za-z][A-Za-z0-9]{1,9})\b|\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/g;
  for (const m of text.matchAll(re)) {
    if (m[1]) out.push({ hit: { kind: "ticker", ticker: m[1].toUpperCase() }, index: m.index, length: m[0].length });
    else if (m[2] && /[a-z]/.test(m[2]) && /[A-Z]/.test(m[2])) {
      // Bare mints mix case; plain words/ids that are all one case are skipped.
      out.push({ hit: { kind: "mint", mint: m[2] }, index: m.index, length: m[0].length });
    }
  }
  return out;
}

export type XCoinResolution =
  | { state: "verified"; token: XCoinToken }
  | { state: "unverified"; ticker: string }
  | { state: "unverified-mint"; token: XCoinToken }
  | { state: "unknown"; label: string };

/** Ticker: exactly one verified exact-symbol token, else unverified (no buy door). */
export function resolveTicker(ticker: string, tokens: XCoinToken[]): XCoinResolution {
  const exact = tokens.filter((t) => t.symbol.toUpperCase() === ticker.toUpperCase() && isMintLike(t.mint));
  const verified = exact.filter((t) => t.verified);
  if (verified.length === 1) return { state: "verified", token: verified[0] };
  return { state: "unverified", ticker: ticker.toUpperCase() };
}

/**
 * Mint: exact mint row only. An unverified exact mint is still unverified:
 * copycats can share a name/symbol, so it gets no green check and no Buy
 * door, and the card must show the full mint (security batch 1).
 */
export function resolveMint(mint: string, tokens: XCoinToken[]): XCoinResolution {
  const token = tokens.find((t) => t.mint === mint);
  if (!token) return { state: "unknown", label: mint };
  return token.verified ? { state: "verified", token } : { state: "unverified-mint", token };
}

export const APP_ORIGIN = "https://app.solportalwallet.com";
export const tokenCheckUrl = (mint: string): string =>
  `${APP_ORIGIN}/token-check?address=${encodeURIComponent(mint)}`;
export const tokenCheckSearchUrl = (): string => `${APP_ORIGIN}/token-check`;

export function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "—";
  if (v >= 1) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return `$${v.toPrecision(3)}`;
}
export function fmtChange(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "— 24h";
  return `${v >= 0 ? "▲" : "▼"} ${Math.abs(v).toFixed(1)}% 24h`;
}

/** Bounded LRU cache (audit L12): a long X session must not grow the lookup cache forever. */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();
  private readonly max: number;
  constructor(max: number) { this.max = max; }
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) { this.map.delete(key); this.map.set(key, v); }
    return v;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  get size(): number { return this.map.size; }
}
export const X_COIN_CACHE_MAX = 100;
/** Most text nodes one scan walks, and most hits wrapped per scan (audit L12). */
export const X_COIN_SCAN_MAX_NODES = 5_000;
export const X_COIN_SCAN_MAX_WRAPS = 200;
