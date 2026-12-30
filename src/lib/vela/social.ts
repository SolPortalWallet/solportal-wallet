// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { jupiterAuditIsSus, validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";

export type Headline = {
  title: string;
  url: string;
  source: string;
  /** Short plain-text summary from the feed's own description, when it has one. */
  summary?: string | null;
  publishedAt: number | null;
  /** Article image from the feed (media:thumbnail, media:content, enclosure, or first <img>). */
  image?: string | null;
};
export type TrendingCoin = {
  mint: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  change24hPct: number | null;
  image: string | null;
  decimals: number;
  /** Market cap reported by Jupiter, or null. */
  marketCapUsd?: number | null;
};
export type NewsSnapshot = {
  headlines: Headline[];
  trending: TrendingCoin[];
  /** Oldest source timestamp still on show (never reset by a failed refresh). */
  updatedAt: number;
  /** When the RSS headlines on show were actually fetched, or null with none. */
  headlinesUpdatedAt?: number | null;
  /** When the Jupiter trending rows on show were actually fetched, or null with none. */
  trendingUpdatedAt?: number | null;
  /** True when that source is a reused last-good copy, so its age can be labelled. */
  headlinesStale?: boolean;
  trendingStale?: boolean;
};

/** Hard expiry for a reused last-good copy: past this the source shows nothing, not old data. */
export const HEADLINES_MAX_STALE_MS = 6 * 60 * 60_000;
export const TRENDING_MAX_STALE_MS = 60 * 60_000;

/**
 * Jupiter trending rows SolPortal will show: Jupiter-verified (canonical ticker evidence,
 * not a safety verdict), `audit.isSus` rejected, exact 32-byte mint and proven integer
 * decimals. Malformed rows are dropped, never repaired or defaulted; slicing happens after
 * filtering so good rows backfill.
 */
