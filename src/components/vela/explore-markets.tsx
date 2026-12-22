// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useMemo, useState } from "react";
import { Heart, ShieldCheck } from "lucide-react";
import { formatCompactUsd } from "@/lib/vela/format";
import { formatTokenPrice } from "@/lib/vela/explore-search";
import { sortMemeCoins, type MemeCoin, type MemeFeed } from "@/lib/vela/memecoins";
import { openCoinSheet } from "@/lib/vela/open-coin";
import type { NewsSnapshot, TrendingCoin } from "@/lib/vela/social";
import { useVela } from "@/lib/vela/store";
import { useLivePrices } from "@/lib/vela/use-live";
import { ChangeText, CoinImage, SectionHeader } from "@/components/vela/explore-ui";
import { Sparkline } from "@/components/vela/sparkline";
import { WatchStar } from "@/components/vela/watch-star";
import type { XchainDestination } from "@/lib/vela/xchain-targets";
import { isBigWatchItem } from "@/lib/vela/market-coins";
import { exploreDisplayName, exploreIssuerLabel, exploreTokenCheckHref, headlineCoins, shortMint, staleDataLabel } from "@/lib/vela/explore-presentation";
import { solMarketBalanceLine, type SolMarketBalance } from "@/lib/telegram/market";
import { engravedGoldCard, engravedKicker } from "@/components/vela/ui";

export type ExploreBalanceFor = (mint: string, symbol: string) => SolMarketBalance | null;

function TokenCheckLink({ mint, symbol }: { mint: string; symbol: string }) {
  const href = exploreTokenCheckHref(mint);
  if (!href) return null;
  return <a href={href} aria-label={`Token Check ${symbol}, exact mint ${mint}`} className="grid size-11 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-black/40 text-[#e0b86a]"><ShieldCheck className="size-5" aria-hidden /></a>;
}
function BalanceLine({ balance }: { balance: SolMarketBalance | null }) {
  const line = solMarketBalanceLine(balance);
  return line ? <span className="block truncate text-xs font-bold text-[#e0b86a] tabular-nums">{line}</span> : null;
}

type Row = {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
  image: string | null;
  priceUsd: number | null;
  marketCapUsd: number | null;
  capLabel: "MC" | "FDV";
  change24hPct: number | null;
  /** Watchlist coin on another chain: no Solana mint, so no live price, sparkline or coin sheet. */
  other?: { network: string; xchain: XchainDestination | null };
};

function fromMeme(coin: MemeCoin): Row {
  return {
    mint: coin.mint,
    symbol: coin.symbol,
    name: coin.name,
    decimals: coin.decimals,
    image: coin.image,
    priceUsd: coin.priceUsd,
    marketCapUsd: coin.marketCapUsd,
    capLabel: coin.marketCapKind === "fdv" ? "FDV" : "MC",
    change24hPct: null,
  };
}

// ---------- Hot Markets ----------

/** Jupiter-verified only (#290 rejects audit.isSus and malformed mints). Verified is canonical-ticker evidence, never safe/official. New pools stay under New. */
export function HotMarkets({ news, balanceFor }: { news: NewsSnapshot | null; balanceFor: ExploreBalanceFor }) {
  const coins = useMemo(() => headlineCoins(news?.trending ?? []).slice(0, 10), [news]);
  const mints = useMemo(() => coins.map((coin) => coin.mint), [coins]);
  const prices = useLivePrices(mints, 30_000);
  const stale = staleDataLabel(news?.trendingStale, news?.trendingUpdatedAt);
  return (
    <section className="mt-6">
      <div className="px-5">
        <p className={engravedKicker}>Jupiter verified · not a safety verdict</p>
        <SectionHeader title="Hot Markets" onMore={() => useVela.getState().setTab("market")} right={stale ? <span className="text-[11px] text-muted">{stale}</span> : undefined} />
      </div>
      <div className="mt-2 flex snap-x gap-3 overflow-x-auto scroll-px-5 px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {coins.length === 0
          ? Array.from({ length: 3 }, (_, i) => (
              <div key={i} className={`${engravedGoldCard} h-[10rem] w-44 shrink-0 p-3`}>
                {!news ? <div className="h-full animate-pulse rounded-control bg-surface-2/60" /> : i === 0 ? <p className="text-xs text-muted">Verified market data is unavailable right now.</p> : null}
              </div>
            ))
          : coins.map((coin) => <HotCard key={coin.mint} coin={coin} balance={balanceFor(coin.mint, coin.symbol)} change={prices[coin.mint]?.change24hPct ?? coin.change24hPct} livePrice={prices[coin.mint]?.priceUsd ?? null} />)}
      </div>
    </section>
  );
}

