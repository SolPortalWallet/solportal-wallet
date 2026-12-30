// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { spendUpstream } from "@/lib/upstream-budget.server";
import { with429Retry } from "@/lib/retry-429.server";
import { jupHeaders, JUP_BASE } from "@/lib/vela/jupiter-api.server";
import { combineNewsSnapshot, parseJupiterTrending, publisherLink, rssItemImage, type Headline, type NewsSnapshot, type TokenLinks, type TrendingCoin } from "@/lib/vela/social";

const NEWS_TTL_MS = 5 * 60_000;
/** An empty trending leg is a transient failure, not data: cache it only briefly so
 *  Market Heat / Hot Markets recover on the next poll instead of sitting blank for
 *  the full news TTL (Joe's phone 2026-12-30). */
const NEWS_EMPTY_TRENDING_TTL_MS = 60_000;
const LINKS_TTL_MS = 6 * 60 * 60_000;

/** Free RSS feeds. `all` feeds are Solana-only; the rest are filtered by keyword. */
/** Item links must stay on the publisher's own hosts; an off-host link or guid is dropped. */
const FEEDS: Array<{ url: string; source: string; hosts: string[]; all?: boolean }> = [
  { url: "https://cointelegraph.com/rss/tag/solana", source: "Cointelegraph", hosts: ["cointelegraph.com", "www.cointelegraph.com"], all: true },
  { url: "https://decrypt.co/feed", source: "Decrypt", hosts: ["decrypt.co", "www.decrypt.co"] },
  { url: "https://www.coindesk.com/arc/outboundfeeds/rss/", source: "CoinDesk", hosts: ["coindesk.com", "www.coindesk.com"] },
  { url: "https://thedefiant.io/api/feed", source: "The Defiant", hosts: ["thedefiant.io", "www.thedefiant.io"] },
];
const SOLANA_WORDS =
  /\b(solana|sol|jupiter|phantom|bonk|pump\.fun|raydium|helius|firedancer|jito|marinade|backpack|meteora|orca|drift|kamino|wif|pyth|saga|seeker)\b/i;

let newsCache: { at: number; ttlMs: number; value: NewsSnapshot } | null = null;
/** The one news rebuild running on this instance, shared by every caller that arrives during it. */
let newsInFlight: Promise<NewsSnapshot> | null = null;

/** Test hook: drop the cached snapshot only. An in-flight rebuild keeps running and still owns its slot. */
export function clearNewsCache() {
  newsCache = null;
}

const linksCache = new Map<string, { at: number; value: TokenLinks }>();

