// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Search, X } from "lucide-react";
import { formatAmt } from "@/lib/vela/format";
import { defaultSort, type MarketCoin, type MarketSortKey, type MarketTab } from "@/lib/vela/market-coins";
import { useVela } from "@/lib/vela/store";
import { writePreference } from "@/lib/vela/network";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import {
  jettonSheetCopy,
  pinnedHoldingText,
  tradableJettonIdForCoin,
  type PinnedMarketHoldings,
  SOL_HOME_LOGO,
  loadSolHomeQuote,
  telegramCoinLogo,
  telegramPriceText,
  showSolHomeRow,
  type SolHomeQuote,
  searchTelegramMarket,
  sortTelegramMarket,
  telegramMarketAction,
  telegramMarketCoins,
  telegramMarketStatus,
  telegramMarketUrl,
  tonHomeMarketRows,
  unpinnedJettonCheckAddress,
  type TelegramMarketNetwork,
} from "@/lib/telegram/market";
import { IconTile, PageBar, useRetryingImage } from "@/components/vela/more-ui";
import { SectionLabel } from "@/components/vela/ui";
import { TonPoolChart, TonSparkline, prewarmTonSparks, seedTonSparks } from "@/components/vela/ton-sparkline";
import type { SparkPoint } from "@/lib/vela/sparklines";
import { Sparkline } from "@/components/vela/sparkline";
import { SOL_HOME_MINT } from "@/lib/telegram/market";
import { lazyWithReload } from "@/lib/vela/chunk-reload";

// Loaded on demand, like TON Home: Buy/Sell reads the wallet's phrase-derived
// TON address, which lives in the keystore chunk that must stay out of the
// startup graph (scripts/key-bundle.test.mjs). Prices and charts need no keys.
const PinnedCoinTrade = lazyWithReload(() => import("@/components/vela/ton-coin-trade"));

/**
 * Telegram Market, separate from the web's multichain board (which is unchanged).
 * The Market tab is TON only; the Solana list is reached from Tools for Solana. Rules live in
 * lib/telegram/market.ts: TON is GRAM plus the tradable pins only, no links out.
 * Prices are public, so locked and private-key wallets can read them; native TON
 * taps go to TON Home, which already shows unlock or the no-phrase note.
 */

type Feed = { coins: MarketCoin[]; stale?: boolean; unavailable?: boolean; sources?: string[]; updatedAt?: number; sparks?: Record<string, SparkPoint[]> };

const TABS: Array<{ id: MarketTab; label: string }> = [
  { id: "trending", label: "Trending" },
  { id: "top", label: "Top" },
  { id: "surge", label: "Surge" },
];

const SORTS: Array<{ id: MarketSortKey; label: string }> = [
  { id: "popularity", label: "Popularity" },
  { id: "volume", label: "Volume" },
  { id: "change", label: "Change" },
];

/**
 * One in-memory feed per URL, shared by TON Home and the Market tab (and de-duplicated while a
 * request is in flight), so opening Market after Home does not refetch the same trending TON
 * list. 30s, matching the route's own cache-control. Failures are never cached, so Try again
 * always really tries again. Nothing is persisted and nothing about the user is sent.
 */
const FEED_TTL_MS = 30_000;
const feedCache = new Map<string, { at: number; feed: Feed }>();
const feedInFlight = new Map<string, Promise<Feed>>();

function loadFeed(url: string): Promise<Feed> {
  const hit = feedCache.get(url);
  if (hit && Date.now() - hit.at < FEED_TTL_MS) return Promise.resolve(hit.feed);
  const pending = feedInFlight.get(url);
  if (pending) return pending;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000); // server retries are bounded; never spin forever
  const request = fetch(url, { signal: controller.signal })
    .then((res) => (res.ok ? res.json() : null))
    .then((body: Feed | null) => {
      const feed: Feed =
        body && Array.isArray(body.coins) ? body : { coins: [], unavailable: true };
      if (!feed.unavailable) {
        feedCache.set(url, { at: Date.now(), feed });
        // TON feed only (Solana rows carry no pool): cached graphs render now, the rest warm in the background from Home.
        seedTonSparks(feed.sparks); prewarmTonSparks(feed.coins.filter((c) => c.network !== "ton" || c.native || tradableJettonIdForCoin(c)).map((c) => c.poolAddress));
      }
      return feed;
    })
    .catch(() => ({ coins: [], unavailable: true }) as Feed)
    .finally(() => { clearTimeout(timer); feedInFlight.delete(url); });
  feedInFlight.set(url, request);
  return request;
}

