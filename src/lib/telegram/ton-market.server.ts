// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram-only TON Market feed (see ton-market.ts for the validation rules).
 *
 * One budgeted GeckoTerminal pools/multi call for exactly the eleven pinned
 * DeDust pools in TRADABLE_JETTONS — no trending/discovery page, no user input
 * in the URL, fewer upstream calls than the two pages this replaced. Native
 * GRAM's price comes from the cached Instaswap catalog alone (the shared web
 * feed would spend a trending call just for that row); its 24h stays an
 * honest dash. The tab parameter is still accepted but TON has one pinned
 * answer, so there is one cache entry. 120s cache, in-flight de-duplication,
 * stale last-good when the pinned call gives nothing, unavailable said out
 * loud otherwise. A 429 goes through the existing bounded transient retry,
 * every attempt spends the shared GeckoTerminal budget, and a budget denial
 * is not retried.
 */
import { isMarketTab, type MarketCoin, type MarketTab } from "@/lib/vela/market-coins";
import { loadNativeMarketCoins, type MarketCoinFeed } from "@/lib/vela/market-feed.server";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { pinnedTonJettons, telegramNativeTon, telegramTonMarketCoins } from "@/lib/telegram/ton-market";
import { withTransientRetry } from "@/lib/retry-429.server";
import { spendUpstream } from "@/lib/upstream-budget.server";

const FEED_TTL_MS = 120_000;

/** The only GeckoTerminal URL this feed ever fetches: local constants only. */
export const PINNED_TON_POOLS_URL =
  `https://api.geckoterminal.com/api/v2/networks/ton/pools/multi/${TRADABLE_JETTONS.map((e) => e.pool).join(",")}` +
  "?include=base_token,quote_token";

export type TelegramTonMarketDeps = {
  pinnedPools: (url: string) => Promise<unknown | null>;
  natives: () => Promise<MarketCoin[]>;
  now?: () => number;
};

let feedCache: { at: number; value: MarketCoinFeed } | null = null;
let feedInflight: Promise<MarketCoinFeed> | null = null;

export function clearTelegramTonMarketCache(): void {
  feedCache = null;
  feedInflight = null;
}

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
};

async function build(deps: TelegramTonMarketDeps): Promise<MarketCoinFeed> {
  const [payload, natives] = await Promise.all([
    deps.pinnedPools(PINNED_TON_POOLS_URL).catch(() => null),
    deps.natives().catch(() => [] as MarketCoin[]),
  ]);
  const jettons = pinnedTonJettons(payload);
  const coins = telegramTonMarketCoins(telegramNativeTon(natives), jettons);
  return {
    network: "ton",
    tab: "trending",
    coins,
    networks: [],
    updatedAt: Date.now(),
    stale: false,
    unavailable: coins.length === 0,
    sources: jettons.length ? ["geckoterminal"] : [],
  };
}

export async function loadTelegramTonMarket(tabRaw: string, deps: TelegramTonMarketDeps = defaultDeps): Promise<MarketCoinFeed> {
  const tab: MarketTab = isMarketTab(tabRaw) ? tabRaw : "trending";
  const withTab = (feed: MarketCoinFeed) => ({ ...feed, tab });
  const now = deps.now ?? Date.now;
  if (feedCache && now() - feedCache.at < FEED_TTL_MS) return withTab(feedCache.value);
  if (feedInflight) return feedInflight.then(withTab);
  const job = build(deps)
    .then((feed) => {
      // Nothing pinned came back (down, 429, budget): last good stale beats
      // a native-only or empty answer dressed as live. A partial pinned
      // answer is real and is cached; missing coins dash honestly.
      if (!feed.coins.some((c) => !c.native)) {
        if (feedCache) return { ...feedCache.value, stale: true };
        return feed;
      }
      feedCache = { at: now(), value: feed };
      return feed;
    })
    .catch(() => feedCache ? { ...feedCache.value, stale: true }
      : { network: "ton", tab: "trending" as MarketTab, coins: [], networks: [], updatedAt: Date.now(), stale: false, unavailable: true, sources: [] })
    .finally(() => { feedInflight = null; });
  feedInflight = job;
  return job.then(withTab);
}
