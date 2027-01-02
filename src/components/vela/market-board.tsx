// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Search, ShieldCheck, X } from "lucide-react";
import { formatCompactUsd } from "@/lib/vela/format";
import { coinFromWatchItem, defaultSort, isBigWatchItem, sortMarketCoins, watchItemForCoin, xchainDestinationForCoin, type MarketCoin, type MarketSortKey, type MarketTab, type MarketWindow } from "@/lib/vela/market-coins";
import { ALL_NETWORK, PINNED_NETWORKS, marketFeedMatches, networkIcon, type MarketNetworkInfo } from "@/lib/vela/market-networks";
import { useVela } from "@/lib/vela/store";
import { useLivePrices } from "@/lib/vela/use-live";
import { TokenMark } from "@/components/vela/ui";
import { WatchStar } from "@/components/vela/watch-star";
import { filterMarketCoins, marketMintCheckHref } from "@/lib/vela/market-search";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";
import { marketBalanceTone, type MarketRowBalance } from "@/lib/vela/market-balance-status";
import { duplicateMintLabel, duplicateSolanaTickers, marketPercentText, marketPriceText } from "@/lib/vela/market-display";
import { marketStatsRetryDelayMs } from "@/lib/vela/market-stats-retry";

type BoardTab = MarketTab | "watchlist";

/**
 * Vault Ledger skin (web Market only): the coins sit in one engraved frame
 * like Assets, instead of floating on flat black. Local to this board on
 * purpose — Telegram's GRAM-first Market and every shared component keep
 * their own look. No tap, signer, cap or fee changes here; the one data
 * change is the board=top30 opt-in below (verified top-30 Solana rows).
 * The payload carries no validated price series, so there is no
 * sparkline column: never a per-row fetch, never a line drawn from a %.
 */
const LEDGER =
  "overflow-hidden rounded-[22px] border border-[#e0b86a]/30 bg-[linear-gradient(180deg,#1c1710_0%,#14110c_18%,#100e0a_100%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.16),inset_0_0_0_1px_rgba(0,0,0,0.55)]";
const HAIRLINE = "divide-y divide-[#e0b86a]/12";


const TABS: Array<{ id: BoardTab; label: string }> = [
  { id: "watchlist", label: "Watchlist" },
  { id: "trending", label: "Trending" },
  { id: "top", label: "Top" },
  { id: "surge", label: "Surge" },
];

const WINDOWS: Array<{ id: MarketWindow; label: string }> = [
  { id: "1h", label: "1h" },
  { id: "24h", label: "24h" },
];

const SORTS: Array<{ id: MarketSortKey; label: string }> = [
  { id: "popularity", label: "Popularity" },
  { id: "volume", label: "Volume" },
  { id: "change", label: "Change" },
];

const LOCAL_COIN: Partial<Record<string, string>> = {
  "eth.eth": "/tokens/eth.webp",
  "btc.btc": "/tokens/btc.webp",
  "bsc.bnb": "/tokens/bnb-v2.svg",
  "ton.ton": "/tokens/gram-v2.svg",
  "eth.usdt": "/tokens/usdt.webp",
  "bsc.usdt": "/tokens/usdt.webp",
  "bsc.usdc": "/tokens/usdc-bsc-v1.svg",
  "bsc.aster": "/tokens/aster-bsc-v1.svg",
  "bsc.cake": "/tokens/cake-bsc-v1.svg",
  "bsc.twt": "/tokens/twt-bsc-v1.svg",
  "ton.usdt": "/tokens/usdt.webp",
};

type Feed = {
  /** Exact network/tab this feed was fetched for; rows render only on a match. */
  network: string;
  tab: string;
  coins: MarketCoin[];
  networks: Array<Pick<MarketNetworkInfo, "id" | "name" | "icon">>;
  unavailable: boolean;
};

function money(value: number | null): string {
  // A cap or volume of 0 means the source has none (native ETH, bridged BTCB), not a worthless coin.
  return value !== null && Number.isFinite(value) && value > 0 ? formatCompactUsd(value) : "—";
}