function useTelegramMarketFeed(network: TelegramMarketNetwork, tab: string, attempt: number, enabled = true) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setLoading(true);
    void loadFeed(telegramMarketUrl(network, tab)).then((body) => {
      if (!live) return;
      setFeed(body);
      setLoading(false);
    });
    return () => { live = false; };
  }, [network, tab, attempt, enabled]);
  return { feed, loading };
}

/** A pasted unpinned contract: read-only Jetton Check, never a coin row or trade. */
function CheckContractButton({ query }: { query: string }) {
  const address = unpinnedJettonCheckAddress(query);
  if (!address) return null;
  return (
    <button type="button" data-testid="ton-check-contract" onClick={() => window.location.assign(`/jetton-check?address=${encodeURIComponent(address)}`)} className="mt-3 h-11 w-full rounded-xl border-2 border-[#e0b86a] font-black text-[#e0b86a]">
      Check this contract
    </button>
  );
}

export function TelegramMarketView() {
  return <TelegramMarket network="ton" />;
}

/** Solana prices, secondary: only opened from Tools for Solana, never a tab or a Home banner. */
export function TelegramSolanaMarketPage() {
  const setMore = useVela((s) => s.setMore);
  return (
    <div>
      <PageBar title="Solana Market" onBack={() => setMore("assets")} />
      <TelegramMarket network="sol" embedded />
    </div>
  );
}