export function parseJupiterTrending(body: unknown, limit = 15): TrendingCoin[] {
  if (!Array.isArray(body)) return [];
  const out: TrendingCoin[] = [];
  const seen = new Set<string>();
  for (const raw of body) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const mint = validSolanaMint(row.id);
    const decimals = validCoinDecimals(row.decimals);
    const symbol = typeof row.symbol === "string" ? row.symbol.trim() : "";
    if (row.isVerified !== true || jupiterAuditIsSus(row) || !mint || decimals === null || !symbol || seen.has(mint)) continue;
    seen.add(mint);
    const stats = row.stats24h && typeof row.stats24h === "object" && !Array.isArray(row.stats24h) ? (row.stats24h as Record<string, unknown>) : {};
    const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const price = finite(row.usdPrice);
    const mcap = finite(row.mcap);
    out.push({
      mint,
      symbol: symbol.slice(0, 16),
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim().slice(0, 48) : symbol,
      priceUsd: price !== null && price > 0 ? price : null,
      change24hPct: finite(stats.priceChange),
      image: typeof row.icon === "string" && /^https:\/\/[^\s"'<>]+$/i.test(row.icon) ? row.icon : null,
      decimals,
      marketCapUsd: mcap !== null && mcap > 0 ? mcap : null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * An RSS item link bound to its publisher: HTTPS, no credentials or odd port, and the host
 * exactly one of the feed's own hosts. A feed (or a guid) can never send a tap elsewhere.
 */
export function publisherLink(value: string | null | undefined, allowedHosts: readonly string[]): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  return allowedHosts.includes(url.hostname.toLowerCase()) ? url.toString() : null;
}

/**
 * One snapshot from a refresh attempt: each source keeps its own fetch time. A source that
 * came back empty reuses its last-good copy only inside its hard expiry, marked stale with
 * the original timestamp; past that it shows nothing.
 */
export function combineNewsSnapshot(args: {
  now: number;
  headlines: Headline[];
  trending: TrendingCoin[];
  previous: NewsSnapshot | null;
}): NewsSnapshot {
  const { now, previous } = args;
  const pick = <T,>(fresh: T[], old: T[] | undefined, oldAt: number | null | undefined, maxStaleMs: number) => {
    if (fresh.length) return { rows: fresh, at: now, stale: false };
    if (old?.length && typeof oldAt === "number" && now - oldAt <= maxStaleMs) return { rows: old, at: oldAt, stale: true };
    return { rows: [] as T[], at: null, stale: false };
  };
  const headlines = pick(args.headlines, previous?.headlines, previous?.headlinesUpdatedAt, HEADLINES_MAX_STALE_MS);
  const trending = pick(args.trending, previous?.trending, previous?.trendingUpdatedAt, TRENDING_MAX_STALE_MS);
  const stamps = [headlines.at, trending.at].filter((at): at is number => at !== null);
  return {
    headlines: headlines.rows,
    trending: trending.rows,
    updatedAt: stamps.length ? Math.min(...stamps) : now,
    headlinesUpdatedAt: headlines.at,
    trendingUpdatedAt: trending.at,
    headlinesStale: headlines.stale,
    trendingStale: trending.stale,
  };
}
export type TokenLinks = { website: string | null; x: string | null; telegram: string | null; discord: string | null };

function unescapeAttr(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

function httpsImage(value: string | undefined): string | null {
  if (!value) return null;
  const url = unescapeAttr(value.trim());
  return /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
}

/** Pull one image URL out of an RSS <item> block, or null. Pure: no network. */
export function rssItemImage(item: string): string | null {
  const attr = (pattern: RegExp) => httpsImage(item.match(pattern)?.[1]);
  const thumb = attr(/<media:thumbnail[^>]*\burl="([^"]+)"/i);
  if (thumb) return thumb;
  for (const match of item.matchAll(/<media:content\b([^>]*)>/gi)) {
    const attrs = match[1] ?? "";
    const url = httpsImage(attrs.match(/\burl="([^"]+)"/i)?.[1]);
    const type = attrs.match(/\btype="([^"]+)"/i)?.[1] ?? "";
    const medium = attrs.match(/\bmedium="([^"]+)"/i)?.[1] ?? "";
    if (url && (type.startsWith("image") || medium === "image" || (!type && !medium))) return url;
  }
  const enclosure = item.match(/<enclosure\b([^>]*)>/i)?.[1] ?? "";
  if (/\btype="image/i.test(enclosure)) {
    const url = httpsImage(enclosure.match(/\burl="([^"]+)"/i)?.[1]);
    if (url) return url;
  }
  const img = item.match(/<img[^>]+src=["']([^"']+)["']/i) ?? item.match(/&lt;img[^&]+src=(?:&quot;|")([^"&]+)/i);
  return httpsImage(img?.[1]);
}

/**
 * Merge a fresh /api/news answer over the last-good snapshot without letting
 * an empty leg wipe real rows: when the incoming trending (or headlines) leg
 * is empty but the previous leg is still inside its hard expiry, the previous
 * rows stay, marked stale with their original timestamp — the age is never
 * reset, and past expiry the empty leg wins so the dash stays honest. A real
 * fresh leg always wins. (Joe's phone 2026-12-30: one transient empty
 * trending leg, cached server-side, blanked Market Heat and Hot Markets.)
 */
export function mergeNewsSnapshot(incoming: NewsSnapshot, previous: NewsSnapshot | null, now = Date.now()): NewsSnapshot {
  if (!previous) return incoming;
  const merged: NewsSnapshot = { ...incoming };
  if (incoming.trending.length === 0 && previous.trending.length > 0
    && typeof previous.trendingUpdatedAt === "number" && now - previous.trendingUpdatedAt <= TRENDING_MAX_STALE_MS) {
    merged.trending = previous.trending;
    merged.trendingUpdatedAt = previous.trendingUpdatedAt;
    merged.trendingStale = true;
  }
  if (incoming.headlines.length === 0 && previous.headlines.length > 0
    && typeof previous.headlinesUpdatedAt === "number" && now - previous.headlinesUpdatedAt <= HEADLINES_MAX_STALE_MS) {
    merged.headlines = previous.headlines;
    merged.headlinesUpdatedAt = previous.headlinesUpdatedAt;
    merged.headlinesStale = true;
  }
  const stamps = [merged.headlinesUpdatedAt, merged.trendingUpdatedAt].filter((at): at is number => typeof at === "number");
  if (stamps.length) merged.updatedAt = Math.min(...stamps);
  return merged;
}
