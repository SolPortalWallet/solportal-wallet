// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Presentation-only Explore rules. A filter here is never a safety verdict. */
import { validSolanaMint } from "@/lib/vela/coin-data";
import { privateImageSrc } from "@/lib/vela/private-image";

const HEADLINE_TERMS = new Set([
  "fuck", "fucking", "fucker", "shit", "shitty", "bitch", "cunt", "dick", "cock",
  "pussy", "porn", "porno", "whore", "slut", "asshole", "bastard", "motherfucker",
]);

function words(value: string): string[] {
  const folded = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[0@]/g, "o").replace(/[1!|]/g, "i").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/\$/g, "s");
  const parts = folded.split(/[^a-z]+/).filter(Boolean);
  // Spaced-out letters ("f u c k") are one word; ordinary substrings are not.
  const joined: string[] = []; let run = "";
  for (const p of [...parts, ""]) { if (p.length === 1) run += p; else { if (run.length > 2) joined.push(run); run = ""; } }
  return [...parts, ...joined];
}

/** Obvious profanity does not headline Explore; explicit search and watchlist stay untouched. */
export function headlineCoinAllowed(coin: { symbol: string; name: string }): boolean {
  return ![...words(coin.symbol), ...words(coin.name)].some((word) => HEADLINE_TERMS.has(word));
}

export function headlineCoins<T extends { symbol: string; name: string }>(coins: readonly T[]): T[] {
  return coins.filter(headlineCoinAllowed);
}

export function shortMint(mint: string): string {
  return validSolanaMint(mint) ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : "mint unproven";
}

/** Token Check only for an exact validated mint. */
export function exploreTokenCheckHref(mint: string): string | null {
  const exact = validSolanaMint(mint);
  return exact ? `/token-check?address=${encodeURIComponent(exact)}` : null;
}

/** Visible age for reused data; fresh or undated data gets no invented label. */
export function staleDataLabel(stale: boolean | undefined, at: number | null | undefined, now = Date.now()): string | null {
  if (!stale || typeof at !== "number" || !Number.isFinite(at) || at > now) return null;
  const minutes = Math.max(1, Math.round((now - at) / 60_000));
  return minutes < 60 ? `Stale · ${minutes}m old` : `Stale · ${Math.round(minutes / 60)}h old`;
}

/** Exact-mint issuer, never symbol-based. Compact Markets keeps this whole and lets market cap yield. */
export function exploreIssuerLabel(mint: string): string | null {
  return mint === "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe" ? "Backpack" : null;
}

/** Compact cards show only the issuer so it cannot truncate away; search has room for both. */
export function exploreDisplayName(coin: { mint: string; name: string }, mode: "compact" | "full" = "compact"): string {
  const issuer = exploreIssuerLabel(coin.mint);
  if (!issuer) return coin.name;
  return mode === "full" ? `${issuer} · Anthropic` : issuer;
}

/**
 * Astrolabe Market Heat: share of the hot (Jupiter trending, headline-filtered
 * by the caller) coins whose real 24h change is up. Exact mints only, deduped,
 * finite changes only. Null when the feed has nothing real to count — the dial
 * shows a dash, never an invented percentage.
 */
export function marketHeat(coins: readonly { mint: string; change24hPct: number | null }[]): { pct: number; up: number; total: number } | null {
  const seen = new Set<string>();
  let up = 0;
  let total = 0;
  for (const coin of coins) {
    const mint = validSolanaMint(coin.mint);
    if (!mint || seen.has(mint)) continue;
    if (typeof coin.change24hPct !== "number" || !Number.isFinite(coin.change24hPct)) continue;
    seen.add(mint);
    total += 1;
    if (coin.change24hPct > 0) up += 1;
  }
  if (total === 0) return null;
  return { pct: Math.round((up / total) * 100), up, total };
}