function TelegramMarket({ network, embedded = false }: { network: TelegramMarketNetwork; embedded?: boolean }) {
  const [tab, setTab] = useState<MarketTab>("trending");
  const [sort, setSort] = useState<MarketSortKey>("popularity");
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState<MarketCoin | null>(null);
  const setTabNav = useVela((s) => s.setTab);
  const openSwap = useVela((s) => s.openSwap);
  const { feed, loading } = useTelegramMarketFeed(network, tab, attempt);

  const rows = useMemo(
    () => sortTelegramMarket(searchTelegramMarket(telegramMarketCoins(feed?.coins ?? [], network), query), network, sort, "24h"),
    [feed, network, query, sort],
  );

  function open(coin: MarketCoin) {
    const action = telegramMarketAction(coin);
    if (action === "ton-home") setTabNav("home");
    else if (action === "read-only") setReadOnly(coin);
    else if (action === "solana-swap" && coin.address) {
      writePreference("mainnet");
      openSwap({
        input: "SOL",
        output: coin.symbol,
        token: { symbol: coin.symbol, name: coin.name, mint: coin.address, decimals: coin.decimals ?? 6, priceUsd: coin.priceUsd, image: coin.image },
      });
    }
  }

  return (
    <div className="pb-10" data-testid={`telegram-market-${network}`}>
      {!embedded ? (
        <div className="flex items-center gap-3 px-5 pt-5">
          <IconTile art="activity" icon={BarChart3} tone="gold" size="lg" />
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Market</h1>
            <p className="text-sm text-muted">GRAM plus every coin SolPortal trades. Tap a token for its chart and Buy/Sell.</p>
          </div>
        </div>
      ) : null}

      {network === "sol" ? (
        <>
      <div role="tablist" aria-label="Market list" className="mt-4 grid grid-cols-3 gap-2 px-5">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => {
              setTab(item.id);
              setSort(defaultSort(item.id));
            }}
            className={`h-11 rounded-full text-sm font-semibold ${tab === item.id ? "bg-accent text-on-accent" : "bg-surface text-fg"}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="mt-3 flex gap-2 px-5">
        {SORTS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={sort === item.id}
            onClick={() => setSort(item.id)}
            className={`h-9 rounded-full border px-3 text-xs font-medium ${sort === item.id ? "border-accent text-accent" : "border-line text-muted"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
        </>
      ) : null}

      <label className="mx-5 mt-3 flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-3 focus-within:border-accent">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={network === "ton" ? "Search coins, or paste a contract" : "Search Solana tokens"}
          aria-label="Search tokens"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <button type="button" aria-label="Clear search" className="-mr-1 grid size-8 place-items-center text-muted" onClick={() => setQuery("")}>
            <X className="size-4" />
          </button>
        ) : null}
      </label>

      {loading && !feed?.coins.length ? (
        <ul className="mt-3 px-5" aria-label="Loading markets">
          {[0, 1, 2, 3].map((key) => (
            <li key={key} className="mt-2 h-14 animate-pulse rounded-2xl bg-surface" />
          ))}
        </ul>
      ) : !rows.length ? (
        <div className="mx-5 mt-3 rounded-card border border-line bg-surface px-4 py-6 text-center">
          <p className="text-sm text-muted">{query ? (network === "ton" && unpinnedJettonCheckAddress(query) ? "That contract isn't in SolPortal's tradable list." : `No tokens match "${query.trim()}".`) : telegramMarketStatus(feed)}</p>
          {network === "ton" ? <CheckContractButton query={query} /> : null}
          {!query ? (
            <button type="button" className="mt-3 h-10 rounded-control bg-accent px-4 text-sm font-semibold text-on-accent" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="mx-5 mt-3 divide-y divide-line rounded-card border border-line bg-surface" aria-label={network === "ton" ? "TON tokens" : "Solana tokens"}>
          {rows.map((coin) => (
            <li key={coin.id}>
              <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => open(coin)}>
                <CoinMark symbol={coin.symbol} src={telegramCoinLogo(coin)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {coin.symbol}
                    {coin.native ? <span className="ml-2 text-[11px] font-semibold text-accent uppercase">Native</span> : null}
                  </span>
                  <span className="block truncate text-xs text-muted">{coin.name}</span>
                </span>
                {network === "ton" ? <TonSparkline pool={coin.poolAddress} change24hPct={coin.change24hPct} /> : null}
                <span className="shrink-0 text-right">
                  <span className="block text-sm tabular-nums">{telegramPriceText(coin.priceUsd)}</span>
                  <span className={`block text-xs tabular-nums ${(coin.change24hPct ?? 0) < 0 ? "text-danger" : "text-muted"}`}>
                    {coin.change24hPct === null ? "—" : `${coin.change24hPct >= 0 ? "+" : ""}${coin.change24hPct.toFixed(1)}% 24h`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="px-5 pt-3 text-xs text-muted">{telegramMarketStatus(feed)} Not financial advice.</p>
      {feed?.unavailable && rows.length ? (
        <button type="button" className="mx-5 mt-2 h-10 rounded-control bg-accent px-4 text-sm font-semibold text-on-accent" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      ) : null}

      {readOnly ? <JettonSheet coin={readOnly} onClose={() => setReadOnly(null)} /> : null}
    </div>
  );
}

/**
 * One coin, straight from its row (Joe, 2026-12-13: no wall of text, no
 * detour to another screen): icon, price, 24h and the big real chart, then —
 * for a pinned master only, by contract identity — Buy/Sell right
 * there, mounting the existing trade panel with ONLY the local table id.
 * Unpinned coins no longer list at all; defensively, one handed here
 * still gets no Buy/Sell, only the line and Jetton Check. Opening this sheet reads no Toncenter:
 * the chart is the row's cached feed series, balances are whatever Home
 * already proved, and a quote happens only on its explicit tap.
 */
function JettonSheet({ coin, onClose, holdings, onSendUsdt, gramBalance, onTradeDone }: {
  coin: MarketCoin;
  onClose: () => void;
  holdings?: PinnedMarketHoldings;
  onSendUsdt?: () => void;
  gramBalance?: string | null;
  onTradeDone?: () => void;
}) {
  const tradeId = tradableJettonIdForCoin(coin);
  // USDT sending lives on its Market row: only the pinned master, and only
  // when Home handed over the panel (a proven holder, or a balance read
  // that came back unknown — the panel re-reads the contract fresh).
  const sendUsdt = tradeId === "usdt" ? onSendUsdt : undefined;
  const change = coin.change24hPct;
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={coin.symbol} onClick={onClose}>
      <div
        className="max-h-[94dvh] w-full overflow-y-auto rounded-t-[24px] border-t border-[#e0b86a]/40 bg-bg px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
        data-testid="ton-coin-screen"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
        <div className="flex items-center gap-3">
          <CoinMark symbol={coin.symbol} src={telegramCoinLogo(coin)} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold">{coin.symbol} <span className="text-sm font-normal text-muted">{coin.name}</span></h2>
            <p className="truncate font-mono text-[10px] text-muted">{coin.address}</p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-lg font-semibold tabular-nums">{coin.priceUsd === null ? "Price unavailable" : telegramPriceText(coin.priceUsd)}</p>
            <p className={`text-xs tabular-nums ${change === null ? "text-muted" : change < 0 ? "text-danger" : "text-[#5fd4c4]"}`}>
              {change === null ? "— 24h" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}% 24h`}
            </p>
          </div>
        </div>
        <div className="mt-3">
          <TonPoolChart pool={coin.poolAddress} change24hPct={change} />
        </div>
        {tradeId ? (
          <Suspense fallback={<p className="mt-4 text-sm text-muted">Loading your wallet…</p>}>
            <PinnedCoinTrade tradeId={tradeId} gramBalance={gramBalance} holdingUnits={holdings?.[tradeId]} onDone={onTradeDone} onClose={onClose} />
          </Suspense>
        ) : (
          <p className="mt-3 text-sm text-muted" data-testid="ton-coin-prices-only">{jettonSheetCopy(coin)}</p>
        )}
        {sendUsdt ? (
          <button type="button" data-testid="ton-usdt-send-entry" onClick={() => { onClose(); sendUsdt(); }} className="mt-2 h-12 w-full rounded-xl border-2 border-[#e0b86a] font-black text-[#e0b86a]">
            Send USDT
          </button>
        ) : null}
        {coin.address?.length === 48 ? (
          <button type="button" onClick={() => window.location.assign(`/jetton-check?address=${encodeURIComponent(coin.address!)}`)} className={`mt-2 h-12 w-full rounded-xl border-2 border-[#e0b86a] font-black ${tradeId ? "text-[#e0b86a]" : "bg-[#e0b86a] text-black"}`}>
            Jetton Check
          </button>
        ) : null}
        <button type="button" onClick={onClose} className="mt-2 h-11 w-full text-sm text-muted">Close</button>
      </div>
    </div>
  );
}

/**
 * Market under the TON Home banners, like the web Home: header, search, a few coin rows.
 * TON only, from the Market tab's own cached trending feed, fetched only once the section
 * is near the screen. Prices are public, so locked and private-key wallets read them too.
 * Below the TON rows, an unlocked wallet also gets one secondary "Your other assets" SOL
 * row (own balance, tap to Tools for Solana); locked, loading and search states never draw it.
 * Charts are the exact pool's real GeckoTerminal OHLCV, lazy per visible row;
 * no candles means no line. GRAM leads, then all eight tradable jettons
 * (a proven non-zero holding is one gold line on its row; zero or unknown
 * shows nothing) — nine rows, no prices-only dead ends. Native
 * TON taps to Receive on a ready wallet, otherwise back to the top of Home (unlock / note).
 */
export function TonHomeMarket({
  onNative,
  unlocked = false,
  solAddress = null,
  holdings,
  onSendUsdt,
  gramBalance,
  onTradeDone,
}: {
  onNative?: () => void;
  /** Only an unlocked wallet may show its own SOL row; locked/loading/no wallet pass false. */
  unlocked?: boolean;
  solAddress?: string | null;
  /** Proven non-zero pinned balances only; locked/no-phrase wallets pass none. */
  holdings?: PinnedMarketHoldings;
  /** Opens Home's USDT send panel; passed only for a holder or an unknown balance read. */
  onSendUsdt?: () => void;
  /** Home's already-proven GRAM balance, for the coin screen; never re-read here. */
  gramBalance?: string | null;
  /** Refresh Home after a settled coin-screen trade. */
  onTradeDone?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState<MarketCoin | null>(null);
  const [near, setNear] = useState(false);
  const section = useRef<HTMLElement>(null);
  const setTabNav = useVela((s) => s.setTab);
  const setMore = useVela((s) => s.setMore);
  const { feed, loading } = useTelegramMarketFeed("ton", "trending", attempt, near);
  const solVisible = showSolHomeRow({ query, unlocked, solAddress });
  const sol = useSolHomeRow(near && unlocked ? solAddress : null);
  const rows = useMemo(() => tonHomeMarketRows(feed?.coins ?? [], query), [feed, query]);

  useEffect(() => {
    const el = section.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      { rootMargin: "400px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function open(coin: MarketCoin) {
    const action = telegramMarketAction(coin);
    if (action === "read-only") setReadOnly(coin);
    else if (action === "ton-home")
      (onNative ?? (() => window.scrollTo({ top: 0, behavior: "smooth" })))();
  }

  return (
    <section ref={section} className="mt-6" data-testid="ton-home-market" aria-label="TON market">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>Market</SectionLabel>
        <button
          type="button"
          onClick={() => setTabNav("market")}
          className="min-h-9 px-1 text-sm font-medium text-accent"
        >
          See all
        </button>
      </div>

      <label className="mt-2 flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-3 focus-within:border-accent">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search coins, or paste a contract"
          aria-label="Search TON tokens"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            className="-mr-1 grid size-8 place-items-center text-muted"
            onClick={() => setQuery("")}
          >
            <X className="size-4" />
          </button>
        ) : null}
      </label>

      {loading && !feed?.coins.length ? (
        <ul className="mt-3" aria-label="Loading markets">
          {[0, 1, 2].map((key) => (
            <li key={key} className="mt-2 h-14 animate-pulse rounded-2xl bg-surface" />
          ))}
        </ul>
      ) : !rows.length ? (
        <div className="mt-3 rounded-card border border-line bg-surface px-4 py-6 text-center">
          <p className="text-sm text-muted">
            {query ? (unpinnedJettonCheckAddress(query) ? "That contract isn't in SolPortal's tradable list." : `No TON tokens match "${query.trim()}".`) : telegramMarketStatus(feed)}
          </p>
          <CheckContractButton query={query} />
          {!query ? (
            <button
              type="button"
              className="mt-3 h-10 rounded-control bg-accent px-4 text-sm font-semibold text-on-accent"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : (
        <ul
          className="mt-3 divide-y divide-line rounded-card border border-line bg-surface"
          aria-label="TON tokens"
        >
          {rows.map((coin) => (
            <li key={coin.id}>
              <button
                type="button"
                className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left active:bg-white/5"
                onClick={() => open(coin)}
              >
                <CoinMark symbol={coin.symbol} src={telegramCoinLogo(coin)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {coin.symbol}
                    {coin.native ? (
                      <span className="ml-2 text-[11px] font-semibold text-accent uppercase">
                        Native
                      </span>
                    ) : null}
                  </span>
                  {pinnedHoldingText(coin, holdings) ? (
                    <span className="block truncate text-xs font-semibold text-[#e0b86a]" data-testid={`ton-${tradableJettonIdForCoin(coin)}-holding`}>{pinnedHoldingText(coin, holdings)}</span>
                  ) : (
                    <span className="block truncate text-xs text-muted">{coin.name}</span>
                  )}
                </span>
                <TonSparkline pool={coin.poolAddress} change24hPct={coin.change24hPct} />
                <span className="shrink-0 text-right">
                  <span className="block text-sm tabular-nums">{telegramPriceText(coin.priceUsd)}</span>
                  <span
                    className={`block text-xs tabular-nums ${coin.change24hPct === null ? "text-muted" : coin.change24hPct < 0 ? "text-danger" : "text-[#5fd4c4]"}`}
                  >
                    {coin.change24hPct === null
                      ? "—"
                      : `${coin.change24hPct >= 0 ? "+" : ""}${coin.change24hPct.toFixed(2)}%`}
                  </span>
                </span>
              </button>
            </li>
          ))}
          {solVisible ? (
            <>
              <li className="px-4 pt-3 pb-1 text-[11px] font-semibold tracking-widest text-muted uppercase">
                Your other assets
              </li>
              <li>
                <button
                  type="button"
                  data-testid="ton-home-sol-row"
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left active:bg-white/5"
                  onClick={() => setMore("assets")}
                >
                  <CoinMark symbol="SOL" src={SOL_HOME_LOGO} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">SOL</span>
                    <span className="block truncate text-xs text-muted">Solana · {sol.balanceText}</span>
                  </span>
                  <Sparkline mint={SOL_HOME_MINT} width={64} change24hPct={sol.quote.change24hPct} />
                  <span className="shrink-0 text-right">
                    <span className="block text-sm tabular-nums">
                      {sol.quoteLoading ? "Loading price…" : sol.quote.priceUsd === null ? "Price unavailable" : telegramPriceText(sol.quote.priceUsd)}
                    </span>
                    <span
                      className={`block text-xs tabular-nums ${sol.quote.change24hPct === null ? "text-muted" : sol.quote.change24hPct < 0 ? "text-danger" : "text-[#5fd4c4]"}`}
                    >
                      {sol.quote.change24hPct === null
                        ? "—"
                        : `${sol.quote.change24hPct >= 0 ? "+" : ""}${sol.quote.change24hPct.toFixed(2)}%`}
                    </span>
                  </span>
                </button>
              </li>
            </>
          ) : null}
        </ul>
      )}

      <p className="pt-3 text-xs text-muted">{telegramMarketStatus(feed)} Not financial advice.</p>
      {feed?.unavailable && rows.length && !query ? (
        <button type="button" className="mt-2 h-10 rounded-control bg-accent px-4 text-sm font-semibold text-on-accent" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      ) : null}
      {readOnly ? <JettonSheet coin={readOnly} onClose={() => setReadOnly(null)} holdings={holdings} onSendUsdt={onSendUsdt} gramBalance={gramBalance} onTradeDone={onTradeDone} /> : null}
    </section>
  );
}

/**
 * The user's own SOL for the secondary Home row: one batched holdings read (the same
 * hook the Solana wallet uses) and one quote from the existing /api/prices cache, both
 * only once the section is near the screen and the wallet is unlocked. No polling.
 */
function useSolHomeRow(address: string | null): { balanceText: string; quote: SolHomeQuote; quoteLoading: boolean } {
  const holdings = useMainnetHoldings(address);
  const [quote, setQuote] = useState<SolHomeQuote>({ priceUsd: null, change24hPct: null });
  const [quoteLoading, setQuoteLoading] = useState(false);
  useEffect(() => {
    if (!address) return;
    let live = true;
    setQuoteLoading(true);
    void loadSolHomeQuote({
      get: (url) => fetch(url).then((res) => (res.ok ? res.json() : null)),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }).then((next) => {
      if (!live) return;
      setQuote(next);
      setQuoteLoading(false);
    });
    return () => { live = false; };
  }, [address]);
  const balanceText =
    holdings.solLamports !== null
      ? `${formatAmt(holdings.solLamports / 1e9, 6)} SOL`
      : holdings.loading
        ? "Loading balance…"
        : "Balance unavailable";
  return { balanceText, quote, quoteLoading };
}

/** Coin picture from the feed row itself, never a symbol lookup: symbols collide across chains. */
function CoinMark({ symbol, src }: { symbol: string; src: string | null }) {
  const image = useRetryingImage(privateImageSrc(src));
  return (
    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-2 text-xs font-semibold text-accent">
      {image.src && !image.failed ? (
        <img key={image.attempt} src={image.src} alt="" loading={src?.startsWith("/") ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" className="size-full object-cover" onError={image.onError} />
      ) : (
        symbol.slice(0, 2)
      )}
    </span>
  );
}