function HotCard({ coin, change, livePrice, balance }: { coin: TrendingCoin; change: number | null; livePrice: number | null; balance: SolMarketBalance | null }) {
  const price = livePrice ?? coin.priceUsd;
  return (
    <div className={`${engravedGoldCard} relative w-44 shrink-0 snap-start p-3`}>
      <button type="button" onClick={() => openCoinSheet({ ...coin, priceUsd: price, change24hPct: change }, balance)} className="block w-full pr-9 text-left">
        <span className="flex items-center gap-2">
          <CoinImage src={coin.image} symbol={coin.symbol} small />
          <span className="min-w-0">
            <span className="block truncate text-sm font-black">{coin.symbol}</span>
            <span className="block truncate text-[11px] text-muted">{exploreDisplayName(coin)}</span>
          </span>
        </span>
        <span className="mt-2 block text-base font-black tabular-nums">{formatTokenPrice(price)}</span>
        <span className="flex items-center justify-between gap-2 text-[11px] text-muted">
          <span className="truncate">{coin.marketCapUsd ? `MC ${formatCompactUsd(coin.marketCapUsd)}` : "MC —"}</span>
          <ChangeText pct={change} />
        </span>
        <span className="mt-1 block"><Sparkline mint={coin.mint} width={132} height={24} change24hPct={change} /></span>
        <BalanceLine balance={balance} />
        <span className="block font-mono text-[10px] text-muted">{shortMint(coin.mint)}</span>
      </button>
      <span className="absolute top-1 right-1"><WatchStar item={{ mint: coin.mint, symbol: coin.symbol, name: coin.name, decimals: coin.decimals, image: coin.image }} /></span>
      <span className="absolute right-2 bottom-2"><TokenCheckLink mint={coin.mint} symbol={coin.symbol} /></span>
    </div>
  );
}

// ---------- Explore Markets ----------

const CHIPS = [
  { id: "watchlist", label: "Watchlist" },
  { id: "trending", label: "Trending" },
  { id: "memes", label: "Memes" },
  { id: "new", label: "New" },
] as const;
type Chip = (typeof CHIPS)[number]["id"];

