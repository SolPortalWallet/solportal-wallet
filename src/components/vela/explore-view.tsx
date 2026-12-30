// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useMemo, useRef, useState } from "react";
import { Globe, Search, X } from "lucide-react";
import { DISCOVER_APPS } from "@/lib/vela/discover";
import { formatCompactUsd } from "@/lib/vela/format";
import { formatTokenPrice, looksLikeUrl, matchApps, matchTokens, type SearchToken } from "@/lib/vela/explore-search";
import { openCoinSheet } from "@/lib/vela/open-coin";
import { useVela } from "@/lib/vela/store";
import { TOKENS, tokenByMint } from "@/lib/vela/tokens";
import { useMemeFeed } from "@/lib/vela/use-live";
import { useNews } from "@/lib/vela/use-news";
import { Mark, TokenMark } from "@/components/vela/ui";
import { AccountAvatar } from "@/components/vela/wallets-sheet";
import { ExploreAstrolabe } from "@/components/vela/explore-astrolabe";
import { ExploreBanners } from "@/components/vela/explore-banners";
import { ExploreMarkets, HotMarkets } from "@/components/vela/explore-markets";
import { AppRow, Discover, Recents } from "@/components/vela/explore-discover";
import { NewsSection } from "@/components/vela/news-section";
import { LearnCard } from "@/components/vela/explore-learn";
import { CoinImage, SectionHeader } from "@/components/vela/explore-ui";
import { useWalletNetwork } from "@/lib/vela/network";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import { solMarketBalanceForWallet } from "@/lib/telegram/market";
import { exploreDisplayName, shortMint } from "@/lib/vela/explore-presentation";
import { engravedKicker } from "@/components/vela/ui";
import { practiceChartAllowed } from "@/lib/vela/practice-pitch";

export function ExploreView() {
  const [query, setQuery] = useState("");
  const { feed } = useMemeFeed(false, 30_000);
  const net = useWalletNetwork();
  const watching = useVela((state) => state.watchAddress) !== null;
  const practiceWallet = useVela((state) => Boolean(state.wallet));
  const practice = net.ready && practiceChartAllowed({ telegram: false, network: net.network, hasPracticeWallet: practiceWallet, watching });
  // Market's one holdings read, once per Explore mount; never a read per row.
  const holdings = useMainnetHoldings(net.ready && net.network === "mainnet" && net.unlocked && !watching ? net.mainnetAddress : null);
  const balanceFor = (mint: string, symbol: string) => solMarketBalanceForWallet({ network: "sol", address: mint, symbol }, { ready: net.ready, walletNetwork: net.network, address: net.mainnetAddress, watching, unlocked: net.unlocked, holdings });
  const { news, failed } = useNews();
  const searching = query.trim().length > 0;

  return (
    <div className="pb-8">
      <header className="px-5 pt-5 pb-1">
        <div className="flex items-end justify-between gap-3">
          <p className={engravedKicker}>Solana discovery</p>
          <p className="font-mono text-[10px] font-bold tracking-[0.22em] text-muted uppercase">No. 05 · Astrolabe</p>
        </div>
        <h1 className="mt-1 font-serif text-[42px] leading-none font-semibold tracking-tight text-[#f3e3bd]">Explore</h1>
        <div className="mt-2.5 flex items-center gap-3">
          <span aria-hidden className="h-[2px] w-14 shrink-0 rounded bg-[#e0b86a]" />
          <span aria-hidden className="h-px min-w-0 flex-1 bg-[#e0b86a]/30" />
        </div>
        <p className="mt-2 text-sm text-muted">Apps, coins and safety tools.</p>
      </header>
      <TopBar query={query} onQuery={setQuery} />
      {searching ? null : (
        <ExploreAstrolabe trending={news?.trending ?? []} feedCoins={feed?.coins ?? []} trendingStale={news?.trendingStale} trendingUpdatedAt={news?.trendingUpdatedAt} practice={practice} />
      )}
      {searching ? (
        <SearchResults query={query} feedCoins={feed?.coins ?? []} trending={news?.trending ?? []} onDone={() => setQuery("")} balanceFor={balanceFor} />
      ) : (
        <>
          <ExploreBanners />
          <HotMarkets news={news} balanceFor={balanceFor} />
          <ExploreMarkets feed={feed} news={news} balanceFor={balanceFor} practice={practice} />
          <Discover />
          <Recents />
          <LearnCard />
          <NewsSection news={news} failed={failed} />
        </>
      )}
    </div>
  );
}

