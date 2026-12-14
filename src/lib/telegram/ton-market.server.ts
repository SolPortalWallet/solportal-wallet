// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram-only TON Market feed (see ton-market.ts for the validation rules).
 *
 * One budgeted GeckoTerminal pools/multi call for exactly the eleven pinned
 * pools in TRADABLE_JETTONS — no trending/discovery page, no user input
 * in the URL, fewer upstream calls than the two pages this replaced. Native
 * GRAM's price comes from the cached Instaswap catalog alone (the shared web
 * feed would spend a trending call just for that row); its 24h stays an
 * honest dash. The tab parameter is still accepted but TON has one pinned
 * answer, so there is one cache entry. 120s cache, in-flight de-duplication,
 * stale last-good when the pinned call gives nothing, unavailable said out
 * loud otherwise. A 429 goes through the existing bounded transient retry,
 * every attempt spends the shared GeckoTerminal budget, and a budget denial
 * is not retried.
 *
 * Blanking fix (Joe's phone 2026-12-13: GRAM priced, all eleven jettons
 * dashed, upstream full again minutes later): last-good was per-instance
 * memory only, so a cold serverless instance meeting one transient failure
 * or budget denial answered native-only — and that answer said
 * unavailable=false, so the CDN and the client cached the blank. Now the
 * pinned last-good is also written through to the existing shared Redis/KV
 * when configured (the sparklines pattern: bounded, fail-open, memory still
 * works unconfigured) and re-validated on every read, and every degraded
 * answer — unavailable, stale, or thin partial — is no-store, so no CDN
 * copy can outlive the failure. What protects the GeckoTerminal budget
 * instead is a per-instance origin cooldown (ton-market.ts): 30s of
 * re-serving the same degraded answer with no upstream call, however many
 * clients ask; the client's bounded auto-retries land past it, with
 * jitter. Only a fresh full answer earns the 120s TTL cache.
 *
 * A partial pinned answer never replaces a fuller last-good still inside
 * its age bound — not the separate fullest memory copy, not the shared
 * one — and when a fuller copy exists the list serves that, said stale
 * with its age, rather than a fresh answer that dashes coins the copy
 * can price: one complete snapshot with an honest age beats a blanked
 * list (and beats merging two snapshots under one time), and no display
 * price is ever quoted or signed from (a quote re-reads the pinned pool). With nothing fuller, the partial is real and served, but
 * only for the cooldown, never the 120s TTL, so recovery is at most 30s
 * away. A shared-store read error or timeout is not an absent copy: it
 * skips the partial write entirely, since the copy it could not read may
 * be the full one. A full answer needs no read and always writes.
 */
import { Redis } from "@upstash/redis";
import { isMarketTab, type MarketCoin, type MarketTab } from "@/lib/vela/market-coins";
import { loadNativeMarketCoins, type MarketCoinFeed } from "@/lib/vela/market-feed.server";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { cleanTonMarketLastGood, pinnedTonJettons, telegramNativeTon, telegramTonMarketCoins, TON_MARKET_FAILURE_COOLDOWN_MS, TON_MARKET_LAST_GOOD_MAX_AGE_MS, type TonMarketLastGood } from "@/lib/telegram/ton-market";
import { redisCredentials } from "@/lib/rate-store";
import { withTransientRetry } from "@/lib/retry-429.server";
import { spendUpstream } from "@/lib/upstream-budget.server";

const FEED_TTL_MS = 120_000;

/** The only GeckoTerminal URL this feed ever fetches: local constants only. */
export const PINNED_TON_POOLS_URL =
  `https://api.geckoterminal.com/api/v2/networks/ton/pools/multi/${TRADABLE_JETTONS.map((e) => e.pool).join(",")}` +
  "?include=base_token,quote_token";

/** Shared public last-good store (existing Redis/KV when configured). One fixed key, public prices only. */
export type TonMarketStore = {
  get: () => Promise<unknown>;
  set: (value: TonMarketLastGood) => Promise<void>;
};

export type TelegramTonMarketDeps = {
  pinnedPools: (url: string) => Promise<unknown | null>;
  natives: () => Promise<MarketCoin[]>;
  now?: () => number;
  store?: TonMarketStore | null;
};