export function ExploreMarkets({ feed, news, balanceFor, practice = false }: { feed: MemeFeed | null; news: NewsSnapshot | null; balanceFor: ExploreBalanceFor; practice?: boolean }) {
  const watchlist = useVela((state) => state.watchlist);
  const [chip, setChip] = useState<Chip>("trending");
  const [expanded, setExpanded] = useState(false);

  const all = useMemo<Row[]>(() => {
    const memes = feed?.coins ?? [];
    const memeByMint = new Map(memes.map((coin) => [coin.mint, coin]));
    const trendByMint = new Map((news?.trending ?? []).map((coin) => [coin.mint, coin]));
    if (chip === "watchlist") {
      return watchlist.filter(isBigWatchItem).map((item): Row => {
        if (item.network && item.network !== "sol") {
          return {
            mint: item.mint,
            symbol: item.symbol,
            name: item.name,
            decimals: item.decimals,
            image: item.image,
            priceUsd: item.priceUsd ?? null,
            marketCapUsd: item.marketCapUsd ?? null,
            capLabel: "MC",
            change24hPct: item.change24hPct ?? null,
            other: { network: item.network, xchain: item.xchain ?? null },
          };
        }
        const meme = memeByMint.get(item.mint);
        const trend = trendByMint.get(item.mint);
        return {
          mint: item.mint,
          symbol: item.symbol,
          name: item.name,
          decimals: item.decimals,
          image: item.image ?? meme?.image ?? trend?.image ?? null,
          priceUsd: meme?.priceUsd ?? trend?.priceUsd ?? null,
          marketCapUsd: trend?.marketCapUsd ?? meme?.marketCapUsd ?? null,
          capLabel: !trend?.marketCapUsd && meme?.marketCapKind === "fdv" ? "FDV" : "MC",
          change24hPct: trend?.change24hPct ?? null,
        };
      });
    }
    if (chip === "trending") {
      return headlineCoins(news?.trending ?? []).map((coin) => ({
        mint: coin.mint,
        symbol: coin.symbol,
        name: coin.name,
        decimals: coin.decimals,
        image: coin.image,
        priceUsd: coin.priceUsd,
        marketCapUsd: coin.marketCapUsd ?? null,
        capLabel: "MC",
        change24hPct: coin.change24hPct,
      }));
    }
    return headlineCoins(sortMemeCoins(memes, chip === "new" ? "new" : "volume")).map(fromMeme);
  }, [chip, feed, news, watchlist]);

  const rows = useMemo(() => all.slice(0, expanded ? 15 : 5), [all, expanded]);
  const mints = useMemo(() => rows.filter((row) => !row.other).map((row) => row.mint), [rows]);
  const prices = useLivePrices(mints, 30_000);
  const loading = chip === "trending" ? !news : chip === "watchlist" ? false : !feed;
  const stale = chip === "trending" ? staleDataLabel(news?.trendingStale, news?.trendingUpdatedAt) : chip === "watchlist" ? null : staleDataLabel(feed?.stale, feed?.updatedAt);

  return (
    <section className="mt-7 px-5">
      <p className={engravedKicker}>Exact mint · check first</p>
      <SectionHeader title="Explore Markets" onMore={() => useVela.getState().setTab("market")} right={stale ? <span className="text-[11px] text-muted">{stale}</span> : undefined} />
      <div role="tablist" aria-label="Market lists" className="-mx-5 mt-2 flex gap-2 overflow-x-auto px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {CHIPS.map((item) => {
          const active = chip === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setChip(item.id);
                setExpanded(false);
              }}
              className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium ${
                active ? "border-accent bg-accent text-on-accent" : "border-line bg-surface text-muted"
              }`}
            >
              {item.id === "watchlist" ? <Heart className="size-3.5" fill={active ? "currentColor" : "none"} aria-hidden /> : null}
              {item.label}
            </button>
          );
        })}
      </div>

      <div className={`${engravedGoldCard} mt-3`}>
        {rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">
            {chip === "watchlist"
              ? "Tap the star on any coin to add it to your watchlist."
              : loading
                ? "Loading live markets…"
                : "Live market data is unavailable right now."}
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((row, i) => {
              const quote = prices[row.mint];
              const price = quote?.priceUsd ?? row.priceUsd;
              const change = quote?.change24hPct ?? row.change24hPct;
              const issuer = row.other ? null : exploreIssuerLabel(row.mint);
              const cap = row.marketCapUsd !== null ? ` · ${formatCompactUsd(row.marketCapUsd)} ${row.capLabel}` : "";
              return (
                <li key={row.mint} className="flex items-center pr-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (row.other) {
                        if (row.other.xchain) return practice ? useVela.getState().openPracticeXchain(row.other.xchain) : useVela.getState().openXchain(row.other.xchain);
                        return useVela.getState().setToast("Swap to other chains doesn't offer this coin yet.");
                      }
                      openCoinSheet({ ...row, priceUsd: price, change24hPct: change }, balanceFor(row.mint, row.symbol));
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-1 pl-3.5 text-left"
                  >
                    <span className="relative shrink-0">
                      <CoinImage src={row.image} symbol={row.symbol} />
                      <RankBadge rank={i + 1} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-black">{row.symbol}</span>
                      {issuer ? (
                        <span className="flex min-w-0 text-xs text-muted">
                          <span className="shrink-0">{issuer}</span>
                          {cap ? <span className="min-w-0 truncate">{cap}</span> : null}
                        </span>
                      ) : (
                        <span className="block truncate text-xs text-muted">
                          {row.name}
                          {cap}
                        </span>
                      )}
                      {!row.other ? <><BalanceLine balance={balanceFor(row.mint, row.symbol)} /><span className="block font-mono text-[10px] text-muted">{shortMint(row.mint)}</span></> : null}
                    </span>
                    {row.other ? null : <span className="hidden min-[390px]:block"><Sparkline mint={row.mint} width={48} height={24} change24hPct={change} /></span>}
                    <span className="shrink-0 text-right">
                      <span className="block text-sm font-medium tabular-nums">{formatTokenPrice(price)}</span>
                      <ChangeText pct={change} className="block text-xs" />
                    </span>
                  </button>
                  {!row.other ? <TokenCheckLink mint={row.mint} symbol={row.symbol} /> : null}
                  <WatchStar
                    item={{
                      mint: row.mint,
                      symbol: row.symbol,
                      name: row.name,
                      decimals: row.decimals,
                      image: row.image,
                      ...(row.other ? { network: row.other.network, xchain: row.other.xchain, priceUsd: row.priceUsd, change24hPct: row.change24hPct, marketCapUsd: row.marketCapUsd } : {}),
                    }}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {all.length > 5 ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="h-11 w-full border-t border-line text-sm font-medium text-accent"
          >
            {expanded ? "Show less" : "Show more"}
          </button>
        ) : null}
      </div>
    </section>
  );
}

const MEDALS: Record<number, string> = { 1: "bg-[#e0b86a] text-[#1a1408]", 2: "bg-[#c9ccd3] text-[#16171a]", 3: "bg-[#c4834a] text-[#1d1006]" };

function RankBadge({ rank }: { rank: number }) {
  return (
    <span
      className={`absolute -top-1 -left-1 grid h-[18px] min-w-[18px] place-items-center rounded-full border-2 border-surface px-1 font-mono text-[9px] leading-none font-bold ${
        MEDALS[rank] ?? "bg-surface-2 text-muted"
      }`}
    >
      {rank}
    </span>
  );
}