function TopBar({ query, onQuery }: { query: string; onQuery: (value: string) => void }) {
  const setSheet = useVela((state) => state.setSheet);
  const openExternal = useVela((state) => state.openExternal);
  const activeAccount = useVela((state) => state.accounts.find((account) => account.id === state.activeAccountId) ?? null);
  const input = useRef<HTMLInputElement>(null);
  const isUrl = looksLikeUrl(query);

  return (
    <div className="sticky top-0 z-30 border-b border-[#e0b86a]/25 bg-bg/90 px-5 pt-2.5 pb-3 backdrop-blur-md">
      <form
        className="flex items-center gap-3"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (looksLikeUrl(query)) {
            openExternal(query.trim());
            onQuery("");
            input.current?.blur();
          } else {
            input.current?.blur();
          }
        }}
      >
        <button type="button" onClick={() => setSheet({ kind: "wallets" })} aria-label="My wallets" className="shrink-0 rounded-full">
          {activeAccount ? <AccountAvatar name={activeAccount.name} active size="sm" /> : <Mark className="size-9" />}
        </button>
        <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-[#e0b86a]/40 bg-black/45 px-4 shadow-[inset_0_2px_10px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(240,205,132,0.1)] focus-within:border-[#e0b86a]/80">
          {isUrl ? <Globe className="size-4 shrink-0 text-accent" aria-hidden /> : <Search className="size-4 shrink-0 text-muted" aria-hidden />}
          <input
            ref={input}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Search apps or type URL"
            aria-label="Search apps or type URL"
            enterKeyHint={isUrl ? "go" : "search"}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted"
          />
          {query ? (
            <button type="button" aria-label="Clear" onClick={() => onQuery("")} className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-muted">
              <X className="size-4" />
            </button>
          ) : null}
        </label>
      </form>
    </div>
  );
}

function SearchResults({
  query,
  feedCoins,
  trending,
  onDone,
  balanceFor,
}: {
  query: string;
  feedCoins: SearchToken[];
  trending: SearchToken[];
  onDone: () => void;
  balanceFor: (mint: string, symbol: string) => { amountText: string | null } | null;
}) {
  const openExternal = useVela((state) => state.openExternal);
  const isUrl = looksLikeUrl(query);
  const apps = useMemo(() => matchApps(DISCOVER_APPS, query), [query]);
  const tokens = useMemo(() => {
    const known: SearchToken[] = TOKENS.map((token) => ({
      mint: token.mint,
      symbol: token.symbol,
      name: token.name,
      decimals: token.decimals,
      image: null,
      priceUsd: null,
    }));
    return matchTokens([...known, ...trending, ...feedCoins], query);
  }, [feedCoins, query, trending]);

  return (
    <div className="px-5 pt-2">
      {isUrl ? (
        <button
          type="button"
          onClick={() => {
            openExternal(query.trim());
            onDone();
          }}
          className="mt-2 flex w-full items-center gap-3 rounded-card border border-accent/40 bg-surface px-3.5 py-3 text-left"
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">
            <Globe className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Open website</span>
            <span className="block truncate font-mono text-xs text-muted">{query.trim()}</span>
          </span>
        </button>
      ) : null}

      {apps.length > 0 ? (
        <div className="mt-5">
          <SectionHeader title="Apps" />
          <ul className="mt-2 divide-y divide-line rounded-card border border-line bg-surface">
            {apps.map((app) => (
              <li key={app.id}>
                <AppRow app={app} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tokens.length > 0 ? (
        <div className="mt-5">
          <SectionHeader title="Tokens" />
          <ul className="mt-2 divide-y divide-line rounded-card border border-line bg-surface">
            {tokens.map((token) => (
              <li key={token.mint}>
                <button type="button" onClick={() => openCoinSheet(token, balanceFor(token.mint, token.symbol))} className="flex w-full items-center gap-3 px-3.5 py-3 text-left">
                  {tokenByMint(token.mint) ? <TokenMark symbol={token.symbol} src={token.image} /> : <CoinImage src={token.image} symbol={token.symbol} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{token.symbol}</span>
                    <span className="block truncate text-xs text-muted">
                      {exploreDisplayName(token, "full")}
                      {token.marketCapUsd ? ` · ${formatCompactUsd(token.marketCapUsd)} MC` : ""}
                    </span>
                    <span className="block font-mono text-[10px] text-muted">{shortMint(token.mint)}</span>
                  </span>
                  {token.priceUsd !== null ? <span className="shrink-0 text-sm tabular-nums">{formatTokenPrice(token.priceUsd)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!isUrl && apps.length === 0 && tokens.length === 0 ? (
        <p className="mt-10 text-center text-sm text-muted">
          No apps or tokens match “{query.trim()}”.
          <br />
          Type a full address like <span className="font-mono text-fg">jup.ag</span> to open a site.
        </p>
      ) : null}
    </div>
  );
}
