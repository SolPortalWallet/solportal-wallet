// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { formatAmt, formatCompactUsd } from "@/lib/vela/format";
import { defaultSort, type MarketCoin, type MarketSortKey, type MarketTab } from "@/lib/vela/market-coins";
import { useVela } from "@/lib/vela/store";
import { useWalletNetwork, writePreference } from "@/lib/vela/network";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import {
  jettonSheetCopy,
  tonMarketBalanceText,
  solMarketBalanceText,
  marketJettonIdForCoin,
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
  telegramMarketStaleNotice,
  telegramMarketStatus,
  telegramMarketUrl,
  tonHomeMarketRows,
  tonMarketBannerCoin,
  tonMarketRetryDelayMs,
  tonMarketYourGramText,
  unpinnedJettonCheckAddress,
  rememberProvenTonBalances,
  type TelegramMarketNetwork,
} from "@/lib/telegram/market";
import { useMarketTonBalances } from "@/lib/telegram/use-market-ton-balances";
import { PageBar, useRetryingImage } from "@/components/vela/more-ui";
import { SectionLabel } from "@/components/vela/ui";
import { GramSparkline, TonSparkline, prewarmTonSparks, seedTonSparks, useGramMarketSpark } from "@/components/vela/ton-sparkline";
import { TonCoinChart } from "@/components/vela/ton-coin-chart";
import { marketJetton, tradableJetton, type DedustDirection, type TradableJettonId } from "@/lib/vela/mainnet-core";
import { coinDeepLink, coinLinkOpening } from "@/lib/telegram/coin-link";
import { copyTextNow } from "@/lib/vela/copy-text";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { formatPinnedUnits } from "@/lib/vela/ton-jetton-registry";
import type { SparkPoint } from "@/lib/vela/sparklines";
import { Sparkline } from "@/components/vela/sparkline";
import { CopyAddressButton, PasteAddressButton } from "@/components/vela/address-actions";
import { SOL_HOME_MINT } from "@/lib/telegram/market";
import { lazyWithReload } from "@/lib/vela/chunk-reload";
import { destinationForTarget } from "@/lib/vela/xchain-targets";

// Loaded on demand, like TON Home: Buy/Sell reads the wallet's phrase-derived
// TON address, which lives in the keystore chunk that must stay out of the
// startup graph (scripts/key-bundle.test.mjs). Prices and charts need no keys.
const PinnedCoinTrade = lazyWithReload(() => import("@/components/vela/ton-coin-trade"));
const TonGramActions = lazyWithReload(() => import("@/components/vela/ton-gram-actions"));

/**
 * Telegram Market, separate from the web's multichain board (which is unchanged).
 * The Market tab is TON only; the Solana list is reached from Tools for Solana. Rules live in
 * lib/telegram/market.ts: TON is GRAM plus the tradable pins only, no links out.
 * Prices are public, so locked and private-key wallets can read them; native
 * GRAM opens its own coin screen, where those wallets stay prices-only.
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
        seedTonSparks(feed.sparks); prewarmTonSparks(feed.coins.filter((c) => c.network !== "ton" || c.native || marketJettonIdForCoin(c)).map((c) => c.poolAddress));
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    // A blank TON answer shows its rows and Try again at once, then asks
    // again on the bounded schedule in lib/telegram/market.ts (twice at
    // most, each past the origin's failure cooldown plus jitter, so a
    // retry is a real upstream ask and never a storm). Leaving,
    // switching or a manual Try again cancels the pending one.
    const run = (retriesDone: number) => {
      void loadFeed(telegramMarketUrl(network, tab)).then((body) => {
        if (!live) return;
        setFeed(body);
        setLoading(false);
        const delay = tonMarketRetryDelayMs(network, body, retriesDone, Math.random());
        if (delay !== null) timer = setTimeout(() => run(retriesDone + 1), delay);
      });
    };
    run(0);
    return () => { live = false; if (timer) clearTimeout(timer); };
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

/**
 * The banner above the TON MARKET divider and search (Joe, 2026-12-13): the
 * existing engraved bull art, one data-driven Top gainer from the feed
 * already loaded (lib/telegram/market.ts picks it, gainers only, so a
 * red coin never headlines the bull; no sponsor, no new
 * read), its real icon, price and 24h in the rows' own formatting. A tap
 * is the row's own tap — the same coin screen, no automatic quote. If
 * the art cannot load, the dark card and words stay.
 */
