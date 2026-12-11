// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram-only expanded TON Market feed (see ton-market.ts for why it exists and
 * why the web/dApp Market is untouched).
 *
 * Sources: the same free GeckoTerminal TON pools the shared feed already reads,
 * first page from that feed's own cache plus one extra page cached here, without
 * the Instaswap-swappable filter. STON.fi's free API was checked and not added:
 * it covers one DEX's assets and pools, while GeckoTerminal already aggregates
 * the TON DEXes this list needs, so a second upstream would add a failure mode
 * and a merge rule for no clear gain. Native TON comes from the shared feed, so
 * its price matches the rest of the app. When GeckoTerminal gives nothing, the
 * shared (shorter, filtered) TON list is the fallback; when that is empty too,
 * the last good answer is served stale, or unavailable is said out loud.
 *
 * No user input reaches an upstream URL: the tab is one of three fixed values,
 * the network slug and pages are constants. Server cache plus in-flight
 * de-duplication keep upstream calls to at most one extra page per tab per
 * cache window, however many people open Market.
 */
import { isMarketTab, type MarketTab } from "@/lib/vela/market-coins";
import { geckoUrl, loadGeckoFirstPage, loadMarketCoins, type MarketCoinFeed } from "@/lib/vela/market-feed.server";
import { expandedTonJettons, nativeTonPoolAddress, telegramNativeTon, telegramTonMarketCoins } from "@/lib/telegram/ton-market";
import { withTransientRetry } from "@/lib/retry-429.server";

const FEED_TTL_MS = 120_000;
const PAGE_TTL_MS = 300_000;
const FAIL_TTL_MS = 5_000;

export type TelegramTonMarketDeps = {
  firstPage: (tab: MarketTab) => Promise<unknown | null>;
  secondPage: (tab: MarketTab) => Promise<unknown | null>;
  shared: (tab: MarketTab) => Promise<MarketCoinFeed>;
};

type Stamp<T> = { at: number; value: T };
const feedCache = new Map<MarketTab, Stamp<MarketCoinFeed>>();
const feedInflight = new Map<MarketTab, Promise<MarketCoinFeed>>();
const pageCache = new Map<MarketTab, Stamp<unknown | null>>();
const pageInflight = new Map<MarketTab, Promise<unknown | null>>();

export function clearTelegramTonMarketCache(): void {
  feedCache.clear();
  feedInflight.clear();
  pageCache.clear();
  pageInflight.clear();
}

async function getJson(url: string, timeoutMs = 5_000): Promise<unknown | null> {
  try {
    const res = await withTransientRetry(async () => {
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

/** Second GeckoTerminal TON page, cached longer than the feed: it only widens the list, prices refresh with page one. */
function loadSecondPage(tab: MarketTab): Promise<unknown | null> {
  const now = Date.now();
  const hit = pageCache.get(tab);
  if (hit && now - hit.at < (hit.value ? PAGE_TTL_MS : FAIL_TTL_MS)) return Promise.resolve(hit.value);
  const running = pageInflight.get(tab);
  if (running) return running;
  const job = getJson(geckoUrl("ton", tab, 2))
    .then((payload) => {
      pageCache.set(tab, { at: Date.now(), value: payload });
      return payload;
    })
    .finally(() => pageInflight.delete(tab));
  pageInflight.set(tab, job);
  return job;
}

const defaultDeps: TelegramTonMarketDeps = {
  firstPage: (tab) => loadGeckoFirstPage("ton", tab),
  secondPage: loadSecondPage,
  shared: (tab) => loadMarketCoins("ton", tab),
};

async function build(tab: MarketTab, deps: TelegramTonMarketDeps): Promise<MarketCoinFeed> {
  const [first, second, shared] = await Promise.all([
    deps.firstPage(tab).catch(() => null),
    deps.secondPage(tab).catch(() => null),
    deps.shared(tab).catch(() => null),
  ]);
  const pages = [first, second].filter((page) => page !== null);
  const jettons = expandedTonJettons(pages);
  const native = telegramNativeTon(shared?.coins ?? []);
  if (jettons.length) {
    return {
      network: "ton",
      tab,
      coins: telegramTonMarketCoins(native, jettons, nativeTonPoolAddress(pages)),
      networks: [],
      updatedAt: Date.now(),
      // Second page alone can be up to PAGE_TTL_MS old: never dress it as live.
      stale: first === null,
      unavailable: false,
      sources: ["geckoterminal"],
    };
  }
  // GeckoTerminal gave nothing usable: the shared filtered TON list is still real prices.
  const fallback = shared ? telegramTonMarketCoins(native, shared.coins) : [];
  if (shared && fallback.length) {
    return { ...shared, network: "ton", tab, networks: [], coins: fallback };
  }
  return { network: "ton", tab, coins: [], networks: [], updatedAt: Date.now(), stale: false, unavailable: true, sources: [] };
}

export async function loadTelegramTonMarket(tabRaw: string, deps: TelegramTonMarketDeps = defaultDeps): Promise<MarketCoinFeed> {
  const tab: MarketTab = isMarketTab(tabRaw) ? tabRaw : "trending";
  const now = Date.now();
  const hit = feedCache.get(tab);
  if (hit && now - hit.at < FEED_TTL_MS) return hit.value;
  const running = feedInflight.get(tab);
  if (running) return running;
  const job = build(tab, deps)
    .then((feed) => {
      if (feed.unavailable) {
        const last = feedCache.get(tab);
        return last ? { ...last.value, stale: true } : feed;
      }
      if (!feed.stale) feedCache.set(tab, { at: Date.now(), value: feed }); // stale is shown, not held for the whole TTL
      return feed;
    })
    .catch(() => {
      const last = feedCache.get(tab);
      if (last) return { ...last.value, stale: true };
      return { network: "ton", tab, coins: [], networks: [], updatedAt: Date.now(), stale: false, unavailable: true, sources: [] } satisfies MarketCoinFeed;
    })
    .finally(() => feedInflight.delete(tab));
  feedInflight.set(tab, job);
  return job;
}