export function MarketBoard({
  network,
  onNetwork,
  query,
  onQuery,
  balanceFor,
  balanceStatus,
  onRetryBalances,
  onOpenSolanaCoin,
  onOpenOtherCoin,
  practice = false,
}: {
  network: string;
  onNetwork: (id: string) => void;
  query: string;
  onQuery: (value: string) => void;
  /** Balance from the screen's one holdings read, or null for no line. */
  balanceFor?: (coin: MarketCoin) => MarketRowBalance | null;
  /** Why Solana balances dash (locked / error / incomplete), shown as a slim strip under the header. */
  balanceStatus?: { text: string; retry: boolean } | null;
  onRetryBalances?: () => void;
  /** Credited-sheet door (mainnet + Practice), called for any exact mint; decimals gate Swap inside. Absent keeps straight-to-Swap. */
  onOpenSolanaCoin?: (coin: MarketCoin) => void;
  /** Option 2 coin detail door for other-chain rows; absent keeps straight-to-Swap. */
  onOpenOtherCoin?: (coin: MarketCoin) => void;
  /** Practice (sandbox wallet, web, not watching): other-chain rows open the simulated panel, never mainnet. */
  practice?: boolean;
}) {
  const openSwap = useVela((state) => state.openSwap);
  const openXchain = useVela((state) => state.openXchain);
  const openPracticeXchain = useVela((state) => state.openPracticeXchain);
  const setToast = useVela((state) => state.setToast);
  const [tab, setTab] = useState<BoardTab>("trending");
  const watchlist = useVela((state) => state.watchlist);
  // The Watchlist tab lists starred coins on the chosen network (all of them on All networks).
  const feedTab: MarketTab = tab === "watchlist" ? "trending" : tab;
  const [range, setRange] = useState<MarketWindow>("24h");
  const [sort, setSort] = useState<MarketSortKey>("popularity");
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loading, setLoading] = useState(true);
  const [picker, setPicker] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // No remembered network: the parent opens Solana every mount and switching
  // here is session-only, so a stored All/other choice can never win.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    // board=top30: web ECOSYSTEM (live + Practice twins share this board)
    // asks for the Jupiter-verified top-30 Solana universe on every tab.
    // Search below only filters these loaded rows, so it cannot bring an
    // impostor back onto the board. Telegram never sends this opt-in.
    // Dashed enriched rows (transient stats-leg failure) refetch at most
    // twice, spaced past the server backoff — waiting on the BNB Chain
    // tab used to dash Vol forever (Joe, 2027-01-02).
    const load = (retries: number) => {
      void fetch(`/api/market-coins?network=${encodeURIComponent(network)}&tab=${feedTab}&board=top30`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: Feed | null) => {
          // A body for another network or tab is refused, never relabelled.
          if (!body || !Array.isArray(body.coins) || !marketFeedMatches(body, network, feedTab)) {
            // Keep only the picker list, so an extra network keeps its own name.
            setFeed((prev) => ({ network, tab: feedTab, coins: [], networks: prev?.networks ?? [], unavailable: true }));
            return;
          }
          setFeed((prev) => ({
            network,
            tab: feedTab,
            coins: body.coins,
            networks: Array.isArray(body.networks) && body.networks.some((item) => item.id === network) ? body.networks : prev?.networks?.length ? prev.networks : Array.isArray(body.networks) ? body.networks : [],
            unavailable: Boolean(body.unavailable),
          }));
          const delay = marketStatsRetryDelayMs(body.coins, retries);
          if (delay !== null && !controller.signal.aborted) {
            timer = setTimeout(() => load(retries + 1), delay);
          }
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setFeed((prev) => ({ network, tab: feedTab, coins: [], networks: prev?.networks ?? [], unavailable: true }));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    };
    load(0);
    return () => {
      if (timer) clearTimeout(timer);
      controller.abort();
    };
  }, [network, feedTab, attempt]);

  // Rows only from the feed fetched for this exact network and tab; the
  // picker list itself may carry over so extra networks stay reachable.
  const currentFeed = marketFeedMatches(feed, network, feedTab) ? feed : null;
  const networks = feed?.networks?.length ? feed.networks : PINNED_NETWORKS;
  const current = networks.find((item) => item.id === network) ?? PINNED_NETWORKS[0]!;
  const watched = useMemo(
    () => watchlist.filter((item) => isBigWatchItem(item) && (network === ALL_NETWORK || (item.network && item.network !== "sol" ? item.network : "sol") === network)),
    [watchlist, network],
  );
  const watchedSolMints = useMemo(() => watched.filter((item) => !item.network || item.network === "sol").map((item) => item.mint), [watched]);
  const live = useLivePrices(tab === "watchlist" ? watchedSolMints : [], 30_000);
  const watchRows = useMemo(() => watched.map((item) => coinFromWatchItem(item, live[item.mint] ?? null)), [watched, live]);
  const sorted = useMemo(
    () => (tab === "watchlist" ? (sort === "popularity" ? watchRows : sortMarketCoins(watchRows, sort, range)) : sortMarketCoins(currentFeed?.coins ?? [], sort, range)),
    [tab, watchRows, currentFeed, sort, range],
  );
  // Local filter over the loaded rows only; the pill itself never fetches.
  const rows = useMemo(() => filterMarketCoins(sorted, query, network), [sorted, query, network]);
  const duplicateTickers = useMemo(() => duplicateSolanaTickers(rows), [rows]);
  const searching = query.trim().length > 0;
  const mintCheck = marketMintCheckHref(query, network);

  // Moving on clears a stale toast (e.g. the blocked-swap card): it must
  // never overlay the next list. Re-tapping the blocked coin re-shows it.
  function chooseTab(next: BoardTab) {
    setToast(null);
    setTab(next);
    setSort(next === "watchlist" ? "popularity" : defaultSort(next));
  }

  function chooseNetwork(id: string) {
    setToast(null);
    // Session-only: the next Market open is Solana again.
    onNetwork(id);
    setPicker(false);
  }

  function chooseQuery(value: string) {
    setToast(null);
    onQuery(value);
  }

  function chooseRange(next: MarketWindow) {
    setToast(null);
    setRange(next);
  }

  function chooseSort(next: MarketSortKey) {
    setToast(null);
    setSort(next);
  }

  function open(coin: MarketCoin) {
    if (coin.network === "sol" && coin.address) {
      // Viewing is safe: an exact mint opens the coin sheet/chart even
      // when the feed carried no decimals (trending rows often don't).
      // Swap stays blocked inside the sheet until decimals are proven —
      // a tap must never dead-end in a toast, and never make an unproven
      // coin buyable either.
      if (!validSolanaMint(coin.address)) {
        setToast("This coin's mint couldn't be proven, so it can't open.");
        return;
      }
      if (onOpenSolanaCoin) {
        setToast(null);
        onOpenSolanaCoin(coin);
        return;
      }
      const decimals = validCoinDecimals(coin.decimals);
      if (decimals === null) {
        setToast("This coin's mint or decimals couldn't be proven, so Swap is blocked.");
        return;
      }
      setToast(null);
      openSwap({
        input: "SOL",
        output: coin.symbol,
        token: {
          symbol: coin.symbol,
          name: coin.name,
          mint: coin.address,
          decimals,
          priceUsd: coin.priceUsd,
          image: coin.image,
        },
      });
      return;
    }
    if (onOpenOtherCoin) {
      setToast(null);
      onOpenOtherCoin(coin);
      return;
    }
    const dest = xchainDestinationForCoin(coin);
    if (dest) {
      setToast(null);
      // Practice door: DEMO strip must never sit over a real-money panel.
      if (practice) openPracticeXchain(dest);
      else openXchain(dest);
      return;
    }
    setToast("Swap to other chains doesn't offer this coin yet.");
  }

  const watching = tab === "watchlist";
  // No current feed yet is loading, not empty — a switch must not flash
  // "no coins" (or the old rows) before the new fetch lands.
  const empty = watching ? rows.length === 0 : currentFeed !== null && !loading && rows.length === 0;

  return (
    <section aria-label="Ecosystem" className="px-3 sm:px-5">
      {/* ECOSYSTEM Solomon banner (Joe-approved Option 2, 2026-12-25):
          real SolPortal emblem in the left circle, real Solomon full-bleed
          right, network selector bottom-right. Practice twin adds the
          PRACTICE pill under the tagline and keeps the same selector.
          Search, tabs, filters, rows and every tap below are unchanged. */}
      <div className="relative h-[160px] overflow-hidden rounded-[24px] border border-[#e0b86a]/55 bg-[linear-gradient(180deg,#181209_0%,#100d08_58%,#0b0906_100%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.25),inset_0_-1px_0_rgba(0,0,0,0.7)]">
        <img
          src="/ecosystem-solomon.svg"
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute top-0 right-0 h-full w-[140px] object-cover object-top opacity-95 [mask-image:linear-gradient(90deg,transparent_0%,black_34%)] [-webkit-mask-image:linear-gradient(90deg,transparent_0%,black_34%)]"
        />
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.96)_0%,rgba(10,8,5,0.88)_52%,rgba(10,8,5,0.18)_78%,rgba(10,8,5,0.42)_100%)]" />
        <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-[linear-gradient(180deg,transparent,rgba(5,4,3,0.72))]" />
        <span aria-hidden className="absolute top-3.5 left-3 grid size-12 min-[360px]:left-3.5 min-[360px]:size-14 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-[#e0b86a] bg-black shadow-[0_0_0_1px_rgba(0,0,0,0.8),0_8px_22px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,248,220,0.45)]">
          <img src="/solportal-mark.jpg" alt="" draggable={false} className="absolute max-w-none object-cover" style={{ width: "190%", height: "190%", left: "-45%", top: "-34%" }} />
        </span>
        <div className="absolute top-[18px] left-[72px] min-w-0 min-[360px]:left-[82px]">
          <p className="text-[10px] leading-none font-bold tracking-[0.32em] text-[#e0b86a]">SOLPORTAL</p>
          <h1 className="mt-1.5 font-serif text-[23px] leading-none font-bold min-[360px]:text-[27px] tracking-[0.04em] whitespace-nowrap text-[#f7efdd] [text-shadow:0_2px_12px_rgba(0,0,0,0.85)]">ECOSYSTEM</h1>
          <p className="mt-2 text-xs leading-none whitespace-nowrap text-[#f0d49a]">Every coin. One portal.</p>
          {practice ? (
            <span className="mt-2.5 inline-flex h-6 items-center rounded-full border border-[#5a3f16] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_42%,#c99b45_100%)] px-3 text-[10px] font-extrabold tracking-[0.08em] text-black shadow-[inset_0_1px_0_rgba(255,248,220,0.9)]">PRACTICE</span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setPicker(true)}
          aria-haspopup="dialog"
          aria-expanded={picker}
          className="absolute right-3 bottom-3.5 flex h-11 max-w-[42%] min-w-[84px] min-[360px]:right-3.5 min-[360px]:min-w-[92px] items-center justify-center gap-1.5 rounded-full border border-[#e0b86a]/70 bg-black/72 px-3.5 text-sm font-semibold text-[#f7efdd] shadow-[inset_0_1px_0_rgba(240,205,132,0.18),0_8px_20px_rgba(0,0,0,0.45)] backdrop-blur-[2px] transition-colors duration-150 active:bg-black/85"
        >
          <span className="truncate">{current.name}</span>
          <ChevronDown className="size-4 shrink-0 text-[#e0b86a]" aria-hidden />
        </button>
      </div>
      {balanceStatus ? (
        <p className="mt-2 flex items-center gap-3 rounded-2xl border border-[#e0b86a]/18 bg-black/45 px-3 py-1 text-xs text-muted shadow-[inset_0_2px_8px_rgba(0,0,0,0.5)]" role="status">
          <span className="min-w-0 flex-1 py-1.5">{balanceStatus.text}</span>
          {balanceStatus.retry ? (
            <button type="button" className="min-h-11 shrink-0 px-1 font-semibold text-[#e0b86a]" onClick={onRetryBalances}>
              Retry
            </button>
          ) : null}
        </p>
      ) : null}

      <div className="mt-2.5">
        <label className="flex h-[50px] items-center gap-2.5 rounded-2xl border border-[#e0b86a]/30 bg-black/50 px-4 shadow-[inset_0_2px_10px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(240,205,132,0.08)] transition-colors duration-150 focus-within:border-[#e0b86a]/80">
          <Search className="size-4.5 shrink-0 text-[#e0b86a]" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => chooseQuery(event.target.value)}
            placeholder={network === ALL_NETWORK || network === "sol" ? "Search coins or paste mint" : "Search coins"}
            aria-label="Search coins"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button type="button" aria-label="Clear search" className="-mr-2 grid size-11 shrink-0 place-items-center text-muted" onClick={() => chooseQuery("")}>
              <X className="size-4" />
            </button>
          ) : null}
        </label>
        {mintCheck ? (
          /* Explicit plaque, tap-only: a pasted mint never gets an automatic verdict. */
          <a
            href={mintCheck}
            className="mt-2 flex min-h-12 items-center gap-3 rounded-2xl border border-[#8a6a33]/80 bg-[linear-gradient(180deg,#241b0f,#14100a)] px-4 py-2 shadow-[inset_0_1px_0_rgba(240,205,132,0.25)] transition-colors duration-150 active:bg-[#1c150c]"
          >
            <ShieldCheck className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[#f3e3bd]">Check this mint</span>
              <span className="block truncate text-xs text-muted">Exact mint · Token Check</span>
            </span>
          </a>
        ) : null}
      </div>

      {/* One segmented rail: only the selected tab is solid gold. */}
      <div role="tablist" aria-label="Market list" className="mt-2.5 grid grid-cols-4 gap-1 rounded-2xl border border-[#e0b86a]/22 bg-black/50 p-1 shadow-[inset_0_2px_10px_rgba(0,0,0,0.55)]">
        {TABS.map((item) => {
          const on = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => chooseTab(item.id)}
              className={`h-11 min-w-0 truncate rounded-xl px-0.5 text-[13px] font-semibold transition-colors duration-150 ${
                on
                  ? "border border-[#5a3f16] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_38%,#d9ae5c_62%,#b98736_100%)] text-black shadow-[inset_0_1px_0_rgba(255,248,220,0.9),inset_0_-2px_0_rgba(90,63,22,0.5)]"
                  : "border border-transparent text-muted active:text-fg"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex items-center gap-0.5 overflow-x-auto rounded-2xl border border-[#e0b86a]/18 bg-black/50 px-1 shadow-[inset_0_2px_10px_rgba(0,0,0,0.5)] sm:gap-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Market window and sort">
        {WINDOWS.map((item) => (
          <Chip key={item.id} on={range === item.id} label={item.label} onClick={() => chooseRange(item.id)} />
        ))}
        <span className="mx-0.5 h-6 w-px shrink-0 bg-[#e0b86a]/20" aria-hidden />
        {SORTS.map((item) => (
          <Chip key={item.id} on={sort === item.id} label={item.label} onClick={() => chooseSort(item.id)} />
        ))}
      </div>

      {!watching && (loading || currentFeed === null) && !currentFeed?.coins.length ? (
        <ul className={`mt-2 ${LEDGER} ${HAIRLINE}`} aria-label="Loading markets">
          {[0, 1, 2, 3].map((key) => (
            <li key={key} className="flex h-[78px] items-center gap-3 px-3">
              <span className="size-11 shrink-0 animate-pulse rounded-full border border-[#e0b86a]/15 bg-white/5" />
              <span className="min-w-0 flex-1">
                <span className="block h-3.5 w-20 animate-pulse rounded bg-white/8" />
                <span className="mt-2 block h-3 w-32 animate-pulse rounded bg-white/5" />
              </span>
              <span className="h-3.5 w-14 shrink-0 animate-pulse rounded bg-white/8" />
            </li>
          ))}
        </ul>
      ) : empty ? (
        <div className={`mt-2 ${LEDGER} px-5 py-7 text-center`}>
          <p className="text-sm text-pretty text-fg">
            {searching
              ? "No loaded coins match that search."
              : watching
              ? network === ALL_NETWORK
                ? "Tap the star on any coin to add it to your watchlist."
                : `No starred coins on ${current.name} yet. Tap the star on any coin to add it.`
              : currentFeed?.unavailable
              ? "Couldn't load this market. Try again in a moment."
              : network === "sol" || network === ALL_NETWORK
                ? "No coins to show right now."
                : `No coins Instaswap can swap to on ${current.name} yet.`}
          </p>
          {!searching && !watching && currentFeed?.unavailable ? (
            <button type="button" onClick={() => setAttempt((value) => value + 1)} className="mt-2 h-11 px-4 text-sm font-semibold text-[#e0b86a]">
              Try again
            </button>
          ) : null}
        </div>
      ) : (
        <ul className={`mt-2 ${LEDGER} ${HAIRLINE}`}>
          {rows.map((coin) => (
            <CoinRow
              key={coin.id}
              coin={coin}
              range={range}
              networks={networks}
              showChain={network === ALL_NETWORK}
              mintLabel={duplicateMintLabel(coin, duplicateTickers)}
              balance={balanceFor?.(coin) ?? null}
              onOpen={() => open(coin)}
            />
          ))}
        </ul>
      )}

      {picker ? (
        <NetworkSheet
          current={network}
          networks={networks}
          onClose={() => setPicker(false)}
          onChoose={chooseNetwork}
        />
      ) : null}
    </section>
  );
}

function Chip({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-11 shrink-0 rounded-xl border px-2 text-xs sm:px-3 sm:text-[13px] font-medium transition-colors duration-150 ${
        on ? "border-[#8a6a33]/80 bg-[#e0b86a]/12 text-[#f3e3bd] shadow-[inset_0_1px_0_rgba(240,205,132,0.18)]" : "border-transparent text-muted active:text-fg"
      }`}
    >
      {label}
    </button>
  );
}

function CoinRow({
  coin,
  range,
  networks,
  showChain,
  mintLabel,
  balance,
  onOpen,
}: {
  coin: MarketCoin;
  range: MarketWindow;
  networks: Array<Pick<MarketNetworkInfo, "id" | "name" | "icon">>;
  /** Chain badge only on All/mixed lists — on one network it just repeats. */
  showChain: boolean;
  /** Validated short mint only when this Solana ticker duplicates in the visible list. */
  mintLabel: string | null;
  balance: MarketRowBalance | null;
  onOpen: () => void;
}) {
  const change = range === "1h" ? coin.change1hPct : coin.change24hPct;
  const volume = range === "1h" ? coin.volume1hUsd : coin.volume24hUsd;
  const up = (change ?? 0) >= 0;
  const net = networks.find((item) => item.id === coin.network);
  const image = coin.image ?? (coin.xchainTarget ? LOCAL_COIN[coin.xchainTarget] ?? null : null);
  return (
    <li className="flex items-center">
      <button type="button" onClick={onOpen} className="flex min-h-[78px] min-w-0 flex-1 items-center gap-2 py-2 pr-0.5 pl-2.5 sm:gap-2.5 sm:pl-3 text-left transition-colors duration-150 active:bg-[#e0b86a]/6">
        <span className="relative shrink-0">
          {/* One bronze ring around every third-party icon, missing art included. */}
          <span className="grid size-11 place-items-center rounded-full border border-[#8a6a33]/75 bg-[radial-gradient(circle_at_35%_30%,#2c2112,#14100a_74%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.3)]">
            <TokenMark symbol={coin.symbol} src={image} />
          </span>
          {showChain ? (
            <NetIcon
              id={coin.network}
              icon={net?.icon ?? networkIcon(coin.network)}
              name={net?.name ?? coin.network}
              className="absolute -right-0.5 -bottom-0.5 size-[18px] rounded-full ring-2 ring-[#14110c]"
            />
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{coin.symbol}</span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-[10px] text-muted min-[360px]:text-[11px] tabular-nums sm:text-xs">
            <span className="min-w-0 truncate">
              MC {money(coin.marketCapUsd)} · Vol {money(volume)}
            </span>
            {mintLabel ? <span className="shrink-0 font-mono text-[10px] text-[#d8c49a]">{mintLabel}</span> : null}
          </span>
          {balance ? (
            <span className={`block text-xs tabular-nums [overflow-wrap:anywhere] ${marketBalanceTone(balance)}`}>
              {balance.amountText ?? "—"}
            </span>
          ) : null}
        </span>
        {/* Fixed price/change rail, so digits line up down the ledger. */}
        <span className="w-[78px] shrink-0 text-right sm:w-24">
          <span className="block truncate text-[13px] font-medium tabular-nums sm:text-sm">{marketPriceText(coin.priceUsd)}</span>
          {change === null || !Number.isFinite(change) ? (
            <span className="block text-xs text-muted">—</span>
          ) : (
            <span className={`block truncate text-xs font-medium tabular-nums ${up ? "text-[#82b99b]" : "text-[#e2947e]"}`}>{marketPercentText(change)}</span>
          )}
          {coin.priceDelayed ? <span className="block text-[10px] text-muted">delayed</span> : null}
        </span>
      </button>
      {/* Every coin gets a 44px star, on every network, so the rows line up and any coin can go on the watchlist. */}
      <WatchStar size="md" item={watchItemForCoin(coin, image)} />
    </li>
  );
}

function NetworkSheet({
  current,
  networks,
  onClose,
  onChoose,
}: {
  current: string;
  networks: Array<Pick<MarketNetworkInfo, "id" | "name" | "icon">>;
  onClose: () => void;
  onChoose: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = networks.filter((network) => !q || network.name.toLowerCase().includes(q) || network.id.includes(q));
  return (
    <div
      className="fixed inset-y-0 left-1/2 z-50 flex w-full max-w-lg -translate-x-1/2 flex-col justify-end bg-black/70 lg:left-0 lg:w-112 lg:translate-x-0"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose network"
        className="max-h-[85dvh] overflow-y-auto rounded-t-[24px] border border-white/10 bg-[#0E0E10] px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="w-14 shrink-0" />
          <div className="mx-auto h-1 w-10 rounded-full bg-white/25" />
          <button type="button" aria-label="Close" className="h-11 shrink-0 px-2 text-sm text-muted" onClick={onClose}>
            Close
          </button>
        </div>
        <h2 className="text-center text-lg font-semibold">Choose network</h2>
        <label className="mt-4 flex h-12 items-center gap-2 rounded-2xl bg-[#18181B] px-3">
          <Search className="size-4 shrink-0 text-muted" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
            aria-label="Search networks"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
            autoComplete="off"
          />
        </label>
        {rows.length ? (
          <ul className="mt-3" role="listbox" aria-label="Networks">
            {rows.map((network) => {
              const on = network.id === current;
              return (
                <li key={network.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => onChoose(network.id)}
                    className={`mt-2 flex h-12 w-full items-center gap-3 rounded-2xl px-3 text-left ${
                      on ? "border border-[#e0b86a] bg-[#e0b86a]/10" : "border border-transparent bg-[#18181B]"
                    }`}
                  >
                    <NetIcon id={network.id} icon={network.icon} name={network.name} className="size-7" />
                    <span className="truncate font-medium">{network.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-4 rounded-2xl bg-[#18181B] px-4 py-5 text-center text-sm text-fg">No network matches that.</p>
        )}
      </div>
    </div>
  );
}

function NetIcon({ id, icon, name, className }: { id: string; icon: string; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const box = className ?? "size-5";
  const src = privateImageSrc(icon);
  if (id === ALL_NETWORK && src && !failed) {
    return <img src={src} referrerPolicy="no-referrer" alt="" className={`${box} rounded-full object-cover`} onError={() => setFailed(true)} />;
  }
  if (failed || !src) {
    return (
      <span className={`grid ${box} place-items-center rounded-full bg-[#27272a] text-[10px] font-semibold text-fg`}>
        {name.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return <img src={src} referrerPolicy="no-referrer" alt="" className={`${box} rounded-full object-cover`} onError={() => setFailed(true)} />;
}
