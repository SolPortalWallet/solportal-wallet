// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useMemo, useState } from "react";
import { BadgeCheck, ChevronDown, Search, ShieldCheck, X } from "lucide-react";
import { formatCompactUsd, formatUsd } from "@/lib/vela/format";
import { coinFromWatchItem, defaultSort, sortMarketCoins, watchItemForCoin, xchainDestinationForCoin, type MarketCoin, type MarketSortKey, type MarketTab, type MarketWindow } from "@/lib/vela/market-coins";
import { ALL_NETWORK, PINNED_NETWORKS, marketFeedMatches, networkIcon, type MarketNetworkInfo } from "@/lib/vela/market-networks";
import { useVela } from "@/lib/vela/store";
import { useLivePrices } from "@/lib/vela/use-live";
import { TokenMark } from "@/components/vela/ui";
import { WatchStar } from "@/components/vela/watch-star";
import { filterMarketCoins, marketMintCheckHref } from "@/lib/vela/market-search";
import { validCoinDecimals, validSolanaMint } from "@/lib/vela/coin-data";

type BoardTab = MarketTab | "watchlist";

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
  "base.eth": "/tokens/eth.webp",
  "btc.btc": "/tokens/btc.webp",
  "bsc.bnb": "/tokens/bnb.svg",
  "ton.ton": "/tokens/ton.svg",
  "eth.usdt": "/tokens/usdt.webp",
  "bsc.usdt": "/tokens/usdt.webp",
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

function priceText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value >= 0.01) return formatUsd(value);
  if (value === 0) return "$0.00";
  const zeros = Math.max(0, Math.floor(-Math.log10(value)));
  return `$${value.toFixed(Math.min(8, zeros + 3))}`;
}

function money(value: number | null): string {
  // A cap or volume of 0 means the source has none (native ETH, bridged BTCB), not a worthless coin.
  return value !== null && Number.isFinite(value) && value > 0 ? formatCompactUsd(value) : "—";
}