function TonMarketBanner({ coin, onOpen, balance }: { coin: MarketCoin; onOpen: () => void; balance: string | null }) {
  const [artFailed, setArtFailed] = useState(false);
  const change = coin.change24hPct ?? 0;
  return (
    <button
      type="button"
      data-testid="ton-market-banner"
      onClick={onOpen}
      className="relative block h-[140px] w-full overflow-hidden rounded-card border-2 border-[#e0b86a]/60 bg-[#12100c] text-left shadow-[0_8px_28px_-12px_rgba(224,184,106,0.45)] active:brightness-95"
    >
      {!artFailed ? (
        <img
          src="/banners/market.webp"
          alt=""
          aria-hidden
          draggable={false}
          loading="eager"
          decoding="async"
          onError={() => setArtFailed(true)}
          ref={(node) => { if (node?.complete && node.currentSrc && node.naturalWidth === 0) setArtFailed(true); }}
          className="pointer-events-none absolute inset-0 size-full object-cover object-right"
        />
      ) : null}
      <span aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,4,2,0.94)_0%,rgba(5,4,2,0.76)_54%,rgba(5,4,2,0.05)_100%)]" />
      <span className="relative flex h-full max-w-[74%] flex-col justify-center px-4">
        <span className="text-[10px] font-black tracking-[0.24em] text-[#e0b86a]">TOP GAINER · 24H</span>
        <span className="mt-1.5 flex min-w-0 items-center gap-2.5">
          <CoinMark symbol={coin.symbol} src={telegramCoinLogo(coin)} />
          <span className="min-w-0">
            <span className="block truncate text-2xl leading-tight font-black text-white">{coin.symbol}</span>
            <span className="block truncate text-xs font-bold text-[#f3e3bd]">{coin.name}</span>
          </span>
        </span>
        <span className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5">
          <span className="text-xl font-black text-white tabular-nums">{telegramPriceText(coin.priceUsd)}</span>
          <span className={`text-base font-black tabular-nums ${change < 0 ? "text-danger" : "text-[#5fd4c4]"}`}>
            {`${change >= 0 ? "+" : ""}${change.toFixed(1)}% 24h`}
          </span>
        </span>
        {balance ? <span className="mt-1 text-xs font-bold text-[#e0b86a] tabular-nums" data-testid="ton-market-banner-balance">You: {balance}</span> : null}
      </span>
    </button>
  );
}

/**
 * One tool slide in the Market carousel (Joe, 2026-12-13: more scrollable
 * banners, wording that stands out): existing engraved in-repo art, a
 * dark gradient so thick bold words never wash out, and one real in-app
 * destination. Art failure keeps the dark card and words.
 */
function TonMarketToolSlide({ testid, art, kicker, title, body, onOpen }: {
  testid: string; art: string; kicker: string; title: string; body: string; onOpen: () => void;
}) {
  const [artFailed, setArtFailed] = useState(false);
  return (
    <button
      type="button"
      data-testid={testid}
      onClick={onOpen}
      className="relative block h-[140px] w-full overflow-hidden rounded-card border-2 border-[#e0b86a]/60 bg-[#12100c] text-left shadow-[0_8px_28px_-12px_rgba(224,184,106,0.45)] active:brightness-95"
    >
      {!artFailed ? (
        <img
          src={art}
          alt=""
          aria-hidden
          draggable={false}
          loading="lazy"
          decoding="async"
          onError={() => setArtFailed(true)}
          ref={(node) => { if (node?.complete && node.currentSrc && node.naturalWidth === 0) setArtFailed(true); }}
          className="pointer-events-none absolute inset-0 size-full object-cover object-right"
        />
      ) : null}
      <span aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(5,4,2,0.96)_0%,rgba(5,4,2,0.82)_58%,rgba(5,4,2,0.12)_100%)]" />
      <span className="relative flex h-full max-w-[78%] flex-col justify-center px-4">
        <span className="text-[10px] font-black tracking-[0.24em] text-[#e0b86a]">{kicker}</span>
        <span className="mt-1.5 text-2xl leading-tight font-black text-balance text-white">{title}</span>
        <span className="mt-1 text-sm font-bold text-[#f3e3bd]">{body}</span>
      </span>
    </button>
  );
}

/**
 * Swipeable Market banners above the TON MARKET divider and search:
 * Top gainer first when the fresh feed earns one (no gainer, Jetton Check leads), then Jetton Check,
 * TON X-ray and (unlocked only) SOL into GRAM. Manual swipe only —
 * nothing auto-advances, so touch is never fought and reduced motion
 * is respected by construction; dots
 * jump without animation under reduced motion. No storage, no tracking,
 * no read of its own: every slide is the loaded feed or a real tap.
 */
