import { useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, BadgeCheck, ExternalLink, Globe, Star, Info, MessageCircle, Pause, Play, Search, Send as SendIcon, X } from "lucide-react";
import { formatCompactUsd, formatUsd, formatWhen, shortAddr } from "@/lib/vela/format";
import { TICKER_COINS, TOP_COINS, type TopCoin } from "@/lib/vela/market-tickers";
import { sparkMatchesPrice } from "@/lib/vela/sparks";
import type { PickerToken } from "@/lib/vela/token-picker";
import { buyRatio, formatAge, MEME_SORTS, sortMemeCoins, type MemeCoin, type MemeSort } from "@/lib/vela/memecoins";
import { useVela, type WatchItem } from "@/lib/vela/store";
import { useLivePrices, useMemeFeed, useNow, type LiveQuote } from "@/lib/vela/use-live";
import { useTokenSearch } from "@/lib/vela/use-token-search";
import { useNews } from "@/lib/vela/use-news";
import { hostOf } from "@/lib/vela/explore-search";
import { safeHttpUrl } from "@/lib/vela/open-url";
import type { Headline } from "@/lib/vela/social";
import { TokenMark } from "@/components/vela/ui";
import { WatchStar } from "@/components/vela/watch-star";

// Movers ticker draws from the majors, the top-coins list and xStocks, deduped.
const MOVER_COINS = [...TICKER_COINS, ...TOP_COINS.filter((top) => !TICKER_COINS.some((coin) => coin.mint === top.mint))];
const TICKER_MINTS = MOVER_COINS.map((coin) => coin.mint);

export function MarketView() {
  // One shared price poll for the banner, ticker and Top coins (TOP_MINTS is a subset of TICKER_MINTS).
  const prices = useLivePrices(TICKER_MINTS, 30_000);
  const sparks = useSparks();
  return (
    <div className="pt-5 pb-8">
      <div className="px-5">
        <h1 className="text-3xl font-semibold tracking-tight">Market</h1>
      </div>
      <NewsTicker />
      <Ticker prices={prices} />
      <div className="px-5">
        <TopCoins prices={prices} sparks={sparks} />
        <Memecoins />
      </div>
    </div>
  );
}