export function MarketBoard({
  network,
  onNetwork,
  query,
  onQuery,
  balanceTextFor,
}: {
  network: string;
  onNetwork: (id: string) => void;
  query: string;
  onQuery: (value: string) => void;
  /** Gold balance line from the screen's one holdings read, or null for no line. */
  balanceTextFor?: (coin: MarketCoin) => string | null;
}) {
  const openSwap = useVela((state) => state.openSwap);
  const openXchain = useVela((state) => state.openXchain);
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
    setLoading(true);
    void fetch(`/api/market-coins?network=${encodeURIComponent(network)}&tab=${feedTab}`, { signal: controller.signal })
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
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setFeed((prev) => ({ network, tab: feedTab, coins: [], networks: prev?.networks ?? [], unavailable: true }));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [network, feedTab, attempt]);

  // Rows only from the feed fetched for this exact network and tab; the
  // picker list itself may carry over so extra networks stay reachable.
  const currentFeed = marketFeedMatches(feed, network, feedTab) ? feed : null;
  const networks = feed?.networks?.length ? feed.networks : PINNED_NETWORKS;
  const current = networks.find((item) => item.id === network) ?? PINNED_NETWORKS[0]!;
  const watched = useMemo(
    () => watchlist.filter((item) => network === ALL_NETWORK || (item.network && item.network !== "sol" ? item.network : "sol") === network),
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
  const searching = query.trim().length > 0;
  const mintCheck = marketMintCheckHref(query, network);

  function chooseTab(next: BoardTab) {
    setTab(next);
    setSort(next === "watchlist" ? "popularity" : defaultSort(next));
  }

  function chooseNetwork(id: string) {
    // Session-only: the next Market open is Solana again.
    onNetwork(id);
    setPicker(false);
  }

  function open(coin: MarketCoin) {
    if (coin.network === "sol" && coin.address) {
      const decimals = validCoinDecimals(coin.decimals);
      if (!validSolanaMint(coin.address) || decimals === null) {
        setToast("This coin's mint or decimals couldn't be proven, so Swap is blocked.");
        return;
      }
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
    const dest = xchainDestinationForCoin(coin);
    if (dest) {
      openXchain(dest);
      return;
    }
    setToast("Swap to other chains doesn't offer this coin yet.");
  }

  const watching = tab === "watchlist";
  // No current feed yet is loading, not empty — a switch must not flash
  // "no coins" (or the old rows) before the new fetch lands.
  const empty = watching ? rows.length === 0 : currentFeed !== null && !loading && rows.length === 0;

  return (
    <section aria-label="Markets">
      <div className="flex items-center justify-between gap-3 px-5">
        <h1 className="text-3xl font-semibold tracking-tight">Market</h1>
        <button
          type="button"
          onClick={() => setPicker(true)}
          aria-haspopup="dialog"
          aria-expanded={picker}
          className="flex h-11 max-w-[60%] min-w-0 items-center gap-2 rounded-full bg-[#18181B] px-3 text-sm font-medium"
        >
          <NetIcon id={current.id} icon={current.icon} name={current.name} />
          <span className="truncate">{current.name}</span>
          <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
        </button>
      </div>

      <div className="mt-4 px-5">
        <label className="flex h-12 items-center gap-2.5 rounded-full border border-[#e0b86a]/45 bg-[#18181B] px-4 shadow-[inset_0_1px_0_rgba(224,184,106,0.18)] focus-within:border-[#e0b86a]">
          <Search className="size-4.5 shrink-0 text-[#e0b86a]" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={network === ALL_NETWORK || network === "sol" ? "Search coins or paste mint" : "Search coins"}
            aria-label="Search coins"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button type="button" aria-label="Clear search" className="-mr-1.5 grid size-8 shrink-0 place-items-center text-muted" onClick={() => onQuery("")}>
              <X className="size-4" />
            </button>
          ) : null}
        </label>
        {mintCheck ? (
          <a href={mintCheck} className="mt-2 flex h-11 items-center justify-center gap-2 rounded-full border border-[#e0b86a]/60 bg-[#e0b86a]/10 text-sm font-semibold text-[#e0b86a]">
            <ShieldCheck className="size-4" aria-hidden /> Check this mint
          </a>
        ) : null}
      </div>

      <div role="tablist" aria-label="Market list" className="mt-4 grid grid-cols-4 gap-2 px-5">
        {TABS.map((item) => {
          const on = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => chooseTab(item.id)}
              className={`h-11 min-w-0 truncate rounded-full px-1 text-sm font-semibold ${on ? "bg-accent text-on-accent" : "bg-[#18181B] text-fg"}`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="[scrollbar-width:none] mt-3 flex gap-2 overflow-x-auto px-5 [&::-webkit-scrollbar]:hidden">
        {WINDOWS.map((item) => (
          <Chip key={item.id} on={range === item.id} label={item.label} onClick={() => setRange(item.id)} />
        ))}
        <span className="mx-1 w-px shrink-0 self-stretch bg-white/10" aria-hidden />
        {SORTS.map((item) => (
          <Chip key={item.id} on={sort === item.id} label={item.label} onClick={() => setSort(item.id)} />
        ))}
      </div>

      {!watching && (loading || currentFeed === null) && !currentFeed?.coins.length ? (
        <ul className="mt-3 px-5" aria-label="Loading markets">
          {[0, 1, 2, 3].map((key) => (
            <li key={key} className="mt-2 h-14 animate-pulse rounded-2xl bg-[#18181B]" />
          ))}
        </ul>
      ) : empty ? (
        <div className="mx-5 mt-3 rounded-2xl bg-[#18181B] px-4 py-6 text-center">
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
            <button type="button" onClick={() => setAttempt((value) => value + 1)} className="mt-3 h-11 px-4 text-sm font-semibold text-accent">
              Try again
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="mt-2">
          {rows.map((coin) => (
            <CoinRow key={coin.id} coin={coin} range={range} networks={networks} balance={balanceTextFor?.(coin) ?? null} onOpen={() => open(coin)} />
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
      className={`h-11 shrink-0 rounded-full px-3.5 text-sm font-medium ${on ? "bg-accent text-on-accent" : "bg-[#18181B] text-fg"}`}
    >
      {label}
    </button>
  );
}

function CoinRow({
  coin,
  range,
  networks,
  balance,
  onOpen,
}: {
  coin: MarketCoin;
  range: MarketWindow;
  networks: Array<Pick<MarketNetworkInfo, "id" | "name" | "icon">>;
  balance: string | null;
  onOpen: () => void;
}) {
  const change = range === "1h" ? coin.change1hPct : coin.change24hPct;
  const volume = range === "1h" ? coin.volume1hUsd : coin.volume24hUsd;
  const up = (change ?? 0) >= 0;
  const net = networks.find((item) => item.id === coin.network);
  const image = coin.image ?? (coin.xchainTarget ? LOCAL_COIN[coin.xchainTarget] ?? null : null);
  return (
    <li className="flex items-center pr-2">
      <button type="button" onClick={onOpen} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pr-1 pl-5 text-left">
        <span className="relative shrink-0">
          <TokenMark symbol={coin.symbol} src={image} />
          <NetIcon
            id={coin.network}
            icon={net?.icon ?? networkIcon(coin.network)}
            name={net?.name ?? coin.network}
            className="absolute -right-0.5 -bottom-0.5 size-[18px] rounded-full ring-2 ring-[#0E0E10]"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate font-semibold">{coin.symbol}</span>
            {coin.verified ? <BadgeCheck className="size-3.5 shrink-0 text-accent" aria-label="Verified" /> : null}
          </span>
          <span className="block truncate text-xs text-muted">
            MC {money(coin.marketCapUsd)} • Vol {money(volume)}
          </span>
          {balance ? <span className="block text-xs font-semibold text-[#e0b86a] tabular-nums [overflow-wrap:anywhere]">{balance}</span> : null}
        </span>
        <span className="shrink-0 text-right">
          <span className="block text-sm font-medium tabular-nums">{priceText(coin.priceUsd)}</span>
          {change === null || !Number.isFinite(change) ? (
            <span className="text-xs text-muted">—</span>
          ) : (
            <span className={`text-xs font-medium tabular-nums ${up ? "text-emerald-400" : "text-danger"}`}>
              {up ? "+" : ""}
              {change.toFixed(2)}%
            </span>
          )}
        </span>
      </button>
      {/* Every coin gets a star, on every network, so the rows line up and any coin can go on the watchlist. */}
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