function TonMarketCarousel({ slides }: { slides: Array<{ id: string; node: ReactNode }> }) {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const active = Math.min(index, slides.length - 1);
  return (
    <div data-testid="ton-market-carousel" className="mt-3">
      <div
        ref={track}
        role="region"
        aria-label="Market highlights"
        onScroll={(event) => {
          const el = event.currentTarget;
          const step = (el.firstElementChild?.clientWidth ?? 0) + 12;
          if (step > 0) setIndex(Math.max(0, Math.min(slides.length - 1, Math.round(el.scrollLeft / step))));
        }}
        className="flex snap-x snap-mandatory [scrollbar-width:none] gap-3 overflow-x-auto px-5 [&::-webkit-scrollbar]:hidden"
      >
        {slides.map((slide) => (
          <div key={slide.id} className="w-full shrink-0 snap-center">{slide.node}</div>
        ))}
      </div>
      {slides.length > 1 ? (
        <div className="mt-2 flex justify-center gap-1.5">
          {slides.map((slide, i) => (
            <button
              key={slide.id}
              type="button"
              aria-label={`Banner ${i + 1} of ${slides.length}`}
              aria-current={i === active}
              onClick={() => {
                const el = track.current;
                if (!el) return;
                const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                el.scrollTo({ left: i * ((el.firstElementChild?.clientWidth ?? 0) + 12), behavior: reduced ? "auto" : "smooth" });
              }}
              className={`h-2 rounded-full transition-all ${i === active ? "w-6 bg-[#e0b86a]" : "w-2 bg-[#e0b86a]/35"}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Thin gold portal divider under the banner. No live claim: the status line says what the feed is. */
function TonMarketDivider() {
  return (
    <div aria-hidden data-testid="ton-market-divider" className="mx-5 mt-4 flex items-center gap-3">
      <span className="h-px flex-1 bg-[linear-gradient(90deg,transparent,rgba(224,184,106,0.65))]" />
      <span className="h-3 w-5 shrink-0 rounded-t-full border border-b-0 border-[#e0b86a]/70" />
      <span className="shrink-0 text-[10px] font-black tracking-[0.3em] text-[#e0b86a]">TON MARKET</span>
      <span className="h-3 w-5 shrink-0 rounded-t-full border border-b-0 border-[#e0b86a]/70" />
      <span className="h-px flex-1 bg-[linear-gradient(90deg,rgba(224,184,106,0.65),transparent)]" />
    </div>
  );
}

/**
 * One coin row under its symbol: name, then the same unlocked wallet's
 * proven balance in gold on its own line (Joe, 2026-12-14 — exact GRAM
 * digits beside the name truncated it to "G.."). The graph is 48px and
 * hides under 360px so the fixed right price column never crowds the balance out.
 * A copycat keeps the plain name, no balance.
 */
function TonRowSubline({ coin, balance }: { coin: MarketCoin; balance: string | null }) {
  if (balance === null) return <span className="block truncate text-xs text-muted">{coin.name}</span>;
  return (
    <>
      <span className="block truncate text-xs text-muted">{coin.name}</span>
      <span className="block truncate text-xs font-semibold text-[#e0b86a] tabular-nums" data-testid={`${coin.network}-${coin.native ? (coin.network === "ton" ? "gram" : "sol") : marketJettonIdForCoin(coin) ?? coin.address}-balance`}>{balance}</span>
    </>
  );
}

export function TelegramMarketView({ coinLinkId = null, onCoinLinkConsumed }: { coinLinkId?: TradableJettonId | null; onCoinLinkConsumed?: () => void } = {}) {
  return <TelegramMarket network="ton" coinLinkId={coinLinkId} onCoinLinkConsumed={onCoinLinkConsumed} />;
}

/** Solana prices, secondary: only opened from Tools for Solana, never a tab or a Home banner. */
export function TelegramSolanaMarketPage() {
  return (
    <div>
      <PageBar title="Solana Market" />
      <TelegramMarket network="sol" embedded />
    </div>
  );
}

function TelegramMarket({ network, embedded = false, coinLinkId = null, onCoinLinkConsumed }: { network: TelegramMarketNetwork; embedded?: boolean; coinLinkId?: TradableJettonId | null; onCoinLinkConsumed?: () => void }) {
  const [tab, setTab] = useState<MarketTab>("trending");
  const [sort, setSort] = useState<MarketSortKey>("popularity");
  const [query, setQuery] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState<MarketCoin | null>(null);
  const openSwap = useVela((s) => s.openSwap);
  const cancelToHome = useVela((s) => s.cancelToHome);
  const openXchain = useVela((s) => s.openXchain);
  const net = useWalletNetwork();
  // Proven balances for this same unlocked wallet: a complete snapshot
  // as-is, otherwise this mount's one shared read (Home's own three
  // reads, never one per coin; use-market-ton-balances.ts). Locked,
  // private-key and failed parts stay honestly unknown, and the quote
  // tap re-reads either way.
  const { proven, forget: forgetMarketBalances } = useMarketTonBalances({
    enabled: network === "ton" && net.ready,
    wallet: net.mainnetAddress,
    unlocked: net.unlocked,
  });
  // Secondary Solana list: the wallet's one batched holdings read, only
  // unlocked and only on that surface.
  const solHoldings = useMainnetHoldings(network === "sol" && net.unlocked ? net.mainnetAddress : null);
  const { feed, loading } = useTelegramMarketFeed(network, tab, attempt);
  // GRAM's own cached coin-screen candles: its row graph and 24h, and the
  // same 24h rides into the GRAM screen on tap. Dash when unavailable.
  const gramSpark = useGramMarketSpark(network === "ton");

  const rows = useMemo(
    () => sortTelegramMarket(searchTelegramMarket(telegramMarketCoins(feed?.coins ?? [], network), query), network, sort, "24h")
      .map((coin) => telegramMarketAction(coin) === "ton-gram" ? { ...coin, change24hPct: gramSpark.change24hPct } : coin),
    [feed, network, query, sort, gramSpark.change24hPct],
  );
  // TON tab only, from this same loaded feed; searching, stale and
  // unavailable states get no banner (lib/telegram/market.ts).
  const banner = network === "ton" ? tonMarketBannerCoin(feed?.coins ?? [], feed, query) : null;
  // Header chip: your actual GRAM, proven only — never the price (that is
  // on the GRAM row), never a fake zero. Unknown hides the chip.
  const yourGram = tonMarketYourGramText(proven?.gramBalance);
  // TON X-ray exactly as More opens it: dynamic on tap only, so key-handling
  // code stays out of the startup graph; locked wallets get the read-only page.
  const openTonXray = () => void (async () => {
    const m = await import("@/lib/vela/mainnet").then((x) => x.getMultichainAddresses()).catch(() => null);
    window.location.assign(m?.kind === "ok" ? `/ton-xray?address=${encodeURIComponent(m.addresses.ton)}` : "/ton-xray");
  })();

  // Partner coin link: once the feed settles, open the exact pinned row
  // (local id only, honest blanks on a miss) and consume the intent for
  // this page load. No quote happens until the user's own tap.
  useEffect(() => {
    if (network !== "ton" || !coinLinkId) return;
    const opening = coinLinkOpening(telegramMarketCoins(feed?.coins ?? [], "ton"), coinLinkId, loading, tradableJettonIdForCoin);
    if (opening.kind === "wait") return;
    if (opening.kind === "open") {
      setQuery("");
      setReadOnly(opening.row);
    }
    onCoinLinkConsumed?.();
  }, [network, coinLinkId, feed, loading, onCoinLinkConsumed]);

  function open(coin: MarketCoin) {
    const action = telegramMarketAction(coin);
    if (action === "ton-gram" || action === "read-only") setReadOnly(coin);
    else if (action === "solana-swap" && coin.address) {
      const decimals = validCoinDecimals(coin.decimals);
      if (!validSolanaMint(coin.address) || decimals === null) {
        useVela.getState().setToast("This coin's mint or decimals couldn't be proven, so Swap is blocked.");
        return;
      }
      writePreference("mainnet");
      openSwap({
        input: "SOL",
        output: coin.symbol,
        token: { symbol: coin.symbol, name: coin.name, mint: coin.address, decimals, priceUsd: coin.priceUsd, image: coin.image },
      });
    }
  }

  // One search pill, exact behavior both networks: Solana keeps it under
  // its tabs; TON puts it under the TON MARKET divider (Joe, 2026-12-13).
  const searchBar = (<>
    <label className={network === "ton" ? "mx-5 mt-3 flex h-12 items-center gap-2.5 rounded-full border-2 border-[#e0b86a]/60 bg-[#12100c] px-4 shadow-[0_6px_22px_-12px_rgba(224,184,106,0.55)] focus-within:border-[#e0b86a]" : "mx-5 mt-3 flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-3 focus-within:border-accent"}>
      <Search className={network === "ton" ? "size-5 shrink-0 text-[#e0b86a]" : "size-4 shrink-0 text-muted"} aria-hidden />
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={network === "ton" ? "Search coins, or paste a contract" : "Search Solana tokens"}
        aria-label="Search tokens"
        autoComplete="off"
        spellCheck={false}
        className={network === "ton" ? "min-w-0 flex-1 bg-transparent text-base font-bold text-white outline-none placeholder:font-bold placeholder:text-[#f3e3bd]/70 [&::-webkit-search-cancel-button]:hidden" : "min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"}
      />
      {network === "ton" ? <PasteAddressButton compact onPaste={(v) => { setPasteError(null); setQuery(v); }} onError={setPasteError} /> : null}
      {query ? (
        <button type="button" aria-label="Clear search" className="-mr-1 grid size-8 place-items-center text-muted" onClick={() => setQuery("")}>
          <X className="size-4" />
        </button>
      ) : null}
    </label>
    {pasteError ? <p className="mx-5 mt-2 text-sm font-bold text-danger" role="alert">{pasteError}</p> : null}
  </>);

  return (
    <div className="pb-10" data-testid={`telegram-market-${network}`}>
      {!embedded ? (
        <div data-testid="ton-market-header" className="relative mx-5 mt-4 overflow-hidden rounded-card border-2 border-[#e0b86a]/60 bg-[#12100c] px-4 py-3 shadow-[0_8px_28px_-14px_rgba(224,184,106,0.5)]">
          {/* Existing original engraved Market art, darkened hard on the
              wording side. If the art fails, the dark card and words remain. */}
          <img src="/banners/market.webp" alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-0 size-full object-cover object-[78%_50%] opacity-70" />
          <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.97)_0%,rgba(10,8,5,0.88)_48%,rgba(10,8,5,0.38)_100%)]" />
          <div className="relative flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-[28px] leading-none font-black tracking-[0.08em] text-white">MARKET</h1>
              <p className="mt-1 truncate text-[13px] font-black tracking-wide text-[#e0b86a]">TON COINS · CHARTS · BUY/SELL</p>
            </div>
            {yourGram !== null ? (
              <div data-testid="ton-market-gram-chip" className="min-w-0 max-w-[56%] shrink-0 rounded-2xl border border-[#e0b86a]/60 bg-black/50 px-3 py-1.5 text-right">
                <span className="block text-[10px] font-black tracking-[0.14em] text-[#e0b86a]">YOUR GRAM</span>
                <span className={`block leading-tight font-black whitespace-nowrap text-white tabular-nums ${yourGram.length <= 9 ? "text-lg" : yourGram.length <= 13 ? "text-base" : yourGram.length <= 17 ? "text-sm" : yourGram.length <= 21 ? "text-xs" : "text-[10px]"}`}>{yourGram}</span>
              </div>
            ) : null}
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

      {network === "sol" ? searchBar : null}

      {network === "ton" ? (
        <>
        {/* Joe phone proof 2026-12-27: Market was crowded — one header max (old MARKET header above), no duplicate twin banner. */}
        <TonMarketCarousel slides={[
          ...(banner ? [{ id: "top-gainer", node: <TonMarketBanner coin={banner} onOpen={() => open(banner)} balance={tonMarketBalanceText(banner, proven)} /> }] : []),
          { id: "jetton-check", node: <TonMarketToolSlide testid="ton-market-slide-jetton-check" art="/more-art/jetton-check-card.svg" kicker="JETTON CHECK" title="Check before you buy" body="Traps and copycats, in plain English" onOpen={() => window.location.assign("/jetton-check")} /> },
          { id: "ton-xray", node: <TonMarketToolSlide testid="ton-market-slide-ton-xray" art="/more-art/ton-xray-card.svg" kicker="TON X-RAY" title="X-ray any TON wallet" body="Coins, spam and activity, read-only" onOpen={openTonXray} /> },
          ...(net.unlocked ? [{ id: "sol-to-gram", node: <TonMarketToolSlide testid="ton-market-slide-sol-to-gram" art="/more-art/sol-to-ton.webp" kicker="SOL → GRAM" title="Bring SOL into GRAM" body="In the app. No bridge site." onOpen={() => openXchain(destinationForTarget("ton.ton"), "market")} /> }] : []),
        ]} />
        </>
      ) : null}
      {network === "ton" ? <TonMarketDivider /> : null}
      {/* Carousel and divider stay put while typing or loading (the Top
          gainer slide alone drops out, same height), so the pill below
          them never disappears or jumps under the keyboard. */}
      {network === "ton" ? searchBar : null}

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
                  <TonRowSubline coin={coin} balance={network === "ton" ? tonMarketBalanceText(coin, proven) : solMarketBalanceText(coin, net.unlocked ? solHoldings : null)} />
                </span>
                {network === "ton" ? <span className="max-[359px]:hidden">{telegramMarketAction(coin) === "ton-gram" ? <GramSparkline spark={gramSpark} width={48} /> : <TonSparkline pool={coin.poolAddress} change24hPct={coin.change24hPct} width={48} />}</span> : null}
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

      {readOnly ? (telegramMarketAction(readOnly) === "ton-gram"
        ? <GramSheet coin={readOnly} onClose={() => { setReadOnly(null); cancelToHome(); }} gramBalance={proven?.gramBalance ?? null} usdtUnits={proven?.holdings.usdt ?? null} returnTo="market" onTradeDone={forgetMarketBalances} />
        : <JettonSheet coin={readOnly} onClose={() => { setReadOnly(null); cancelToHome(); }} holdings={proven?.holdings} gramBalance={proven?.gramBalance ?? null} onTradeDone={forgetMarketBalances} staleNotice={telegramMarketStaleNotice(feed)} />) : null}
    </div>
  );
}

/**
 * One pinned coin, SolPortal's own buy screen (Joe, 2026-12-13): icon,
 * contract, big real pinned-pool price and 24h, real candles with a line
 * toggle, proven balance only, pinned-pool liquidity and 24h volume, the
 * thin-pool warning and Jetton Check — then sticky Sell / gold Buy opening
 * the EXISTING trade panel in that direction with ONLY the local table id.
 * No PnL, staking, star or share (none is real here), no automatic quote,
 * no Toncenter read to open: balances are whatever the surface already
 * proved, and a quote happens only on its explicit tap. Unpinned coins no longer list;
 * defensively, one handed here still gets no chart trade, only Jetton Check.
 */
function JettonSheet({ coin, staleNotice, onClose, holdings, onSendJetton, gramBalance, onTradeDone }: {
  coin: MarketCoin;
  /** The feed's stale warning with its age (lib/telegram/market.ts), or null when fresh. Display only; the trade panel never sees it. */
  staleNotice?: string | null;
  onClose: () => void;
  holdings?: PinnedMarketHoldings;
  onSendJetton?: (id: TradableJettonId) => void;
  gramBalance?: string | null;
  onTradeDone?: () => void;
}) {
  const tradeId = tradableJettonIdForCoin(coin);
  const marketId = marketJettonIdForCoin(coin);
  const entry = tradableJetton(tradeId);
  const marketEntry = marketJetton(marketId);
  const [direction, setDirection] = useState<DedustDirection | null>(null);
  /** Quoting/signing/submitting inside the trade panel: the sheet must not close. */
  const [tradeBusy, setTradeBusy] = useState(false);
  const close = () => { if (tradeBusy) return; onClose(); };
  const [linkCopied, setLinkCopied] = useState<"copied" | "failed" | null>(null);
  const sendJetton = tradeId && onSendJetton ? () => onSendJetton(tradeId) : undefined;
  const change = coin.change24hPct;
  const units = marketId ? holdings?.[marketId] : undefined;
  const held = marketEntry && typeof units === "string" && /^\d{1,40}$/.test(units)
    ? `${formatPinnedUnits(units, marketEntry.decimals)} ${marketEntry.symbol}` : null;
  const stat = (label: string, value: string, testid: string) => (
    <div className="min-w-0 rounded-card border border-[#e0b86a]/45 bg-[linear-gradient(165deg,#241c10,#14110b_60%)] px-3 py-3" data-testid={testid}>
      <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">{label}</p>
      <p className="mt-1 truncate text-base font-semibold tabular-nums">{value}</p>
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={coin.symbol} onClick={close}>
      <div
        className="max-h-[96dvh] w-full overflow-y-auto rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-3"
        onClick={(event) => event.stopPropagation()}
        data-testid="ton-coin-screen"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[#e0b86a]/50" aria-hidden />
        <div data-testid="telegram-twin-coin-arch" className="relative mb-3 h-[54px] overflow-hidden rounded-[18px] border border-[#e0b86a]/50 bg-black">
          <img src="/ecosystem-solomon.svg" alt="" aria-hidden draggable={false} className="pointer-events-none absolute top-0 right-0 h-full w-[110px] object-cover object-top opacity-90 [mask-image:linear-gradient(90deg,transparent,black_38%)] [-webkit-mask-image:linear-gradient(90deg,transparent,black_38%)]" />
          <p className="relative px-3 pt-2 text-[9px] font-black tracking-[0.3em] text-[#e0b86a]">‹ MARKET · TELEGRAM</p>
          <p className="relative px-3 text-[11px] font-bold text-[#f0d49a]">GRAM first · price and chart load live</p>
        </div>
        <div className="flex items-center gap-3">
          <button type="button" aria-label={direction ? "Back to coin" : "Close"} onClick={() => { if (tradeBusy) return; if (direction) setDirection(null); else onClose(); }} className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface text-muted">
            <X className="size-5" aria-hidden />
          </button>
          <CoinMark symbol={coin.symbol} src={telegramCoinLogo(coin)} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold">{coin.name} <span className="text-sm font-bold text-[#e0b86a]">{coin.symbol}</span></h2>
            {coin.address ? <div className="mt-1 flex items-center gap-2"><p className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted">{coin.address}</p><CopyAddressButton address={coin.address} label="coin contract" /></div> : null}
          </div>
        </div>
        {direction && tradeId ? (
          <div className="pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <Suspense fallback={<p className="mt-4 text-sm text-muted">Loading your wallet…</p>}>
              <PinnedCoinTrade tradeId={tradeId} direction={direction} gramBalance={gramBalance} holdingUnits={holdings?.[tradeId]} onDone={onTradeDone} onClose={close} onBusyChange={setTradeBusy} />
            </Suspense>
          </div>
        ) : (
          <>
            <p className="mt-4 text-[40px] leading-none font-semibold tabular-nums" data-testid="ton-coin-price">
              {coin.priceUsd === null ? "Price unavailable" : telegramPriceText(coin.priceUsd)}
            </p>
            <p className={`mt-2 text-base font-semibold tabular-nums ${change === null ? "text-muted" : change < 0 ? "text-danger" : "text-[#5fd4c4]"}`}>
              {change === null ? "— 24h" : `${change >= 0 ? "↗ +" : "↘ "}${change.toFixed(2)}% 24h`}
            </p>
            {staleNotice && coin.priceUsd !== null ? (
              <p className="mt-3 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2.5 text-xs text-pretty" data-testid="ton-coin-stale">
                {staleNotice}{tradeId ? " A quote re-reads the pinned pool before anything can sign." : ""}
              </p>
            ) : null}
            <div className="mt-3">
              {marketId ? <TonCoinChart coinId={marketId} /> : <p className="text-sm text-muted" data-testid="ton-coin-prices-only">{jettonSheetCopy(coin)}</p>}
            </div>
            {marketId ? (
              <>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {stat("Balance", held ?? (tradeId ? "Checked at quote" : "—"), "ton-coin-balance")}
                  {stat("GRAM", gramBalance ? `${gramBalance} GRAM` : tradeId ? "Checked at quote" : "—", "ton-coin-gram")}
                  {stat("Pool liquidity", coin.liquidityUsd != null ? formatCompactUsd(coin.liquidityUsd) : "—", "ton-coin-liquidity")}
                  {stat("Volume 24h", coin.volume24hUsd != null ? formatCompactUsd(coin.volume24hUsd) : "—", "ton-coin-volume")}
                </div>
                <p className="mt-2 text-[11px] text-muted">{tradeId ? `Price, chart, liquidity and volume are the pinned ${entry?.venue === "stonfi" ? "STON.fi" : "DeDust"} pool SolPortal trades. Balances already proved show here; anything else is checked at quote, never guessed.` : jettonSheetCopy(coin)}</p>
                {marketEntry?.thin ? (
                  <p className="mt-3 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2.5 text-xs text-pretty" data-testid="ton-coin-thin">
                    Thin pool — the price can move fast and {coin.symbol} can lose value. A pin is the contract, not a safe or audited token.{tradeId ? " Beta caps apply." : ""}{marketId === "volya" ? " Older STON.fi v2.1 pool, liquidity provision disabled, open beta, no SolPortal fill yet, 25 GRAM buys and sells up to 25 GRAM estimated receive plus a fixed cap." : ""}
                  </p>
                ) : null}
              </>
            ) : null}
            {sendJetton ? (
              <button type="button" data-testid="ton-jetton-send-entry" onClick={sendJetton} className="mt-3 h-12 w-full rounded-xl border-2 border-[#e0b86a] font-black text-[#e0b86a]">
                Send {coin.symbol}
              </button>
            ) : null}
            {coin.address?.length === 48 ? (
              <button type="button" onClick={() => window.location.assign(`/jetton-check?address=${encodeURIComponent(coin.address!)}`)} className="mt-2 min-h-12 w-full rounded-xl border-2 border-[#2f6b4f] bg-[#0d2018] px-4 py-2 text-left" data-testid="telegram-twin-coin-jetton-check">
                <span className="block text-[11px] font-black tracking-[0.2em] text-[#7be3b0] uppercase">Jetton Check</span>
                <span className="block text-[11px] text-muted">Signals only — not a safety verdict</span>
              </button>
            ) : null}
            {tradeId ? (
              <button
                type="button"
                data-testid="ton-coin-copy-link"
                onClick={() => void copyTextNow(coinDeepLink(tradeId)).then((ok) => setLinkCopied(ok ? "copied" : "failed"))}
                className="mt-2 h-12 w-full rounded-xl border-2 border-[#e0b86a]/70 font-black text-[#e0b86a]"
              >
                {linkCopied === "copied" ? "Link copied" : linkCopied === "failed" ? "Copy failed — try again" : "Copy coin link"}
              </button>
            ) : null}
            {tradeId ? (
              <div className="sticky bottom-0 -mx-4 mt-3 flex gap-2 border-t border-[#e0b86a]/25 bg-bg px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-[linear-gradient(to_top,var(--color-bg),transparent)] before:content-['']" data-testid="ton-coin-sticky-trade">
                <button type="button" data-testid="ton-coin-sell" onClick={() => setDirection("JETTON_TO_TON")} className="h-14 flex-1 rounded-full border border-line bg-surface text-base font-black">Sell</button>
                <button type="button" data-testid="ton-coin-buy" onClick={() => setDirection("TON_TO_JETTON")} className="h-14 flex-1 rounded-full bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-base font-black text-black shadow-[0_4px_24px_rgba(224,184,106,0.35)]">Buy</button>
              </div>
            ) : <div className="pb-[max(1.25rem,env(safe-area-inset-bottom))]" />}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Native GRAM, a coin screen like the jettons (Joe, 2026-12-13: it went
 * straight to a Receive QR from before trading existed). The headline
 * price is the feed's real native price or an honest unavailable; the
 * chart is GRAM itself in the pinned DeDust GRAM/USDT pool, decided by
 * the server from the local "gram" id only. Balance is proven-only,
 * unknown never 0, and opening the screen reads no Toncenter and quotes
 * nothing. Actions are lazy and gated in ton-gram-actions.tsx.
 */
function GramSheet({ coin, onClose, gramBalance, usdtUnits, returnTo, onTradeDone }: {
  coin: MarketCoin;
  onClose: () => void;
  gramBalance?: string | null;
  usdtUnits?: string | null;
  returnTo: "market" | "ton-home";
  onTradeDone?: () => void;
}) {
  const change = coin.change24hPct;
  /** Trading/staking inside the actions: the sheet must not close mid-trade. */
  const [tradeBusy, setTradeBusy] = useState(false);
  const close = () => { if (tradeBusy) return; onClose(); };
  const provenGram = typeof gramBalance === "string" && /^\d{1,12}(\.\d{1,9})?$/.test(gramBalance) ? gramBalance : null;
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label="GRAM" onClick={close}>
      <div
        className="max-h-[96dvh] w-full overflow-y-auto rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-3"
        onClick={(event) => event.stopPropagation()}
        data-testid="ton-gram-screen"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[#e0b86a]/50" aria-hidden />
        <div data-testid="telegram-twin-coin-arch" className="relative mb-3 h-[54px] overflow-hidden rounded-[18px] border border-[#e0b86a]/50 bg-black">
          <img src="/ecosystem-solomon.svg" alt="" aria-hidden draggable={false} className="pointer-events-none absolute top-0 right-0 h-full w-[110px] object-cover object-top opacity-90 [mask-image:linear-gradient(90deg,transparent,black_38%)] [-webkit-mask-image:linear-gradient(90deg,transparent,black_38%)]" />
          <p className="relative px-3 pt-2 text-[9px] font-black tracking-[0.3em] text-[#e0b86a]">‹ MARKET · TELEGRAM</p>
          <p className="relative px-3 text-[11px] font-bold text-[#f0d49a]">GRAM first · price and chart load live</p>
        </div>
        <div className="flex items-center gap-3">
          <button type="button" aria-label="Close" onClick={close} className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface text-muted">
            <X className="size-5" aria-hidden />
          </button>
          <CoinMark symbol="GRAM" src={telegramCoinLogo(coin)} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-xl font-semibold">Gram <span className="text-sm font-bold text-[#e0b86a]">GRAM</span></h2>
            <p className="truncate text-[11px] font-bold tracking-widest text-muted uppercase">Native coin · TON network</p>
          </div>
        </div>
        <p className="mt-4 text-[40px] leading-none font-semibold tabular-nums" data-testid="ton-gram-price">
          {coin.priceUsd === null ? "Price unavailable" : telegramPriceText(coin.priceUsd)}
        </p>
        <p className={`mt-2 text-base font-semibold tabular-nums ${change === null ? "text-muted" : change < 0 ? "text-danger" : "text-[#5fd4c4]"}`}>
          {change === null ? "— 24h" : `${change >= 0 ? "↗ +" : "↘ "}${change.toFixed(2)}% 24h`}
        </p>
        <div className="mt-3">
          <TonCoinChart coinId="gram" />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="min-w-0 rounded-card border border-[#e0b86a]/45 bg-[linear-gradient(165deg,#241c10,#14110b_60%)] px-3 py-3" data-testid="ton-gram-balance">
            <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">Balance</p>
            <p className="mt-1 truncate text-base font-semibold tabular-nums">{provenGram !== null ? `${provenGram} GRAM` : "Unknown here"}</p>
          </div>
          <div className="min-w-0 rounded-card border border-[#e0b86a]/45 bg-[linear-gradient(165deg,#241c10,#14110b_60%)] px-3 py-3" data-testid="ton-gram-network">
            <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">Network</p>
            <p className="mt-1 truncate text-base font-semibold">TON</p>
          </div>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          GRAM is Toncoin under its new name — same coin, same TON address. The price above is the market feed&apos;s native GRAM price; the chart and 24h are GRAM in the pinned DeDust GRAM/USDT pool SolPortal trades, so a quote can differ. A balance already proved shows here; anything else stays unknown, never guessed.
        </p>
        <Suspense fallback={<p className="mt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-sm text-muted">Checking your wallet…</p>}>
          <TonGramActions gramBalance={provenGram} usdtUnits={usdtUnits} returnTo={returnTo} onDone={onTradeDone} onClose={close} onBusyChange={setTradeBusy} />
        </Suspense>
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
 * (every row carries the same wallet's proven balance, true zero
 * included, unknown a dash) — no prices-only dead ends. Native GRAM opens the same
 * GRAM coin screen as the Market tab; locked and private-key wallets
 * read its price and chart only.
 */
export function TonHomeMarket({
  unlocked = false,
  solAddress = null,
  holdings,
  onSendJetton,
  gramBalance,
  usdtUnits,
  onTradeDone,
  balanceSeq,
}: {
  /** Only an unlocked wallet may show its own SOL row; locked/loading/no wallet pass false. */
  unlocked?: boolean;
  solAddress?: string | null;
  /** Proven pinned balances, true zero included; locked/no-phrase wallets pass none. */
  holdings?: PinnedMarketHoldings;
  /** Opens Home's full-screen Send on USDT above this coin sheet (closing it returns here); passed only for a holder or an unknown balance read. */
  onSendJetton?: (id: TradableJettonId) => void;
  /** Home's already-proven GRAM balance, for the coin screen; never re-read here. */
  gramBalance?: string | null;
  /** Home's proven USDT units, including a real zero; unknown stays null. */
  usdtUnits?: string | null;
  /** Refresh Home after a settled coin-screen trade. */
  onTradeDone?: () => void;
  /** Home's refresh count, so a stale snapshot never overwrites a newer one. */
  balanceSeq?: number;
}) {
  const [query, setQuery] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState<MarketCoin | null>(null);
  const [near, setNear] = useState(false);
  const section = useRef<HTMLElement>(null);
  const setTabNav = useVela((s) => s.setTab);
  const cancelToHome = useVela((s) => s.cancelToHome);
  const setMore = useVela((s) => s.setMore);
  const { feed, loading } = useTelegramMarketFeed("ton", "trending", attempt, near);
  const solVisible = showSolHomeRow({ query, unlocked, solAddress });
  const sol = useSolHomeRow(near && unlocked ? solAddress : null);
  const gramSpark = useGramMarketSpark(near);
  const rows = useMemo(
    () => tonHomeMarketRows(feed?.coins ?? [], query)
      .map((coin) => telegramMarketAction(coin) === "ton-gram" ? { ...coin, change24hPct: gramSpark.change24hPct } : coin),
    [feed, query, gramSpark.change24hPct],
  );
  useEffect(() => {
    rememberProvenTonBalances({ wallet: solAddress, unlocked, gramBalance, holdings, seq: balanceSeq });
  }, [solAddress, unlocked, gramBalance, holdings, balanceSeq]);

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
    if (action === "ton-gram" || action === "read-only") setReadOnly(coin);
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
        <PasteAddressButton compact onPaste={(v) => { setPasteError(null); setQuery(v); }} onError={setPasteError} />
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
      {pasteError ? <p className="mt-2 text-sm font-bold text-danger" role="alert">{pasteError}</p> : null}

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
                  <TonRowSubline coin={coin} balance={tonMarketBalanceText(coin, unlocked ? { gramBalance, holdings } : null)} />
                </span>
                <span className="max-[359px]:hidden">{telegramMarketAction(coin) === "ton-gram" ? <GramSparkline spark={gramSpark} width={48} /> : <TonSparkline pool={coin.poolAddress} change24hPct={coin.change24hPct} width={48} />}</span>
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
      {readOnly ? (telegramMarketAction(readOnly) === "ton-gram"
        ? <GramSheet coin={readOnly} onClose={() => { setReadOnly(null); cancelToHome(); }} gramBalance={gramBalance} usdtUnits={usdtUnits ?? holdings?.usdt ?? null} returnTo="ton-home" onTradeDone={onTradeDone} />
        : <JettonSheet coin={readOnly} onClose={() => { setReadOnly(null); cancelToHome(); }} holdings={holdings} onSendJetton={onSendJetton} gramBalance={gramBalance} onTradeDone={onTradeDone} staleNotice={telegramMarketStaleNotice(feed)} />) : null}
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