async function getText(url: string, timeoutMs = 8_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: "follow", headers: { "user-agent": "Mozilla/5.0 SolPortal" } });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function decode(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function tag(block: string, name: string): string | null {
  const match = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return match ? decode(match[1]!) : null;
}

/** Feed description as plain text: tags stripped (twice, for entity-escaped HTML), whitespace collapsed, capped. */
export function feedSummary(raw: string | null, max = 320): string | null {
  if (!raw) return null;
  const text = decode(raw).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (text.length < 20) return null;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 40)).trimEnd()}…`;
}

async function loadFeed(feed: (typeof FEEDS)[number]): Promise<Headline[]> {
  const xml = await getText(feed.url);
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  const out: Headline[] = [];
  for (const item of items.slice(0, 40)) {
    const title = tag(item, "title");
    const link = publisherLink(tag(item, "link"), feed.hosts) ?? publisherLink(tag(item, "guid"), feed.hosts);
    if (!title || !link) continue;
    if (!feed.all && !SOLANA_WORDS.test(`${title} ${tag(item, "description") ?? ""}`)) continue;
    const date = Date.parse(tag(item, "pubDate") ?? "");
    out.push({
      title,
      url: link,
      source: feed.source,
      publishedAt: Number.isFinite(date) ? date : null,
      image: rssItemImage(item),
      summary: feedSummary(item.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? null),
    });
  }
  return out;
}

async function loadTrending(): Promise<TrendingCoin[]> {
  const url = `${JUP_BASE}/tokens/v2/toptrending/1h?limit=40`;
  // Same shared Jupiter budget as quotes/prices/explore (upstream-budget.server.ts): this
  // optional trending strip must never be an uncharged way around that ceiling. Denied means
  // no Jupiter call at all and the snapshot degrades to RSS-only (plus any last-good trending
  // rows still inside their hard expiry, marked stale by combineNewsSnapshot) — headlines
  // are free RSS and stay up. No route limit: a shared NAT/household IP is not abuse.
  if (!(await spendUpstream(url))) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    // Same bounded 429 retry as the Jupiter price leg: one rate-limited answer
    // must not blank Market Heat / Hot Markets for a whole cache cycle.
    const res = await with429Retry(() => fetch(url, { signal: controller.signal, headers: jupHeaders() }));
    if (!res.ok) {
      // Operator signal only: status code, never a key, IP or address.
      console.warn(`[solportal] jupiter trending answered ${res.status}; hot coins unavailable this cycle`);
      return [];
    }
    return parseJupiterTrending(await res.json());
  } finally {
    clearTimeout(timer);
  }
}

export async function loadNews(): Promise<NewsSnapshot> {
  const now = Date.now();
  if (newsCache && now - newsCache.at < newsCache.ttlMs) return newsCache.value;
  // Per-instance in-flight dedupe: a cold instance hit by a burst runs ONE set of RSS +
  // Jupiter calls, not one set per caller. The slot is taken synchronously (no await above
  // it), so parallel callers cannot slip between the check and the assignment, and it is
  // cleared in finally — a failed rebuild never leaves a stuck promise behind. Instances
  // still rebuild independently; the shared Jupiter budget is the cross-instance ceiling.
  if (newsInFlight) return newsInFlight;
  const flight: Promise<NewsSnapshot> = rebuildNews(now).finally(() => {
    if (newsInFlight === flight) newsInFlight = null;
  });
  newsInFlight = flight;
  return flight;
}

async function rebuildNews(now: number): Promise<NewsSnapshot> {
  const [feeds, trending] = await Promise.all([
    Promise.allSettled(FEEDS.map(loadFeed)),
    loadTrending().catch(() => [] as TrendingCoin[]),
  ]);
  const seen = new Set<string>();
  const headlines = feeds
    .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
    .filter((item) => {
      const key = item.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, 25);
  const value = combineNewsSnapshot({ now, headlines, trending, previous: newsCache?.value ?? null });
  newsCache = { at: now, ttlMs: value.trending.length > 0 ? NEWS_TTL_MS : NEWS_EMPTY_TRENDING_TTL_MS, value };
  return value;
}

export async function loadTokenLinks(mint: string): Promise<TokenLinks> {
  const now = Date.now();
  const hit = linksCache.get(mint);
  if (hit && now - hit.at < LINKS_TTL_MS) return hit.value;
  const empty: TokenLinks = { website: null, x: null, telegram: null, discord: null };
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return hit?.value ?? empty;
    const pairs = (await res.json()) as Array<{ info?: { websites?: Array<{ url?: string }>; socials?: Array<{ type?: string; url?: string }> } }>;
    const info = pairs.find((pair) => pair.info)?.info;
    const social = (type: string) => info?.socials?.find((item) => item.type === type)?.url ?? null;
    const value: TokenLinks = {
      website: info?.websites?.[0]?.url ?? null,
      x: social("twitter"),
      telegram: social("telegram"),
      discord: social("discord"),
    };
    if (linksCache.size >= 1_000 && !linksCache.has(mint)) linksCache.delete(linksCache.keys().next().value!);
    linksCache.set(mint, { at: now, value });
    return value;
  } catch {
    return hit?.value ?? empty;
  }
}