/** 24h series per Top coin mint from /api/sparks (each validated server-side against its live price). */
function useSparks(): Record<string, number[]> {
  const [sparks, setSparks] = useState<Record<string, number[]>>({});
  useEffect(() => {
    let alive = true;
    void fetch("/api/sparks")
      .then((res) => (res.ok ? (res.json() as Promise<{ sparks?: Record<string, number[]> }>) : null))
      .then((body) => {
        if (alive && body?.sparks) setSparks(body.sparks);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return sparks;
}

/** A series is drawn only when it is this coin's own: its last close agrees with the live price. */
function ownSpark(points: number[] | undefined, quote: LiveQuote | undefined): number[] | undefined {
  return sparkMatchesPrice(points, quote?.priceUsd) ? points : undefined;
}

// ---------- Search ----------

const SEARCH_PREVIEW = 6;

function MarketSearch() {
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const { results, searching, error } = useTokenSearch(query);
  const setSheet = useVela((state) => state.setSheet);
  const q = query.trim();
  const open = (token: PickerToken) =>
    setSheet({
      kind: "asset",
      amount: 0,
      token: {
        symbol: token.symbol,
        name: token.name,
        mint: token.mint,
        decimals: token.decimals,
        priceUsd: token.priceUsd,
        image: token.icon,
      },
    });
  const rows = showAll ? results : results.slice(0, SEARCH_PREVIEW);
  return (
    <div className="mt-3">
      <label className="flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-3 focus-within:border-accent">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setShowAll(false);
          }}
          placeholder="Search any Solana token or paste mint"
          aria-label="Search tokens"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <button type="button" aria-label="Clear search" className="-mr-1 grid size-8 place-items-center text-muted" onClick={() => setQuery("")}>
            <X className="size-4" />
          </button>
        ) : null}
      </label>
      {q ? (
        <div className="mt-2" aria-live="polite">
          {searching && !results.length ? (
            <ul className="divide-y divide-line rounded-card border border-line bg-surface" aria-label="Searching">
              {[0, 1, 2].map((key) => (
                <li key={key} className="flex items-center gap-3 px-4 py-3">
                  <span className="size-10 shrink-0 animate-pulse rounded-full bg-surface-2" />
                  <span className="h-4 flex-1 animate-pulse rounded bg-surface-2" />
                </li>
              ))}
            </ul>
          ) : error && !results.length ? (
            <p className="rounded-card border border-line bg-surface px-4 py-4 text-center text-sm text-muted">Search is unavailable right now. Try again in a moment.</p>
          ) : !results.length ? (
            <p className="rounded-card border border-line bg-surface px-4 py-4 text-center text-sm text-muted">No tokens match "{q}".</p>
          ) : (
            <>
              <ul className={`divide-y divide-line rounded-card border border-line bg-surface ${searching ? "opacity-60" : ""}`} aria-label="Search results">
                {rows.map((token) => (
                  <SearchRow key={token.mint} token={token} onOpen={() => open(token)} />
                ))}
              </ul>
              {results.length > SEARCH_PREVIEW ? (
                <button type="button" className="mt-1 w-full py-2 text-sm text-accent" onClick={() => setShowAll((value) => !value)}>
                  {showAll ? "Show less" : `Show ${results.length - SEARCH_PREVIEW} more`}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SearchRow({ token, onOpen }: { token: PickerToken; onOpen: () => void }) {
  return (
    <li className="flex items-center gap-1 pr-2">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 text-left" onClick={onOpen}>
        <TokenMark symbol={token.symbol} src={token.icon} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate font-medium">{token.symbol}</span>
            {token.verified ? <BadgeCheck className="size-3.5 shrink-0 text-accent" aria-label="Verified" /> : null}
          </span>
          <span className="block truncate text-xs text-muted">{token.name}</span>
        </span>
        {token.priceUsd !== null ? <span className="shrink-0 text-right text-sm tabular-nums">{priceText(token.priceUsd)}</span> : null}
      </button>
      <WatchStar size="sm" item={{ mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, image: token.icon }} />
    </li>
  );
}

// ---------- Price helpers ----------

function priceText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 0.01) return formatUsd(value);
  if (value === 0) return "$0.00";
  const zeros = Math.max(0, Math.floor(-Math.log10(value)));
  return `$${value.toFixed(Math.min(12, zeros + 3))}`;
}

function Change({ pct, className }: { pct: number | null | undefined; className?: string }) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return <span className={`text-muted ${className ?? ""}`}>—</span>;
  const up = pct >= 0;
  const Arrow = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 tabular-nums ${up ? "text-emerald-400" : "text-danger"} ${className ?? ""}`}>
      <Arrow className="size-3.5" aria-hidden />
      {Math.abs(pct).toFixed(2)}%
    </span>
  );
}

// ---------- News ticker ----------

/** Seconds each headline card takes to scroll past: slow enough to read (~30 px/s). */
const NEWS_SECONDS_PER_CARD = 9;

/** Slow-scrolling Solana headline cards with pictures (same /api/news feed as Explore). Hidden until headlines load. */
function NewsTicker() {
  const { news } = useNews();
  const [open, setOpen] = useState<Headline | null>(null);
  const headlines = (news?.headlines ?? []).slice(0, 12);
  if (!headlines.length) return null;
  const cards = (copy: number) =>
    headlines.map((item) => (
      <button
        key={`${copy}-${item.url}`}
        type="button"
        tabIndex={copy === 0 ? 0 : -1}
        aria-hidden={copy === 0 ? undefined : true}
        onClick={() => setOpen(item)}
        className="mr-3 flex h-[76px] w-[272px] shrink-0 items-center gap-3 rounded-card border border-line bg-surface p-2 text-left"
      >
        <NewsPicture item={item} className="size-[60px] rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[13px] leading-snug font-semibold text-pretty">{item.title}</span>
          <span className="mt-1 block truncate text-[11px] text-muted">
            {item.source}
            {item.publishedAt ? ` · ${formatWhen(item.publishedAt)}` : ""}
          </span>
        </span>
      </button>
    ));
  return (
    <section className="mt-4" aria-label="Solana news">
      <p className="px-5 font-mono text-[10px] font-semibold tracking-widest text-[#e0b86a] uppercase">Solana news</p>
      <div className="ticker-viewport mt-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div className="ticker-track flex w-max pl-5" style={{ animationDuration: `${headlines.length * NEWS_SECONDS_PER_CARD}s` }}>
          {cards(0)}
          {cards(1)}
        </div>
      </div>
      {open ? <ArticleSheet item={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

/** Article image from the feed, else the source's favicon. */
function NewsPicture({ item, className }: { item: Headline; className: string }) {
  const host = hostOf(item.url);
  const favicon = host ? `https://www.google.com/s2/favicons?domain=${host}&sz=128` : null;
  const candidates = [item.image ?? null, favicon].filter((src): src is string => Boolean(src));
  const [attempt, setAttempt] = useState(0);
  const src = candidates[attempt];
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden border border-line bg-surface-2 ${className}`}>
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          className={src === favicon ? "size-8 rounded-md" : "size-full object-cover"}
          onError={() => setAttempt((value) => value + 1)}
        />
      ) : null}
    </span>
  );
}

/**
 * In-app article preview: picture, headline and the feed's own summary. News sites block being shown
 * inside other apps, so "Read full article" opens the browser straight away instead of a blocked frame.
 */
function ArticleSheet({ item, onClose }: { item: Headline; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={item.title} onClick={onClose}>
      <div
        className="max-h-[85dvh] w-full overflow-y-auto rounded-t-[24px] border-t border-line bg-bg px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
        {item.image ? <img src={item.image} alt="" className="aspect-video w-full rounded-card border border-line object-cover" /> : null}
        <p className="mt-4 text-xs text-muted">
          {item.source}
          {item.publishedAt ? ` · ${formatWhen(item.publishedAt)}` : ""}
        </p>
        <h2 className="mt-1 text-xl leading-snug font-semibold text-balance">{item.title}</h2>
        {item.summary ? <p className="mt-3 text-[15px] leading-relaxed text-pretty text-muted">{item.summary}</p> : null}
        {/* Feed URLs come from third parties: only http(s) links are rendered (audit L3). */}
        {safeHttpUrl(item.url) ? (
          <a
            href={safeHttpUrl(item.url)!}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-control bg-[#e0b86a] font-semibold text-black"
          >
            Read full article <ExternalLink className="size-4" aria-hidden />
          </a>
        ) : null}
        <button type="button" onClick={onClose} className="mt-2 h-11 w-full text-sm text-muted">
          Close
        </button>
      </div>
    </div>
  );
}

// ---------- Ticker ----------

function Ticker({ prices }: { prices: Record<string, LiveQuote> }) {
  const setSheet = useVela((state) => state.setSheet);
  // Top movers: biggest 24h swings first, either direction.
  const ordered = [...MOVER_COINS].sort(
    (a, b) => Math.abs(prices[b.mint]?.change24hPct ?? 0) - Math.abs(prices[a.mint]?.change24hPct ?? 0),
  );
  const chips = (copy: number) =>
    ordered.map((coin) => {
      const quote = prices[coin.mint];
      return (
        <button
          key={`${copy}-${coin.mint}`}
          type="button"
          tabIndex={copy === 0 ? 0 : -1}
          aria-hidden={copy === 0 ? undefined : true}
          onClick={() =>
            setSheet({
              kind: "asset",
              amount: 0,
              token: {
                symbol: coin.symbol,
                name: coin.name,
                mint: coin.mint,
                decimals: coin.decimals,
                priceUsd: quote?.priceUsd ?? null,
                change24hPct: quote?.change24hPct ?? null,
              },
            })
          }
          className="mr-2 inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-line bg-surface px-3 text-sm"
        >
          <span className="font-semibold">{coin.symbol}</span>
          <Change pct={quote?.change24hPct} className="text-xs" />
        </button>
      );
    });
  return (
    <div className="ticker-viewport mt-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Top movers, 24 hours">
      <div className="ticker-track flex w-max pl-5">
        {chips(0)}
        {chips(1)}
      </div>
    </div>
  );
}

// ---------- Watchlist ----------

// ---------- Top coins ----------

function Sparkline({ points, up }: { points: number[] | undefined; up: boolean }) {
  if (!points || points.length < 2) return <span className="block h-7 w-16" aria-hidden />;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const d = points
    .map((value, i) => `${i ? "L" : "M"}${((i / (points.length - 1)) * 64).toFixed(1)},${(26 - ((value - min) / span) * 24).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 64 28" className="block h-7 w-16" aria-hidden>
      <path d={d} fill="none" strokeWidth="1.5" strokeLinejoin="round" className={up ? "stroke-emerald-400" : "stroke-danger"} />
    </svg>
  );
}

function TopCoins({ prices, sparks }: { prices: Record<string, LiveQuote>; sparks: Record<string, number[]> }) {
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? TOP_COINS : TOP_COINS.slice(0, 5);
  return (
    <section className="mt-6">
      <h2 className="text-xl font-semibold tracking-tight">Top coins</h2>
      <p className="mt-1 text-xs text-muted">Established Solana-ecosystem assets. 24h change.</p>
      <MarketSearch />
      <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-surface">
        {rows.map((coin) => (
          <TopRow key={coin.mint} coin={coin} quote={prices[coin.mint]} points={ownSpark(sparks[coin.mint], prices[coin.mint])} />
        ))}
      </ul>
      <button type="button" className="mt-2 w-full py-2 text-sm text-accent" onClick={() => setExpanded((value) => !value)}>
        {expanded ? "Show less" : `Show ${TOP_COINS.length - 5} more`}
      </button>
    </section>
  );
}

function TopRow({ coin, quote, points }: { coin: TopCoin; quote: LiveQuote | undefined; points: number[] | undefined }) {
  const setSheet = useVela((state) => state.setSheet);
  const up = (quote?.change24hPct ?? 0) >= 0;
  return (
    <li>
      <button
        type="button"
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
        onClick={() =>
          setSheet({
            kind: "asset",
            amount: 0,
            token: { ...coin, priceUsd: quote?.priceUsd ?? null, change24hPct: quote?.change24hPct ?? null },
          })
        }
      >
        <TokenMark symbol={coin.symbol} src={coin.image} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{coin.symbol}</span>
          <span className="block truncate text-xs text-muted">{coin.name}</span>
        </span>
        <Sparkline points={points} up={up} />
        <span className="w-24 text-right">
          <span className="block text-sm tabular-nums">{priceText(quote?.priceUsd)}</span>
          <Change pct={quote?.change24hPct} className="text-xs" />
        </span>
      </button>
    </li>
  );
}

function WatchList() {
  const watchlist = useVela((state) => state.watchlist);
  const mints = useMemo(() => watchlist.map((item) => item.mint), [watchlist]);
  const prices = useLivePrices(mints, 30_000);
  if (!watchlist.length) {
    return (
      <p className="mt-3 rounded-card border border-line bg-surface px-4 py-6 text-center text-sm text-muted">
        Tap the star on any coin to save it here.
      </p>
    );
  }
  return (
    <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-surface">
      {watchlist.map((item) => (
        <WatchRow key={item.mint} item={item} quote={prices[item.mint]} />
      ))}
    </ul>
  );
}

function WatchRow({ item, quote }: { item: WatchItem; quote: LiveQuote | undefined }) {
  const setSheet = useVela((state) => state.setSheet);
  return (
    <li className="flex items-center gap-1 pr-2">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left"
        onClick={() =>
          setSheet({
            kind: "asset",
            amount: 0,
            token: { ...item, priceUsd: quote?.priceUsd ?? null, change24hPct: quote?.change24hPct ?? null },
          })
        }
      >
        <TokenMark symbol={item.symbol} src={item.image} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.symbol}</span>
          <span className="block truncate text-xs text-muted">{item.name}</span>
        </span>
        <span className="text-right">
          <span className="block text-sm tabular-nums">{priceText(quote?.priceUsd)}</span>
          <Change pct={quote?.change24hPct} className="text-xs" />
        </span>
      </button>
      <WatchStar size="sm" item={item} />
    </li>
  );
}

// ---------- Memecoins ----------

function Memecoins() {
  const [paused, setPaused] = useState(false);
  const [info, setInfo] = useState(false);
  const [sort, setSort] = useState<MemeSort | "watchlist">("new");
  const watching = sort === "watchlist";
  const { feed, error, loading } = useMemeFeed(paused || watching, 15_000, sort === "trending" ? "trending" : "new");
  const now = useNow(1_000);
  // Trending comes pre-ranked from its own feed; the rest sort the new-pools feed.
  const coins = useMemo(() => (feed ? (sort === "trending" || sort === "watchlist" ? feed.coins : sortMemeCoins(feed.coins, sort)) : []), [feed, sort]);
  const live = !paused && !error && !feed?.stale;

  return (
    <section className="mt-7">
      <div className="flex items-center gap-2">
        <h2 className="text-xl font-semibold tracking-tight">Memecoins</h2>
        <button
          type="button"
          onClick={() => setPaused((value) => !value)}
          aria-pressed={paused}
          aria-label={paused ? "Resume live feed" : "Pause live feed"}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5 text-xs"
        >
          <span className={`size-2 rounded-full ${live ? "animate-pulse bg-emerald-400" : "bg-muted"}`} />
          {paused ? "Paused" : "Live"}
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => setInfo((value) => !value)}
          aria-expanded={info}
          aria-label="About the badges"
          className="ml-auto grid size-9 place-items-center rounded-full text-muted"
        >
          <Info className="size-5" />
        </button>
      </div>
      <p className="mt-1 text-xs text-muted">
        {watching
          ? "Coins you've starred, with live prices."
          : `${sort === "trending" ? "Hottest Solana pools over the last 6 hours." : "New Solana pools."} Not advice: most new coins go to zero.`}
      </p>
      <div role="tablist" aria-label="Sort memecoins" className="[scrollbar-width:none] -mx-5 mt-3 flex gap-2 overflow-x-auto px-5">
        <button
          type="button"
          role="tab"
          aria-selected={watching}
          onClick={() => setSort("watchlist")}
          className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs ${watching ? "border-accent bg-accent text-on-accent" : "border-line bg-surface text-muted"}`}
        >
          <Star className={`size-3.5 ${watching ? "fill-current" : ""}`} aria-hidden />
          Watchlist
        </button>
        {MEME_SORTS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={sort === option.id}
            onClick={() => setSort(option.id)}
            className={`h-8 shrink-0 rounded-full border px-3 text-xs ${sort === option.id ? "border-accent bg-accent text-on-accent" : "border-line bg-surface text-muted"}`}
          >
            {option.label}
          </button>
        ))}
      </div>

      {info ? (
        <div role="note" className="mt-3 rounded-control border border-line bg-surface-2 p-3 text-xs leading-relaxed text-muted">
          <p>
            <span className="text-emerald-400">Mint revoked</span> means nobody can print more supply.{" "}
            <span className="text-danger">Mint on</span> means the creator still can.
          </p>
          <p className="mt-1.5">
            <span className="text-emerald-400">Freeze revoked</span> means your tokens can't be frozen.{" "}
            <span className="text-danger">Freeze on</span> means the creator can lock wallets so they can't sell.
          </p>
          <p className="mt-1.5">
            Red extension badges (Transfer fee, Permanent delegate, Transfer hook, Pausable, Non-transferable) are Token-2022 features
            that can tax, move, or block your tokens.
          </p>
          <p className="mt-1.5">
            Badges come straight from the on-chain mint account and are checked for the newest coins first, so a card with no badges
            hasn't been checked yet. MC is market cap (FDV when only fully diluted value is reported), Liq is pool liquidity, and B/S
            counts buys and sells over 24h. Data: GeckoTerminal and DexScreener.
          </p>
        </div>
      ) : null}

      {watching ? (
        <WatchList />
      ) : loading && !feed ? (
        <ul className="mt-3 space-y-3" aria-label="Loading">
          {[0, 1, 2].map((key) => (
            <li key={key} className="h-36 animate-pulse rounded-card border border-line bg-surface" />
          ))}
        </ul>
      ) : !feed?.coins.length ? (
        <p className="mt-3 rounded-card border border-line bg-surface px-4 py-6 text-center text-sm text-muted">
          {error ? "Couldn't reach the feed. It will retry on its own." : "No new pools right now."}
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {coins.map((coin) => (
            <MemeCard key={coin.mint} coin={coin} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function MemeCard({ coin, now }: { coin: MemeCoin; now: number }) {
  const setSheet = useVela((state) => state.setSheet);
  const setToast = useVela((state) => state.setToast);
  const openExternal = useVela((state) => state.openExternal);
  const ratio = buyRatio(coin.buys24h, coin.sells24h);
  const open = () =>
    setSheet({
      kind: "asset",
      amount: 0,
      token: {
        symbol: coin.symbol,
        name: coin.name,
        mint: coin.mint,
        decimals: coin.decimals ?? 6,
        priceUsd: coin.priceUsd,
        image: coin.image,
      },
    });
  const copyMint = (event: React.MouseEvent) => {
    event.stopPropagation();
    void navigator.clipboard
      ?.writeText(coin.mint)
      .then(() => setToast("Mint address copied"))
      .catch(() => {});
  };
  const socials: Array<{ key: string; url: string; label: string; icon: React.ReactNode }> = [];
  if (coin.socials.x) socials.push({ key: "x", url: coin.socials.x, label: "X", icon: <XLogo /> });
  if (coin.socials.telegram) socials.push({ key: "tg", url: coin.socials.telegram, label: "Telegram", icon: <SendIcon className="size-3.5" /> });
  if (coin.socials.discord) socials.push({ key: "dc", url: coin.socials.discord, label: "Discord", icon: <MessageCircle className="size-3.5" /> });
  if (coin.socials.website) socials.push({ key: "web", url: coin.socials.website, label: "Website", icon: <Globe className="size-3.5" /> });

  return (
    <li>
      <article
        role="button"
        tabIndex={0}
        aria-label={`${coin.symbol} details`}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open();
          }
        }}
        className="rounded-card border border-line bg-surface p-3 text-left"
      >
        <div className="flex items-start gap-3">
          <TokenMark symbol={coin.symbol} src={coin.image} />
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline gap-1.5">
              <span className="truncate font-semibold">{coin.symbol}</span>
              {coin.name.toLowerCase() !== coin.symbol.toLowerCase() ? <span className="truncate text-xs text-muted">{coin.name}</span> : null}
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              {coin.createdAt ? <span className="font-mono text-accent tabular-nums">{formatAge(now - coin.createdAt)}</span> : null}
              <button type="button" onClick={copyMint} className="font-mono" aria-label="Copy mint address">
                {shortAddr(coin.mint)}
              </button>
              {socials.map((social) => (
                <button
                  key={social.key}
                  type="button"
                  aria-label={social.label}
                  onClick={(event) => {
                    event.stopPropagation();
                    openExternal(social.url);
                  }}
                  className="grid size-6 place-items-center rounded-full border border-line text-fg"
                >
                  {social.icon}
                </button>
              ))}
            </p>
          </div>
          <WatchStar
            size="sm"
            item={{ mint: coin.mint, symbol: coin.symbol, name: coin.name, decimals: coin.decimals ?? 6, image: coin.image }}
          />
        </div>

        <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
          <Metric label={coin.marketCapKind === "fdv" ? "FDV" : "MC"} value={coin.marketCapUsd} />
          <Metric label="Liq" value={coin.liquidityUsd} />
          {coin.volume24hUsd === null && coin.volume5mUsd !== null ? (
            <Metric label="Vol 5m" value={coin.volume5mUsd} />
          ) : (
            <Metric label="Vol 24h" value={coin.volume24hUsd} />
          )}
        </dl>

        {ratio !== null ? (
          <div className="mt-3">
            <div className="flex justify-between text-xs tabular-nums">
              <span className="text-emerald-400">B {coin.buys24h ?? 0}</span>
              <span className="text-danger">S {coin.sells24h ?? 0}</span>
            </div>
            <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-danger/70" aria-hidden>
              <span className="h-full bg-emerald-400" style={{ width: `${Math.round(ratio * 100)}%` }} />
            </div>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <SafetyBadges coin={coin} />
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openExternal(coin.dexUrl);
            }}
            className="ml-auto h-7 rounded-full border border-line px-2.5 font-mono text-[11px] text-muted"
          >
            DexScreener
          </button>
        </div>
      </article>
    </li>
  );
}

function SafetyBadges({ coin }: { coin: MemeCoin }) {
  const safety = coin.safety;
  if (!safety) return null;
  return (
    <>
      {safety.mintRevoked !== null ? <Badge good={safety.mintRevoked} text={safety.mintRevoked ? "Mint revoked" : "Mint on"} /> : null}
      {safety.freezeRevoked !== null ? (
        <Badge good={safety.freezeRevoked} text={safety.freezeRevoked ? "Freeze revoked" : "Freeze on"} />
      ) : null}
      {safety.riskyExtensions.map((ext) => (
        <Badge key={ext} good={false} text={ext} />
      ))}
    </>
  );
}

function Badge({ good, text }: { good: boolean; text: string }) {
  return (
    <span
      className={`inline-flex h-6 items-center rounded-full border px-2 text-[11px] ${
        good ? "border-emerald-400/40 text-emerald-400" : "border-danger/50 text-danger"
      }`}
    >
      {text}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-control border border-line bg-surface-2 px-2 py-1.5">
      <dt className="font-mono text-[10px] text-muted uppercase">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums">{value !== null ? formatCompactUsd(value) : "—"}</dd>
    </div>
  );
}

function XLogo() {
  return (
    <svg viewBox="0 0 24 24" className="size-3" fill="currentColor" aria-hidden>
      <path d="M18.9 2H22l-7.6 8.7L23 22h-6.8l-5.3-6.9L4.8 22H1.7l8.1-9.3L1 2h7l4.8 6.3L18.9 2Zm-1.2 18h1.7L7.4 3.9H5.6L17.7 20Z" />
    </svg>
  );
}
