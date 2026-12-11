// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useState } from "react";
import { BarChart3, Search, X } from "lucide-react";
import { formatUsd } from "@/lib/vela/format";
import { defaultSort, type MarketCoin, type MarketSortKey, type MarketTab } from "@/lib/vela/market-coins";
import { useVela } from "@/lib/vela/store";
import { writePreference } from "@/lib/vela/network";
import {
  JETTON_READ_ONLY_COPY,
  searchTelegramMarket,
  sortTelegramMarket,
  telegramMarketAction,
  telegramMarketCoins,
  telegramMarketStatus,
  telegramMarketUrl,
  type TelegramMarketNetwork,
} from "@/lib/telegram/market";
import { IconTile, PageBar } from "@/components/vela/more-ui";

/**
 * Telegram Market, separate from the web's multichain board (which is unchanged).
 * The Market tab is TON only; the Solana list is reached from Assets. Rules live in
 * lib/telegram/market.ts: one network, read-only TON tokens, no links out.
 * Prices are public, so locked and private-key wallets can read them; native TON
 * taps go to TON Home, which already shows unlock or the no-phrase note.
 */

type Feed = { coins: MarketCoin[]; stale?: boolean; unavailable?: boolean; sources?: string[]; updatedAt?: number };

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

function priceText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value >= 0.01) return formatUsd(value);
  if (value === 0) return "$0.00";
  const zeros = Math.max(0, Math.floor(-Math.log10(value)));
  return `$${value.toFixed(Math.min(8, zeros + 3))}`;
}

export function TelegramMarketView() {
  return <TelegramMarket network="ton" />;
}

/** Solana prices, secondary: only opened from Assets, never a tab or a Home banner. */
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
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [readOnly, setReadOnly] = useState<MarketCoin | null>(null);
  const setTabNav = useVela((s) => s.setTab);
  const openSwap = useVela((s) => s.openSwap);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetch(telegramMarketUrl(network, tab), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: Feed | null) => setFeed(body && Array.isArray(body.coins) ? body : { coins: [], unavailable: true }))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setFeed({ coins: [], unavailable: true });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [network, tab, attempt]);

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
            <p className="text-sm text-muted">TON first. Token prices are read-only for now.</p>
          </div>
        </div>
      ) : null}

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

      <label className="mx-5 mt-3 flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-3 focus-within:border-accent">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={network === "ton" ? "Search TON tokens" : "Search Solana tokens"}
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

      {loading && !rows.length ? (
        <ul className="mt-3 px-5" aria-label="Loading markets">
          {[0, 1, 2, 3].map((key) => (
            <li key={key} className="mt-2 h-14 animate-pulse rounded-2xl bg-surface" />
          ))}
        </ul>
      ) : !rows.length ? (
        <div className="mx-5 mt-3 rounded-card border border-line bg-surface px-4 py-6 text-center">
          <p className="text-sm text-muted">{query ? `No tokens match "${query.trim()}".` : telegramMarketStatus(feed)}</p>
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
                <CoinMark symbol={coin.symbol} src={coin.native && network === "ton" ? "/tokens/ton.svg" : coin.image} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {coin.symbol}
                    {coin.native ? <span className="ml-2 text-[11px] font-semibold text-accent uppercase">Native</span> : null}
                  </span>
                  <span className="block truncate text-xs text-muted">{coin.name}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-sm tabular-nums">{priceText(coin.priceUsd)}</span>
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

      {readOnly ? (
        <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={readOnly.symbol} onClick={() => setReadOnly(null)}>
          <div
            className="w-full rounded-t-[24px] border-t border-line bg-bg px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
            <h2 className="text-xl font-semibold">
              {readOnly.symbol} <span className="text-sm font-normal text-muted">{priceText(readOnly.priceUsd)}</span>
            </h2>
            <p className="mt-1 truncate text-xs text-muted">{readOnly.address}</p>
            <p className="mt-3 text-[15px] leading-relaxed text-muted">{JETTON_READ_ONLY_COPY}</p>
            <button type="button" onClick={() => setReadOnly(null)} className="mt-4 h-11 w-full text-sm text-muted">
              Close
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Coin picture from the feed row itself, never a symbol lookup: symbols collide across chains. */
function CoinMark({ symbol, src }: { symbol: string; src: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-2 text-xs font-semibold text-accent">
      {src && !failed ? <img src={src} alt="" loading="lazy" className="size-full object-cover" onError={() => setFailed(true)} /> : symbol.slice(0, 2)}
    </span>
  );
}