/**
 * Market Heat plaque mood (Design 1 Engraved Gold Flames, Joe 2026-12-30):
 * flames when hot, frost when cold, quiet middle between. Intensity 0..1
 * scales the decoration with the real percentage — hotter market, taller
 * flames; colder market, deeper frost. Unknown feed = no decoration mood,
 * the plaque keeps its honest dash.
 */
export function marketHeatMood(pct: number | null): { mood: "hot" | "mid" | "cold" | "unknown"; intensity: number } {
  if (pct === null || !Number.isFinite(pct)) return { mood: "unknown", intensity: 0 };
  const clamped = Math.min(100, Math.max(0, pct));
  if (clamped >= 60) return { mood: "hot", intensity: 0.45 + ((clamped - 60) / 40) * 0.55 };
  if (clamped <= 40) return { mood: "cold", intensity: 0.45 + ((40 - clamped) / 40) * 0.55 };
  return { mood: "mid", intensity: 0.35 };
}

/**
 * Astrolabe inner ticks: 30 segments lit in proportion to exact feed mints
 * whose mint account the feed actually read this cycle (safetyState
 * "checked"). Counts are the real deduped numbers; the label says exactly
 * that, nothing more.
 */
export function checkedMintTicks(coins: readonly { mint: string; safetyState: "checked" | "not-checked" }[]): { checked: number; total: number; litTicks: number; ticks: number } {
  const ticks = 30;
  const seen = new Map<string, boolean>();
  for (const coin of coins) {
    const mint = validSolanaMint(coin.mint);
    if (!mint) continue;
    seen.set(mint, (seen.get(mint) ?? false) || coin.safetyState === "checked");
  }
  const total = seen.size;
  const checked = [...seen.values()].filter(Boolean).length;
  return { checked, total, litTicks: total === 0 ? 0 : Math.round((checked / total) * ticks), ticks };
}

export type AstrolabeMarker = {
  mint: string;
  symbol: string;
  /** The exact-mint row's own https logo, or null for the initial medallion. */
  image: string | null;
  initial: string;
  /** 0 = hottest (first in Jupiter trending order). */
  rank: number;
  /** SVG radius from dial center: hottest furthest out, cooler closer in. */
  radius: number;
};

/**
 * Astrolabe coin markers (Joe 2026-12-30): real logos, hottest furthest out.
 * Hotness is the Jupiter 1h trending order Explore already fetches (headline-
 * filtered by the caller) — rank 0 is the hottest coin and sits on the outer
 * ring; each cooler rank steps inward. A logo only ever comes from the same
 * exact-mint row: a copycat wearing a known symbol on a different mint gets
 * its own logo or the initial medallion, never a borrowed one. Capped at 8
 * so logos stay legible on the smaller dial instead of overlapping.
 */
export function astrolabeMarkers(
  coins: readonly { mint: string; symbol: string; image: string | null }[],
  max = 8,
): AstrolabeMarker[] {
  const seen = new Set<string>();
  const kept: Array<{ mint: string; symbol: string; image: string | null }> = [];
  for (const coin of coins) {
    const mint = validSolanaMint(coin.mint);
    if (!mint || seen.has(mint)) continue;
    seen.add(mint);
    kept.push({
      mint,
      symbol: coin.symbol,
      // Same-origin proxy only: CSP img-src is 'self', so a raw remote logo
      // URL would be blocked and every marker would fall back to a letter.
      image: typeof coin.image === "string" && /^https:\/\/[^\s"'<>]+$/i.test(coin.image) ? privateImageSrc(coin.image) : null,
    });
    if (kept.length >= max) break;
  }
  const OUTER = 147;
  const INNER = 123;
  return kept.map((coin, rank) => ({
    ...coin,
    initial: (coin.symbol.trim().slice(0, 1) || "?").toUpperCase(),
    rank,
    radius: kept.length === 1 ? OUTER : OUTER - ((OUTER - INNER) * rank) / (kept.length - 1),
  }));
}