/** Fresh FULL answer only, for the 120s TTL. Degraded answers never land here. */
let feedCache: { at: number; value: MarketCoinFeed } | null = null;
/** The fullest usable pinned answer this instance has seen, kept apart from the TTL cache so a thin partial can never overwrite it. */
let memoryGood: TonMarketLastGood | null = null;
/** The last degraded answer and when upstream may be asked again (TON_MARKET_FAILURE_COOLDOWN_MS). */
let cooldown: { until: number; value: MarketCoinFeed } | null = null;
let feedInflight: Promise<MarketCoinFeed> | null = null;

export function clearTelegramTonMarketCache(): void {
  feedCache = null;
  memoryGood = null;
  cooldown = null;
  feedInflight = null;
}

let redis: Redis | null | undefined;
function sharedRedis(): Redis | null {
  if (redis === undefined) { const c = redisCredentials(process.env); redis = c ? new Redis({ url: c.url, token: c.token }) : null; }
  return redis;
}
/** One bounded store operation: a slow Redis never delays the feed past this. */
const timed = <T,>(p: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), 600); })])
    .finally(() => clearTimeout(timer));
};
/**
 * The configured Redis/KV, or nothing when unconfigured (memory still
 * works). Errors are deliberately NOT swallowed here: a failed read must
 * reach the caller as a failure, never as an absent copy (see build).
 * Retained exactly the age bound the cleaner enforces.
 */
const sharedStore: TonMarketStore = {
  get: async () => { const r = sharedRedis(); return r ? r.get("tgmarket:v1:ton-pinned") : null; },
  set: async (value) => { const r = sharedRedis(); if (r) await r.set("tgmarket:v1:ton-pinned", value, { ex: TON_MARKET_LAST_GOOD_MAX_AGE_MS / 1000 }); },
};

async function getJson(url: string, timeoutMs = 5_000): Promise<unknown | null> {
  try {
    const res = await withTransientRetry(async () => {
      if (!(await spendUpstream(url))) return new Response(null, { status: 403 }); // shared ceiling: no retry storm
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

const defaultDeps: TelegramTonMarketDeps = {
  pinnedPools: (url) => getJson(url),
  natives: () => loadNativeMarketCoins("ton"),
  store: sharedStore,
};

/**
 * One feed answer. No pinned jettons is unavailable even when GRAM priced:
 * the rows still render with Try again, but nothing may cache that blank
 * (route no-store, client never caches unavailable). updatedAt is when the
 * pinned answer actually came from upstream, so a stale copy keeps its
 * original time instead of dressing up as just loaded.
 */
function feedOf(native: MarketCoin | null, jettons: MarketCoin[], at: number, stale: boolean): MarketCoinFeed {
  return {
    network: "ton",
    tab: "trending",
    coins: telegramTonMarketCoins(native, jettons),
    networks: [],
    updatedAt: at,
    stale,
    unavailable: jettons.length === 0,
    sources: jettons.length ? ["geckoterminal"] : [],
  };
}

/** This instance's fullest copy, through the same cleaner and age bound as the shared one. */
function memoryLastGood(now: number): TonMarketLastGood | null {
  const clean = memoryGood ? cleanTonMarketLastGood(memoryGood, now) : null;
  if (!clean) memoryGood = null;
  return clean;
}

/** Keep a candidate only if it is fuller than memory, or as full and no older. A thinner answer changes nothing. */
function rememberLastGood(candidate: TonMarketLastGood, now: number): void {
  const current = memoryLastGood(now);
  if (!current || candidate.jettons.length > current.jettons.length
    || (candidate.jettons.length === current.jettons.length && candidate.at >= current.at)) memoryGood = candidate;
}

/**
 * One bounded shared read. `ok: false` is a read that errored or timed
 * out — unknown, never absent — so the caller may serve around it but
 * must not write over a copy it could not see. No store configured is a
 * clean absent.
 */
async function readShared(deps: TelegramTonMarketDeps, now: number): Promise<{ ok: true; value: TonMarketLastGood | null } | { ok: false }> {
  if (!deps.store) return { ok: true, value: null };
  try {
    return { ok: true, value: cleanTonMarketLastGood(await timed(deps.store.get()), now) };
  } catch {
    return { ok: false };
  }
}

/** Best-effort shared write: the answer in hand is served either way. */
async function writeShared(deps: TelegramTonMarketDeps, value: TonMarketLastGood): Promise<void> {
  try {
    if (deps.store) await timed(deps.store.set(value));
  } catch { /* best effort, including a store that throws outright */ }
}

/** Park a degraded answer for the cooldown: no TTL cache, no upstream call until it ends. */
function coolDown(feed: MarketCoinFeed, at: number): MarketCoinFeed {
  feedCache = null;
  cooldown = { until: at + TON_MARKET_FAILURE_COOLDOWN_MS, value: feed };
  return feed;
}

/**
 * The parked degraded answer, or null past the cooldown. A last-good that
 * crosses its age bound mid-cooldown stops being prices at once — the
 * native row alone, unavailable — rather than riding the cooldown past
 * the bound; upstream is still not asked early.
 */
function cooldownFeed(now: number): MarketCoinFeed | null {
  if (!cooldown) return null;
  if (now >= cooldown.until) { cooldown = null; return null; }
  const feed = cooldown.value;
  if (feed.coins.some((c) => !c.native) && now - feed.updatedAt > TON_MARKET_LAST_GOOD_MAX_AGE_MS)
    return { ...feed, coins: feed.coins.filter((c) => c.native), stale: false, unavailable: true, sources: [] };
  return feed;
}

async function build(deps: TelegramTonMarketDeps, now: () => number): Promise<MarketCoinFeed> {
  const [payload, natives] = await Promise.all([
    deps.pinnedPools(PINNED_TON_POOLS_URL).catch(() => null),
    deps.natives().catch(() => [] as MarketCoin[]),
  ]);
  const native = telegramNativeTon(natives);
  const jettons = pinnedTonJettons(payload);
  const at = now();
  if (jettons.length >= TRADABLE_JETTONS.length) {
    // Fresh and full: the only answer that earns the TTL cache. At least
    // as full as anything stored, so it writes shared without a read — a
    // store that would fail a read cannot stop a full repair.
    const feed = feedOf(native, jettons, at, false);
    feedCache = { at, value: feed };
    cooldown = null;
    rememberLastGood({ at, jettons }, at);
    await writeShared(deps, { at, jettons });
    return feed;
  }
  // Degraded — a thin partial, or nothing pinned (down, 429, budget).
  // One shared read, folded into the fullest memory copy, so a cold
  // instance learns the full list it is about to stand in with.
  const shared = await readShared(deps, now());
  if (shared.ok && shared.value) rememberLastGood(shared.value, now());
  const known = memoryLastGood(now());
  if (jettons.length && (!known || jettons.length >= known.jettons.length)) {
    // Nothing fuller is known: the partial is real and served fresh, and
    // becomes last-good. Shared, it only replaces a copy that was read
    // and is no fuller (or none usable); a read error or timeout skips
    // the write, because the unseen copy may be the full eleven.
    // Residual: no compare-and-swap, so two instances racing inside the
    // same second could still land the thinner copy last; the next full
    // answer repairs it, and either copy is real and re-validated.
    rememberLastGood({ at, jettons }, at);
    if (shared.ok && (!shared.value || jettons.length >= shared.value.jettons.length))
      await writeShared(deps, { at, jettons });
    return coolDown(feedOf(native, jettons, at, false), at);
  }
  // A fuller last-good beats a thin fresh answer (and, of course, a
  // blank): the full list, said stale with its original time so the
  // client can show its age, GRAM still read above. Nothing usable
  // anywhere is an honest unavailable. Either way the cooldown, not a
  // TTL, is all that stands between this and the next upstream ask.
  return coolDown(known ? feedOf(native, known.jettons, known.at, true) : feedOf(native, [], at, false), at);
}

export async function loadTelegramTonMarket(tabRaw: string, deps: TelegramTonMarketDeps = defaultDeps): Promise<MarketCoinFeed> {
  const tab: MarketTab = isMarketTab(tabRaw) ? tabRaw : "trending";
  const withTab = (feed: MarketCoinFeed) => ({ ...feed, tab });
  const now = deps.now ?? Date.now;
  if (feedCache && now() - feedCache.at < FEED_TTL_MS) return withTab(feedCache.value);
  const parked = cooldownFeed(now());
  if (parked) return withTab(parked);
  if (feedInflight) return feedInflight.then(withTab);
  const job = build(deps, now)
    .catch(() => {
      // Even an unexpected build failure cools down: an exception loop
      // must not become an upstream loop.
      const at = now();
      const last = memoryLastGood(at);
      return coolDown(last ? feedOf(null, last.jettons, last.at, true) : feedOf(null, [], at, false), at);
    })
    .finally(() => { feedInflight = null; });
  feedInflight = job;
  return job.then(withTab);
}
