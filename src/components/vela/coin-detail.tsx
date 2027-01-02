// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Option 2 coin detail page (Joe-approved no-chips still, 2026-12-26):
 * each coin is its own separate page from Home and ECOSYSTEM, live and
 * Practice. No top selector chips — the middle Swap button is the door
 * between coins. Solomon arch header (real /ecosystem-solomon.svg art),
 * real price/chart/timeframes only (15m/1H/4H/1D credited-pool candles
 * for Solana mints; big-four BTC/ETH/BNB/GRAM real pinned-source
 * candles via /api/big-four-chart; never fabricated),
 * Balance, SOL-only Jito stake row, Stats/Transactions/Token Check/
 * About from real fields only (dash/unavailable otherwise, PnL always
 * unavailable — no cost basis is tracked), and the Vault Lever
 * (Joe Design 1, 2026-12-30) below the balance: MOVE doors
 * (Send/Receive/Send by link, exact-identity gated) flip against
 * TRADE doors (Sell/Swap/Buy), both sides naming their actions in
 * words, first visit MOVE, per-coin last side remembered locally.
 * No icon-only envelope.
 *
 * This page moves no money itself: every door routes to an existing
 * flow (claim links, Swap prefill, cross-chain Instaswap panel,
 * Coinbase buy page, staking) with its own caps/fees/signing checks.
 * Practice doors stay in Practice. Async answers are identity-bound:
 * a late price/chart/Token Check for a coin already left is dropped.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, ChevronRight, Info, Mail, Plus, X } from "lucide-react";
import type { CoinTimeframe } from "@/lib/telegram/coin-chart";
import {
  coinDetailAbout,
  coinDetailCapsLedger,
  coinDetailCapsRowDoor,
  coinDetailSafetyLine,
  coinDetailDoors,
  bnbMarketGatedTradeLabels,
  coinDetailKey,
  coinDetailLeverFooter,
  coinDetailLeverInitialSide,
  coinDetailLeverKey,
  ethMarketTradeLabels,
  coinDetailSmallPrint,
  coinDetailStatExplain,
  coinDetailStats,
  coinDetailTradeRoute,
  coinDetailTxns,
  isSolCoin,
  leverGripOffsetPx,
  leverSideAfterDrag,
  leverSideForTrackTap,
  txnBarSplit,
  type CoinDetailCoin,
  type CoinDetailLeverSide,
  type CoinDetailMoveAction,
  type CoinDetailMoveDoor,
  type CoinDetailStat,
} from "@/lib/vela/coin-detail";
import { BIG_FOUR_CHART_SOURCE, bigFourChartId, parseBigFourChart } from "@/lib/vela/big-four-chart";
import { formatAmt, formatCompactUsd, formatUsd, shortAddr } from "@/lib/vela/format";
import { MAINNET_BETA_CAP_SOL, MAINNET_SEND_CAP_SOL, MAINNET_SWAP_CAP_SOL, TON_SEND_CAP_TON } from "@/lib/vela/mainnet-core";
import { XCHAIN_MAX_SOL } from "@/lib/vela/xchain";
import { privateImageSrc } from "@/lib/vela/private-image";
import {
  coinSheetChangeText,
  coinSheetHeaderPrice,
  coinSheetPriceText,
  coinSheetUnverifiedNote,
  parseJupiterCoinPrice,
  parseSolanaCoinChart,
  solanaChartRetryDelay,
  type SolanaCoinChartAnswer,
} from "@/lib/vela/solana-coin-sheet";
import { NO_OTHER_COIN_STATS, otherCoinStatsNetwork, parseOtherCoinStats, type OtherCoinStats } from "@/lib/vela/other-coin-stats";
import { marketStatsRetryDelayMs } from "@/lib/vela/market-stats-retry";
import { NO_COIN_LEVEL_STATS, parseCoinLevelStatsBody, type CoinLevelStats } from "@/lib/vela/coin-level-stats";
import { CopyAddressButton } from "@/components/vela/address-actions";
import { SolanaCoinChartPanel, type SolanaCoinSheetChart, type SolanaCoinSheetPrice } from "@/components/vela/solana-coin-sheet";
import { TokenCheckSheet, useTokenCheck, type TokenCheckState } from "@/components/vela/token-check-ui";
import { TokenMark } from "@/components/vela/ui";

export type CoinDetailBalance = {
  /** Coin amount, null = unread (dash, never a fake 0). */
  amount: number | null;
  /** Exact proven digits when the caller read them. */
  amountText?: string | null;
  usd: number | null;
};

export type CoinDetailCallbacks = {
  onClose: () => void;
  /** MOVE door tap; action identity comes from lib gating, never symbol. */
  onMove: (action: CoinDetailMoveAction) => void;
  onSell: () => void;
  onSwap: () => void;
  onBuy: () => void;
  onStake: () => void;
};

export function CoinDetail({
  coin,
  practice = false,
  eyebrow,
  balance,
  unverified = false,
  ...cb
}: {
  coin: CoinDetailCoin;
  practice?: boolean;
  eyebrow: string;
  balance: CoinDetailBalance;
  unverified?: boolean;
} & CoinDetailCallbacks) {
  const mint = coin.kind === "solana" ? coin.mint : null;
  const bigFour = coin.kind === "other" ? bigFourChartId(coin.targetId) : null;
  const tokenCheck = useTokenCheck(mint);
  const [tf, setTf] = useState<CoinTimeframe>("15m");
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const [attempt, setAttempt] = useState(0);
  const [chart, setChart] = useState<SolanaCoinSheetChart & { key: string }>({ key: "", status: "loading", answer: null });
  const [price, setPrice] = useState<SolanaCoinSheetPrice>({ priceUsd: null, change24hPct: null });
  const [otherStats, setOtherStats] = useState<{ target: string | null; stats: OtherCoinStats }>({
    target: null,
    stats: NO_OTHER_COIN_STATS,
  });
  const otherTarget = coin.kind === "other" ? coin.targetId : null;
  useEffect(() => {
    const network = otherCoinStatsNetwork(otherTarget);
    if (!network || !otherTarget) return;
    const ctrl = new AbortController();
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Dashed pool/volume/txns (transient stats-leg failure) refetch at
    // most twice, spaced past the server backoff — BNB detail dashes
    // used to stick for the whole visit (Joe, 2027-01-02).
    const load = (retries: number) => {
      void fetch(`/api/market-coins?network=${network}&tab=top&board=top30`, { signal: ctrl.signal })
        .then((r) => r.json().catch(() => null))
        .catch(() => null)
        .then((body: unknown) => {
          if (!live) return;
          const stats = parseOtherCoinStats(body, otherTarget);
          setOtherStats({ target: otherTarget, stats });
          const dashed = stats.volume24hUsd === null && stats.liquidityUsd === null && stats.txns24h === null;
          const delay = dashed ? marketStatsRetryDelayMs([{ network, xchainTarget: otherTarget, volume24hUsd: null }], retries) : null;
          if (delay !== null) timer = setTimeout(() => load(retries + 1), delay);
        });
    };
    load(0);
    return () => { live = false; if (timer) clearTimeout(timer); ctrl.abort(); };
  }, [otherTarget]);
  const proved = useRef(new Map<string, SolanaCoinChartAnswer>());
  const key = mint ? `${mint}:${tf}` : bigFour ? `big-four:${bigFour}:${tf}` : "";

  // One Jupiter price on open, exact mint only. No polling. Identity is
  // captured before the await; a late answer for a left coin is dropped.
  useEffect(() => {
    setPrice({ priceUsd: null, change24hPct: null });
    if (!mint) return;
    const ctrl = new AbortController();
    let live = true;
    void fetch(`/api/price?mint=${encodeURIComponent(mint)}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => r.json().catch(() => null))
      .catch(() => null)
      .then((body: unknown) => {
        if (live) setPrice(parseJupiterCoinPrice(body, mint));
      });
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [mint]);

  // Coin-level market cap / volume for this exact mint (Jupiter via
  // the budgeted token-search route). Held doors carry none; pool
  // numbers never substitute under coin-level labels. Identity is
  // captured before the await; a late answer is dropped.
  const [coinLevel, setCoinLevel] = useState<{ mint: string | null; stats: CoinLevelStats }>({
    mint: null,
    stats: NO_COIN_LEVEL_STATS,
  });
  useEffect(() => {
    if (!mint) return;
    const ctrl = new AbortController();
    let live = true;
    void fetch(`/api/token-search?mints=${encodeURIComponent(mint)}`, { signal: ctrl.signal })
      .then((r) => r.json().catch(() => null))
      .catch(() => null)
      .then((body: unknown) => {
        if (live) setCoinLevel({ mint, stats: parseCoinLevelStatsBody(body, mint) });
      });
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [mint]);

  useEffect(() => {
    if (!mint && !bigFour) return;
    const hit = proved.current.get(key);
    if (hit) {
      setChart({ key, status: "ready", answer: hit });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    let lastStale: SolanaCoinChartAnswer | null = null;
    const ctrl = new AbortController();
    setChart({ key, status: "loading", answer: null });
    const schedule = (delay: number, retries: number) => {
      const deadline = Date.now() + delay;
      const paint = () =>
        setChart((prev) => (prev.key === key ? { ...prev, retryInSec: Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) } : prev));
      paint();
      tick = setInterval(paint, 1_000);
      timer = setTimeout(() => {
        if (tick) clearInterval(tick);
        if (live) load(retries + 1);
      }, delay);
    };
    const load = (retries: number) => {
      void fetch(
        mint
          ? `/api/solana-coin-chart?mint=${encodeURIComponent(mint)}&tf=${tf}`
          : `/api/big-four-chart?coin=${bigFour}&tf=${tf}`,
        { signal: ctrl.signal },
      )
        .then((r) => r.json().catch(() => null))
        .catch(() => null)
        .then((body: unknown) => {
          if (!live) return;
          const big = !mint && bigFour ? parseBigFourChart(body, bigFour, tf) : null;
          const answer: SolanaCoinChartAnswer | null = mint
            ? parseSolanaCoinChart(body, mint, tf)
            : big
              ? {
                  mint: `big-four:${bigFour}`,
                  tf,
                  candles: big.candles,
                  pool: big.pool,
                  side: big.side,
                  liquidityUsd: null,
                  volume24hUsd: null,
                  generatedAt: null,
                  stale: big.stale,
                  asOf: big.asOf,
                  retryMs: big.retryMs,
                  unavailable: big.unavailable,
                }
              : null;
          if (answer?.candles.length) {
            if (!answer.stale) proved.current.set(key, answer);
            else lastStale = answer;
            setChart({ key, status: "ready", answer, retryInSec: null });
            const delay = answer.stale ? solanaChartRetryDelay(answer.retryMs, retries) : null;
            if (delay !== null) schedule(delay, retries);
            return;
          }
          const delay = solanaChartRetryDelay(answer ? answer.retryMs : 5_000, retries);
          if (delay === null) {
            lastStale = null;
            setChart({ key, status: "unavailable", answer, retryInSec: null });
            return;
          }
          if (lastStale?.asOf && Date.now() - lastStale.asOf > 6 * 60 * 60_000) lastStale = null;
          setChart(
            lastStale
              ? { key, status: "ready", answer: lastStale, retryInSec: Math.ceil(delay / 1000) }
              : { key, status: "busy", answer, retryInSec: Math.ceil(delay / 1000) },
          );
          schedule(delay, retries);
        });
    };
    load(0);
    return () => {
      live = false;
      ctrl.abort();
      if (timer) clearTimeout(timer);
      if (tick) clearInterval(tick);
    };
  }, [mint, bigFour, tf, key, attempt]);

  return (
    <CoinDetailView
      coin={coin}
      practice={practice}
      eyebrow={eyebrow}
      balance={balance}
      unverified={unverified}
      price={price}
      chart={chart.key === key ? chart : { status: "loading", answer: null }}
      tf={tf}
      mode={mode}
      onTf={setTf}
      onMode={setMode}
      onRetryChart={() => setAttempt((n) => n + 1)}
      otherStats={otherStats.target === otherTarget ? otherStats.stats : NO_OTHER_COIN_STATS}
      coinLevelStats={coinLevel.mint === mint ? coinLevel.stats : NO_COIN_LEVEL_STATS}
      tokenCheck={tokenCheck}
      onRetryCheck={tokenCheck.retry}
      {...cb}
    />
  );
}

/** The page itself, props in and pixels out, so 390px renders need no network. */
export function CoinDetailView({
  coin,
  practice = false,
  eyebrow,
  balance,
  unverified = false,
  price,
  chart,
  tf,
  mode,
  onTf,
  onMode,
  onRetryChart,
  tokenCheck,
  otherStats = NO_OTHER_COIN_STATS,
  coinLevelStats = NO_COIN_LEVEL_STATS,
  onRetryCheck,
  onClose,
  onMove,
  onSell,
  onSwap,
  onBuy,
  onStake,
}: {
  coin: CoinDetailCoin;
  practice?: boolean;
  eyebrow: string;
  balance: CoinDetailBalance;
  unverified?: boolean;
  price: SolanaCoinSheetPrice;
  chart: SolanaCoinSheetChart;
  tf: CoinTimeframe;
  mode: "candles" | "line";
  onTf: (tf: CoinTimeframe) => void;
  onMode: (mode: "candles" | "line") => void;
  onRetryChart: () => void;
  tokenCheck: TokenCheckState;
  otherStats?: OtherCoinStats;
  coinLevelStats?: CoinLevelStats;
  onRetryCheck: () => void;
} & CoinDetailCallbacks) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [explainStat, setExplainStat] = useState<CoinDetailStat | null>(null);
  const doors = coinDetailDoors(coin, practice);
  const sol = isSolCoin(coin);
  // Token Check only when it names this exact mint; another coin's
  // check is still loading here, never borrowed.
  const check: TokenCheckState =
    coin.kind === "solana" && tokenCheck.kind === "done" && tokenCheck.result.address !== coin.mint
      ? { kind: "loading" }
      : tokenCheck;
  const checkData = check.kind === "done" ? check.result.data : null;
  const bigFour = coin.kind === "other" ? bigFourChartId(coin.targetId) : null;
  const answer = coin.kind === "solana" || bigFour ? chart.answer : null;
  const header =
    coin.kind === "solana"
      ? coinSheetHeaderPrice(price, { priceUsd: coin.priceUsd, change24hPct: coin.change24hPct }, answer?.candles.at(-1)?.c)
      : coinSheetHeaderPrice(
          { priceUsd: null, change24hPct: null },
          // Door price first; the exact-target feed row fills price/
          // change the door could not carry (Home ETH/BNB Market 5 rows).
          { priceUsd: coin.priceUsd ?? otherStats.priceUsd, change24hPct: coin.change24hPct ?? otherStats.change24hPct },
          answer?.candles.at(-1)?.c,
        );
  const priceText = coinSheetPriceText(header.priceUsd);
  const change = header.change24hPct;
  const balanceUsd =
    balance.usd ?? (balance.amount !== null && header.priceUsd !== null ? balance.amount * header.priceUsd : null);
  // Solana market cap / volume are coin-level only: the fetched
  // Jupiter exact-mint row, else the door value (top-30/search doors
  // already carry coin-level numbers; held doors carry none). Token
  // Check's pool cap and the chart pool's volume never fill these
  // labels — that scope mix showed wSOL's cap as SOL's.
  const stats = coinDetailStats({
    kind: coin.kind,
    marketCapUsd:
      coin.kind === "solana"
        ? coinLevelStats.marketCapUsd ?? coin.marketCapUsd
        : coin.marketCapUsd ?? otherStats.marketCapUsd,
    poolLiquidityUsd: answer?.liquidityUsd ?? otherStats.liquidityUsd,
    volume24hUsd:
      coin.kind === "solana"
        ? coinLevelStats.volume24hUsd ?? coin.volume24hUsd
        : coin.volume24hUsd ?? otherStats.volume24hUsd,
    holderCount: checkData?.holderCount ?? otherStats.holderCount,
    txns24h: coin.txns24h ?? coinLevelStats.txns24h ?? otherStats.txns24h,
  });
  const creditedPool =
    coin.kind === "solana" && answer?.pool ? checkData?.pools.find((p) => p.address === answer.pool) : undefined;
  const explainPool =
    coin.kind === "other"
      ? { poolName: otherStats.poolName, poolAddress: otherStats.poolAddress }
      : { poolName: creditedPool?.name ?? null, poolAddress: answer?.pool ?? null };
  const txns = coinDetailTxns({
    sample:
      checkData?.trades?.source === "pool"
        ? { buys: checkData.trades.buys, sells: checkData.trades.sells, buyUsd: checkData.trades.buyUsd, sellUsd: checkData.trades.sellUsd }
        : null,
    poolBuys24h: creditedPool?.buys24h ?? null,
    poolSells24h: creditedPool?.sells24h ?? null,
    feedTxns24h: coin.txns24h ?? otherStats.txns24h,
  });
  const about = coinDetailAbout(coin);
  const note = coin.kind === "solana" ? coinSheetUnverifiedNote(unverified) : null;
  const gatedReasons = [...doors.move, doors.sell, doors.swap, doors.buy]
    .filter((d) => !d.enabled && d.reason)
    .map((d) => d.reason!);
  const smallPrint = coinDetailSmallPrint({
    coin,
    practice,
    swapCapSol: MAINNET_SWAP_CAP_SOL,
    xchainCapSol: XCHAIN_MAX_SOL,
    claimCapSol: MAINNET_BETA_CAP_SOL,
  });
  const safety = coinDetailSafetyLine(coin);
  const capsLedger = coinDetailCapsLedger({
    coin,
    practice,
    swapCapSol: MAINNET_SWAP_CAP_SOL,
    xchainCapSol: XCHAIN_MAX_SOL,
    claimCapSol: MAINNET_BETA_CAP_SOL,
    sendCapSol: MAINNET_SEND_CAP_SOL,
    gramSendCap: TON_SEND_CAP_TON,
  });
  const identityLine =
    coin.kind === "solana"
      ? `Network Solana · Ticker ${coin.symbol} · ${sol ? "Native coin" : "Token"}`
      : `Network ${coin.networkName} · Ticker ${coin.symbol} · ${safety?.kind === "native" ? "Native coin" : "Token"}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={`${coin.name} ${coin.symbol}`} onClick={onClose}>
      <div
        className="mx-auto h-[96dvh] w-full max-w-lg overflow-y-auto rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
        data-testid="coin-detail"
        data-coin={coinDetailKey(coin)}
      >
        {/* Solomon arch header: real art right, identity + real price left. No chips. */}
        <div className="relative overflow-hidden rounded-t-[72px] rounded-b-[24px] border border-[#e0b86a]/55 bg-[linear-gradient(180deg,#181209_0%,#100d08_58%,#0b0906_100%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.25)]">
          <img
            src="/ecosystem-solomon.svg"
            alt=""
            aria-hidden
            draggable={false}
            className="pointer-events-none absolute top-0 right-0 h-full w-[128px] object-cover object-top opacity-95 [mask-image:linear-gradient(90deg,transparent_0%,black_38%)] [-webkit-mask-image:linear-gradient(90deg,transparent_0%,black_38%)]"
          />
          <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.96)_0%,rgba(10,8,5,0.86)_54%,rgba(10,8,5,0.15)_80%,rgba(10,8,5,0.4)_100%)]" />
          <div className="relative px-4 pt-4 pb-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Close"
                onClick={onClose}
                className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-black/60 text-[#f3e3bd]"
              >
                <X className="size-5" aria-hidden />
              </button>
              <p className="min-w-0 truncate text-[10px] font-bold tracking-[0.32em] text-[#e0b86a]">{eyebrow}</p>
              {practice ? (
                <span data-testid="coin-detail-practice" className="inline-flex h-6 shrink-0 items-center rounded-full border border-[#5a3f16] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_42%,#c99b45_100%)] px-3 text-[10px] font-extrabold tracking-[0.08em] text-black">
                  PRACTICE
                </span>
              ) : null}
            </div>
            <h2 className="mt-3 flex min-w-0 items-baseline gap-2 pr-24">
              <CoinIcon symbol={coin.symbol} src={coin.icon} />
              <span className="min-w-0 truncate font-serif text-[28px] leading-none font-bold text-[#f7efdd]">{coin.name}</span>
              <span className="shrink-0 text-sm font-bold text-[#e0b86a]">{coin.symbol}</span>
            </h2>
            {coin.kind === "other" ? (
              <p className="mt-1 text-[11px] font-bold tracking-[0.18em] text-[#e0b86a]/80 uppercase" data-testid="coin-detail-network">{coin.networkName}</p>
            ) : null}
            <p className={`mt-2 leading-none font-semibold whitespace-nowrap tabular-nums text-[#f7efdd] ${priceText.length > 12 ? "text-3xl" : "text-[40px]"}`} data-testid="coin-detail-price">
              {priceText}
            </p>
            <p className={`mt-2 text-base font-semibold tabular-nums ${change === null ? "text-muted" : change < 0 ? "text-danger" : "text-[#82b99b]"}`} data-testid="coin-detail-change">
              {coinSheetChangeText(change)}
              {coin.kind === "other" && header.priceUsd !== null &&
              (coin.priceUsd !== null ? coin.priceDelayed : otherStats.priceDelayed) ? (
                <span className="text-sm font-medium text-muted"> · delayed price</span>
              ) : null}
            </p>
          </div>
        </div>

        {note ? (
          <p className="mt-3 rounded-control border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300" data-testid="coin-detail-unverified">
            {note}
          </p>
        ) : null}

        <div className="mt-3">
          {coin.kind === "solana" || bigFour ? (
            <SolanaCoinChartPanel
              mint={coin.kind === "solana" ? coin.mint : `big-four:${bigFour}`}
              chart={chart}
              tf={tf}
              mode={mode}
              onTf={onTf}
              onMode={onMode}
              onRetry={onRetryChart}
            />
          ) : (
            <div className="grid h-[180px] place-items-center rounded-card border border-[#e0b86a]/35 bg-[linear-gradient(180deg,rgba(224,184,106,0.08),transparent_45%)] px-4 text-center" data-testid="coin-detail-chart-unavailable">
              <p className="text-sm text-pretty text-muted">
                Chart unavailable for {coin.symbol} here — no candles are invented. The price above is real
                {coin.priceDelayed ? " (delayed)" : ""}.
              </p>
            </div>
          )}
        </div>
        {coin.kind === "solana" && answer?.pool ? (
          <p className="mt-2 text-[11px] text-pretty text-muted" data-testid="coin-detail-source">
            Chart: {answer.candleSource === "birdeye" ? "Birdeye candles for this exact mint (GeckoTerminal pool chart unavailable)" : "one credited GeckoTerminal pool for this exact mint"}. Liquidity is {answer.poolSource === "dexscreener" ? "DexScreener" : "CoinGecko"}-reported for that pool; market cap and volume are Jupiter coin-level for this exact mint. Jupiter may route
            elsewhere, so your quote can differ. A dash means unread, never 0.
          </p>
        ) : bigFour && answer?.candles.length ? (
          <p className="mt-2 text-[11px] text-pretty text-muted" data-testid="coin-detail-source">
            {BIG_FOUR_CHART_SOURCE[bigFour]}
            {answer.pool ? ` Pool ${shortAddr(answer.pool)}.` : ""} A dash means unread, never 0.
          </p>
        ) : null}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="min-w-0 rounded-card border border-line bg-surface px-3 py-3" data-testid="coin-detail-balance">
            <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">{practice ? "Practice balance" : "Balance"}</p>
            <p className="mt-1 truncate text-base font-semibold tabular-nums">{balanceUsd !== null ? formatUsd(balanceUsd) : "—"}</p>
            <p className="truncate text-xs text-muted tabular-nums">
              {balance.amountText ?? (balance.amount === null ? "—" : `${formatAmt(balance.amount, 6)} ${coin.symbol}`)}
            </p>
          </div>
          <div className="min-w-0 rounded-card border border-line bg-surface px-3 py-3" data-testid="coin-detail-pnl">
            <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">Unrealized PnL</p>
            <p className="mt-1 text-base font-semibold tabular-nums">—</p>
            <p className="text-xs text-muted">Not tracked yet</p>
          </div>
        </div>

        <VaultLever coin={coin} practice={practice} doors={doors} onMove={onMove} onSell={onSell} onSwap={onSwap} onBuy={onBuy} />

        {doors.stake ? (
          <div className="mt-4" data-testid="coin-detail-stake">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-serif text-lg font-bold">Stake</h3>
              <span className="text-[11px] font-semibold tracking-widest text-[#e0b86a] uppercase">SOL only</span>
            </div>
            <button
              type="button"
              onClick={onStake}
              className="mt-2 flex w-full items-center gap-3 rounded-card border border-[#e0b86a]/35 bg-surface px-3 py-3 text-left active:bg-[#e0b86a]/5"
            >
              <TokenMark symbol="JitoSOL" borderClassName="border-[#e0b86a]/50" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">Stake SOL with Jito</span>
                <span className="block truncate text-xs text-muted">
                  {practice ? "Practice · simulated JitoSOL" : "JitoSOL liquid staking"}
                </span>
              </span>
              <span className="shrink-0 rounded-full border border-[#e0b86a]/60 px-4 py-2 text-sm font-bold text-[#e0b86a]">Stake</span>
            </button>
          </div>
        ) : null}

        {/* Lower detail (Joe 2027-01-02): Designer 4 glass plates +
            Designer 5 stamps below the doors. The postmark circle
            sits in its own header band above the stats plate: the
            old overlap let the plate edge cut through its translucent
            fill, reading clipped/incomplete (Joe, 2027-01-02). */}
        <div className="relative mt-6">
          <div
            aria-hidden
            data-testid="coin-detail-postmark"
            className="pointer-events-none absolute top-0 right-1 z-10 grid size-[72px] rotate-[8deg] place-items-center rounded-full border border-dashed border-[#e0b86a]/70 bg-[#0d0a06] text-center shadow-[0_2px_10px_rgba(0,0,0,0.5)]"
          >
            <span className="px-1 leading-tight">
              <span className="block text-[7px] font-bold tracking-[0.22em] text-[#e0b86a]">SOLPORTAL</span>
              <span className="block truncate font-serif text-[13px] font-bold text-[#f6ecd4]">{coin.symbol}</span>
              <span className="block text-[7px] font-bold tracking-[0.3em] text-[#e0b86a]">DETAIL</span>
            </span>
          </div>

          <div className="flex min-h-[72px] items-center gap-2 pr-20">
            <StampLabel>STATS</StampLabel>
            <span className="flex items-center gap-1 text-[11px] text-muted">
              <Info className="size-3.5 shrink-0" aria-hidden /> Tap a stat — where it came from
            </span>
          </div>
          <div
            className="relative mt-2 overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.14),rgba(224,184,106,0.03)_45%,rgba(0,0,0,0.35))] shadow-[inset_0_1px_0_rgba(240,205,132,0.25)]"
            data-testid="coin-detail-stats"
          >
            <Rivets />
            <div className="grid grid-cols-2">
              {stats.map((stat, i) => (
                <button
                  key={stat.id}
                  type="button"
                  data-testid={`coin-detail-stat-${stat.id}`}
                  aria-haspopup="dialog"
                  aria-label={`Explain ${stat.label}${stat.value === null ? ", not read yet" : ""} — tap for source`}
                  onClick={() => setExplainStat(stat)}
                  className={`min-h-11 min-w-0 px-3.5 py-3 text-left active:bg-[#e0b86a]/10 ${i % 2 === 1 ? "border-l border-[#e0b86a]/25" : ""} ${i >= 2 ? "border-t border-[#e0b86a]/25" : ""}`}
                >
                  <p className="flex items-center gap-1 text-[10px] font-bold tracking-[0.16em] text-[#c9a45c] uppercase">
                    <span className="truncate">{stat.label}</span>
                    <ChevronRight className="ml-auto size-3.5 shrink-0 text-[#e0b86a]/80" aria-hidden />
                  </p>
                  <p className="mt-1 truncate font-serif text-[22px] leading-none font-bold tabular-nums text-[#f6ecd4]">
                    {stat.value === null ? "—" : stat.kind === "usd" ? formatCompactUsd(stat.value) : Math.round(stat.value).toLocaleString("en-US")}
                  </p>
                  {stat.id === "transactions-24h" && txns.buys === null && txns.sells === null ? (
                    <p className="mt-1 text-[10px] text-muted">Buy / sell split unavailable</p>
                  ) : null}
                </button>
              ))}
            </div>
            {txns.buys !== null || txns.sells !== null ? (
              <div className="border-t border-[#e0b86a]/25 px-3.5 py-3" data-testid="coin-detail-txns">
                <TxnBar
                  left={txns.buys}
                  right={txns.sells}
                  leftText={txns.buys === null ? "— buys" : `${Math.round(txns.buys).toLocaleString("en-US")} buys`}
                  rightText={txns.sells === null ? "— sells" : `${Math.round(txns.sells).toLocaleString("en-US")} sells`}
                />
                {txns.buyUsd !== null || txns.sellUsd !== null ? (
                  <TxnBar
                    left={txns.buyUsd}
                    right={txns.sellUsd}
                    leftText={txns.buyUsd === null ? "— buy vol" : `${formatCompactUsd(txns.buyUsd)} buy vol`}
                    rightText={txns.sellUsd === null ? "— sell vol" : `${formatCompactUsd(txns.sellUsd)} sell vol`}
                  />
                ) : null}
                <p className="mt-2 text-[11px] text-muted">
                  {txns.sample ? "Recent trade sample from one credited pool — not a census." : "Reported for one credited pool, past 24h."}
                </p>
              </div>
            ) : null}
          </div>
          <p className="mt-1.5 flex justify-between gap-2 text-[11px] text-muted">
            <span>Real fields only — a dash means unread, never 0.</span>
            <span className="shrink-0">Tap for source</span>
          </p>

          {coin.kind === "solana" ? (
            <div className="relative mt-4 overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.12),rgba(0,0,0,0.35)_60%)] px-3.5 py-3" data-testid="coin-detail-token-check">
              <Rivets />
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[11px] font-bold tracking-[0.18em] text-[#e0b86a] uppercase">Token Check</p>
                {check.kind === "done" ? (
                  <button type="button" onClick={() => setDetailsOpen(true)} className="shrink-0 text-xs font-semibold text-[#e0b86a]">
                    {check.result.verdict.label} · signals ›
                  </button>
                ) : check.kind === "error" ? (
                  <button type="button" onClick={onRetryCheck} className="shrink-0 text-xs font-semibold text-[#e0b86a]">
                    Unavailable · retry
                  </button>
                ) : (
                  <span className="shrink-0 text-xs text-muted">checking…</span>
                )}
              </div>
              <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                <Signal label="Mint" value={checkData ? (checkData.mintAuthority === "yes" ? "active" : checkData.mintAuthority === "no" ? "revoked" : "—") : "—"} />
                <Signal label="Freeze" value={checkData ? (checkData.freezeAuthority === "yes" ? "active" : checkData.freezeAuthority === "no" ? "none" : "—") : "—"} />
                <Signal label="Top 10" value={checkData?.top10Pct != null ? `${Math.round(checkData.top10Pct)}%` : "—"} />
                <Signal label="Liquidity" value={answer?.liquidityUsd != null ? formatCompactUsd(answer.liquidityUsd) : "—"} />
              </div>
              <p className="mt-2 text-[11px] text-muted">Signals only — not a safety verdict. A dash means unread, never safe.</p>
            </div>
          ) : null}

          {capsLedger.length > 0 ? (
          <>
          <div className="mt-5 flex items-center justify-between gap-2">
            <StampLabel>WHAT YOU CAN DO</StampLabel>
            <span className="shrink-0 rounded-full border border-[#e0b86a]/50 px-2.5 py-1 text-[10px] font-bold tracking-[0.18em] text-[#e0b86a]">
              {practice ? "PRACTICE" : "BETA CAPS"}
            </span>
          </div>
          <div
            className="relative mt-2 overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.12),rgba(0,0,0,0.35)_60%)]"
            data-testid="coin-detail-caps-ledger"
          >
            <Rivets />
            {capsLedger.map((row, i) => {
              // Row tap = same door the lever opens (lib gate); a row
              // with no enabled door stays display-only, no chevron.
              const door = coinDetailCapsRowDoor(row, coin, practice);
              const inner = (
                <>
                  <span aria-hidden className="size-1.5 shrink-0 rotate-45 bg-[#e0b86a]/80" />
                  <span className="w-[104px] shrink-0 min-w-0">
                    <span className="block truncate font-serif text-[17px] leading-tight font-bold text-[#f6ecd4]">{row.label}</span>
                    <span className="block text-xs leading-tight text-pretty text-muted">{row.sub}</span>
                  </span>
                  <span className="min-w-0 flex-1 text-right">
                    <span className="block text-[15px] leading-tight font-bold text-pretty tabular-nums text-[#f6ecd4]">{row.value}</span>
                    <span className="block text-xs leading-tight text-pretty text-muted">{row.subValue}</span>
                  </span>
                  <span aria-hidden className="h-12 shrink-0 border-l border-dashed border-[#e0b86a]/40" />
                  <EmblemSeal top={row.sealTop} bottom={row.sealBottom} />
                  {door ? <ChevronRight className="size-4 shrink-0 text-[#e0b86a]" aria-hidden /> : null}
                </>
              );
              const rowClass = `flex min-h-11 w-full items-center gap-2 px-3.5 py-3 text-left ${i > 0 ? "border-t border-[#e0b86a]/20" : ""}`;
              return door ? (
                <button
                  key={row.id}
                  type="button"
                  data-testid={`coin-detail-caps-row-${row.id}`}
                  aria-label={door.ariaLabel}
                  onClick={() => (door.kind === "move" ? onMove(door.action) : door.kind === "sell" ? onSell() : onSwap())}
                  className={`${rowClass} active:bg-[#e0b86a]/10`}
                >
                  {inner}
                </button>
              ) : (
                <div key={row.id} data-testid={`coin-detail-caps-row-${row.id}`} className={rowClass}>
                  {inner}
                </div>
              );
            })}
          </div>
          </>
          ) : null}

          <button
            type="button"
            data-testid="coin-detail-bronze"
            aria-label={practice ? "Solomon Pass Bronze — Practice doesn't earn it, mainnet only. Open Solomon Pass" : "Solomon Pass Bronze — open Solomon Pass"}
            onClick={() => window.location.assign("/solomon-pass")}
            className="relative mt-4 flex min-h-11 w-full items-center gap-3 overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.14),rgba(0,0,0,0.35)_60%)] px-3.5 py-3 text-left active:bg-[#e0b86a]/10"
          >
            <Rivets />
            <span aria-hidden className="relative grid size-[72px] shrink-0 place-items-center overflow-hidden rounded-full border-2 border-[#e0b86a]/85 bg-[radial-gradient(circle_at_38%_32%,#2a1f0e,#0d0a06_72%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.4),0_2px_10px_rgba(0,0,0,0.55)]">
              <span className="absolute inset-[3px] rounded-full border border-[#e0b86a]/45" />
              <img
                src="/solomon-pass-tier-earned.svg"
                alt=""
                draggable={false}
                className="relative w-[88%] object-contain"
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-serif text-[17px] font-bold text-[#f6ecd4]">Solomon Pass · Bronze</span>
                <span className="rounded-full border border-[#e0b86a]/50 px-2 py-0.5 text-[9px] font-bold tracking-[0.16em] text-[#e0b86a]">FREE · NO NFT</span>
              </span>
              <span className="mt-1 block text-[13px] leading-snug text-pretty text-muted">
                {practice ? "Practice doesn't earn it — mainnet only. " : ""}A fee-paying Solana mainnet swap or reclaim activates it: <strong className="text-[#f6ecd4]">1 free burn/reclaim a month</strong> (≤10 accounts, fee waived ≤0.0005 SOL). Earn and free-burn phone proof still being checked.
              </span>
            </span>
            <ChevronRight className="size-5 shrink-0 text-[#e0b86a]" aria-hidden />
          </button>

          {safety ? (

            <p
              className="mt-4 flex items-start gap-2.5 rounded-[14px] border border-[#e0b86a]/40 bg-[linear-gradient(160deg,rgba(224,184,106,0.12),rgba(0,0,0,0.3)_65%)] px-3.5 py-3 text-sm text-pretty text-[#f6ecd4]"
              data-testid="coin-detail-safety"
            >
              <span aria-hidden className="mt-0.5 grid size-6 shrink-0 rotate-45 place-items-center rounded-[5px] border border-[#e0b86a]/70">
                <span className="size-1.5 rounded-full bg-[#e0b86a]" />
              </span>
              <span>{safety.text}</span>
            </p>
          ) : null}

          <div className="relative mt-4 overflow-hidden rounded-[18px] border border-[#e0b86a]/45 bg-[linear-gradient(160deg,rgba(224,184,106,0.12),rgba(0,0,0,0.35)_60%)] px-3.5 py-3">
            <Rivets />
            <h3 className="font-serif text-lg font-bold text-[#f6ecd4]">About {coin.symbol}</h3>
            {about ? <p className="mt-1 text-sm text-pretty text-muted">{about}</p> : null}
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted" data-testid="coin-detail-identity">
              <span aria-hidden className="size-1.5 rotate-45 bg-[#e0b86a]/80" />
              <span>{identityLine}</span>
              {coin.kind === "solana" ? (
                <span className="flex items-center gap-1 font-mono text-xs break-all select-text" data-testid="coin-detail-mint">
                  <span className="min-w-0 truncate" title={coin.mint}>Mint {shortAddr(coin.mint)}</span>
                  <CopyAddressButton address={coin.mint} label="mint" />
                </span>
              ) : null}
            </p>
          </div>

          <p className="mt-3 text-center text-[11px] text-pretty text-muted" data-testid="coin-detail-small-print">{smallPrint}</p>
        </div>

        {gatedReasons.length ? (
          <ul className="mt-1 space-y-0.5 text-[11px] text-pretty text-muted" data-testid="coin-detail-gated">
            {[...new Set(gatedReasons)].map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        {sol && practice ? <p className="mt-1 text-[11px] text-muted">Practice Buy never reaches Coinbase.</p> : null}

        {detailsOpen && check.kind === "done" ? <TokenCheckSheet result={check.result} onClose={() => setDetailsOpen(false)} /> : null}
        {explainStat ? (
          <StatExplainSheet
            stat={explainStat}
            explain={coinDetailStatExplain(explainStat.id, {
              kind: coin.kind,
              symbol: coin.symbol,
              networkName: coin.kind === "solana" ? "Solana" : coin.networkName,
              targetId: coin.kind === "other" ? coin.targetId : null,
              ...explainPool,
            })}
            onClose={() => setExplainStat(null)}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Vault Lever (Joe Design 1): a brass bolt plate below the balance.
 * MOVE and TRADE chambers both name their doors in words, so the
 * unselected side never hides what it holds. First visit opens MOVE;
 * each coin remembers its last side by exact identity, local only.
 */
function VaultLever({
  coin,
  practice,
  doors,
  onMove,
  onSell,
  onSwap,
  onBuy,
}: {
  coin: CoinDetailCoin;
  practice: boolean;
  doors: ReturnType<typeof coinDetailDoors>;
  onMove: (action: CoinDetailMoveAction) => void;
  onSell: () => void;
  onSwap: () => void;
  onBuy: () => void;
}) {
  const leverKey = coinDetailLeverKey(coin);
  const [side, setSide] = useState<CoinDetailLeverSide>(() => {
    try {
      return coinDetailLeverInitialSide(coin, window.localStorage.getItem(leverKey));
    } catch {
      return "move";
    }
  });
  const flip = (next: CoinDetailLeverSide) => {
    setSide(next);
    try {
      window.localStorage.setItem(leverKey, next);
    } catch {
      // Private mode / storage full: the lever still flips this visit.
    }
  };
  // The grip really slides (Joe: "the lever doesn't move"): pointer
  // drag on the bolt track, snap past the threshold, spring back on
  // a short drag, tap either half to switch. Pointer capture keeps
  // the drag on the track, so doors below never see the gesture.
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startSide: CoinDetailLeverSide; moved: boolean } | null>(null);
  const [dragDx, setDragDx] = useState<number | null>(null);
  const gripOffset = dragDx === null ? 0 : leverGripOffsetPx(side, dragDx, trackRef.current?.clientWidth ?? 0);
  const endDrag = (clientX: number, cancelled: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragDx(null);
    if (!drag || cancelled) return;
    const dx = clientX - drag.startX;
    if (drag.moved) {
      flip(leverSideAfterDrag(drag.startSide, dx));
      return;
    }
    const rect = trackRef.current?.getBoundingClientRect();
    const tapped = rect ? leverSideForTrackTap(clientX - rect.left, rect.width) : null;
    if (tapped) flip(tapped);
  };
  // PR0 show-and-explain: a gated door stays tappable and opens its reason.
  const [explain, setExplain] = useState<{ title: string; reason: string } | null>(null);
  const moveNames = doors.move.map((door) => door.label).join(" · ");
  const route = coinDetailTradeRoute(coin);
  const externalSell = route?.sellDirection === "other_to_sol";
  const tradeLabels = ethMarketTradeLabels(coin, practice) ?? bnbMarketGatedTradeLabels(coin);
  const tradeDoors = [
    {
      id: "sell" as const,
      label: "Sell",
      sublabel: tradeLabels ? tradeLabels.sell.sublabel : route ? (practice ? "simulated" : externalSell ? "external deposit" : "for SOL") : coin.kind === "other" ? "for SOL · via Swap" : isSolCoin(coin) ? "for USDC" : "for SOL",
      ariaLabel: tradeLabels ? tradeLabels.sell.ariaLabel : route ? (practice ? `Sell practice ${coin.symbol} for practice SOL, simulated` : externalSell ? `Sell ${coin.symbol} for SOL by external deposit` : `Sell ${coin.symbol} for SOL`) : `Sell ${coin.symbol}`,
      icon: <ArrowDown className="size-5" aria-hidden />,
      door: doors.sell,
      onClick: onSell,
      gold: false,
    },
    {
      id: "swap" as const,
      label: "Swap",
      sublabel: tradeLabels ? tradeLabels.swap.sublabel : coin.kind === "other" ? `SOL → ${coin.symbol}` : "coin to coin",
      ariaLabel: tradeLabels ? tradeLabels.swap.ariaLabel : route ? `Swap SOL to ${coin.symbol}` : `Swap ${coin.symbol}`,
      icon: <ArrowLeftRight className="size-5" aria-hidden />,
      door: doors.swap,
      onClick: onSwap,
      gold: false,
    },
    {
      id: "buy" as const,
      label: "Buy",
      sublabel: tradeLabels ? tradeLabels.buy.sublabel : route ? (practice ? "practice SOL" : "with SOL") : practice ? "Practice buy" : isSolCoin(coin) ? "Coinbase" : coin.kind === "solana" ? "via Swap" : "with SOL · via Swap",
      ariaLabel: tradeLabels ? tradeLabels.buy.ariaLabel : route ? (practice ? `Buy practice ${coin.symbol} with practice SOL` : `Buy ${coin.symbol} with SOL`) : `Buy ${coin.symbol}`,
      icon: <Plus className="size-5" aria-hidden />,
      door: doors.buy,
      onClick: onBuy,
      // Gold means tappable-to-trade: a gated Buy never wears it.
      gold: tradeLabels ? tradeLabels.buy.gold && doors.buy.enabled : doors.buy.enabled,
    },
  ];
  const chamber = (value: CoinDetailLeverSide, title: string, names: string) => {
    const active = side === value;
    return (
      <button
        type="button"
        data-testid={`coin-detail-lever-${value}`}
        aria-pressed={active}
        aria-label={`${title}: ${names}`}
        onClick={() => flip(value)}
        className={`min-h-14 min-w-0 flex-1 rounded-[14px] border px-2 py-2 text-center motion-safe:transition-colors ${
          active
            ? "border-[#f0cd84] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_45%,#c99b45_100%)] text-black shadow-[0_2px_14px_rgba(224,184,106,0.35)]"
            : "border-[#e0b86a]/35 bg-black/50 text-[#f3e3bd] active:bg-[#e0b86a]/10"
        }`}
      >
        <span className="block truncate text-[15px] font-black tracking-[0.14em]">{title}</span>
        <span className={`block truncate text-[11px] font-semibold ${active ? "text-black/70" : "text-muted"}`}>{names}</span>
      </button>
    );
  };
  return (
    <section
      data-testid="coin-detail-vault-lever"
      aria-label={`${coin.symbol} move or trade`}
      className="mt-3 rounded-[20px] border border-[#e0b86a]/45 bg-[linear-gradient(180deg,#1a1409_0%,#100d08_55%,#0b0906_100%)] p-2.5 shadow-[inset_0_1px_0_rgba(240,205,132,0.22)]"
    >
      {/* Bolt channel: the brass grip really slides — drag it, tap a
          half, or use arrow keys. Chambers below stay plain buttons. */}
      <div
        ref={trackRef}
        data-testid="coin-detail-lever-track"
        role="slider"
        tabIndex={0}
        aria-label={`${coin.symbol} lever: ${side === "move" ? "MOVE" : "TRADE"}. Drag, tap a side, or use arrow keys.`}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={side === "move" ? 0 : 1}
        aria-valuetext={side === "move" ? "MOVE" : "TRADE"}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "End") { event.preventDefault(); flip("trade"); }
          else if (event.key === "ArrowLeft" || event.key === "Home") { event.preventDefault(); flip("move"); }
        }}
        onPointerDown={(event) => {
          dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startSide: side, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const dx = event.clientX - drag.startX;
          if (Math.abs(dx) > 4) drag.moved = true;
          if (drag.moved) setDragDx(dx);
        }}
        onPointerUp={(event) => endDrag(event.clientX, false)}
        onPointerCancel={(event) => endDrag(event.clientX, true)}
        className="relative mx-1 mb-2 h-8 cursor-grab touch-none rounded-full border border-[#e0b86a]/30 bg-black/70 shadow-[inset_0_2px_6px_rgba(0,0,0,0.8)] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e0b86a] active:cursor-grabbing"
      >
        <span aria-hidden className="absolute top-1/2 left-2 size-1.5 -translate-y-1/2 rounded-full bg-[#e0b86a]/60" />
        <span aria-hidden className="absolute top-1/2 right-2 size-1.5 -translate-y-1/2 rounded-full bg-[#e0b86a]/60" />
        <span
          aria-hidden
          data-testid="coin-detail-lever-grip"
          style={{ transform: `translate(${gripOffset}px, -50%)` }}
          className={`absolute top-1/2 flex h-6 w-16 items-center justify-center gap-1 rounded-full border border-[#f0cd84]/80 bg-[linear-gradient(180deg,#f6dc9f_0%,#d9ae5f_55%,#a97e35_100%)] shadow-[0_1px_6px_rgba(0,0,0,0.6)] ${
            dragDx === null ? "motion-safe:transition-[left,transform] motion-safe:duration-300" : ""
          } ${side === "move" ? "left-[12%]" : "left-[calc(88%-4rem)]"}`}
        >
          {[0, 1, 2, 3].map((groove) => (
            <span key={groove} className="h-3.5 w-0.5 rounded bg-black/45" />
          ))}
        </span>
        <span aria-hidden className={`absolute top-1/2 -translate-y-1/2 text-[10px] font-black tracking-[0.3em] text-[#e0b86a]/70 ${side === "move" ? "right-[16%]" : "left-[16%]"}`}>
          {side === "move" ? "›››" : "‹‹‹"}
        </span>
      </div>
      <div className="flex gap-2" role="group" aria-label="Move or trade">
        {chamber("move", `MOVE ${coin.symbol}`, moveNames)}
        {chamber("trade", "TRADE", "Sell · Swap · Buy")}
      </div>
      {side === "move" ? (
        <div className="mt-2 grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, doors.move.length)}, minmax(0, 1fr))` }}>
          {doors.move.map((door) => (
            <MoveDoorButton
              key={door.id}
              door={door}
              onMove={onMove}
              onExplain={() => door.reason && setExplain({ title: `${door.label} ${coin.symbol}`, reason: door.reason })}
            />
          ))}
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-3 gap-2">
          {tradeDoors.map((door) => (
            <button
              key={door.id}
              type="button"
              data-testid={`coin-detail-${door.id}`}
              aria-label={`${door.ariaLabel}${door.door.enabled ? "" : " — tap for why"}`}
              aria-disabled={!door.door.enabled}
              title={door.door.reason ?? undefined}
              onClick={() =>
                door.door.enabled
                  ? door.onClick()
                  : door.door.reason && setExplain({ title: `${door.label} ${coin.symbol}`, reason: door.door.reason })
              }
              className={`flex min-h-[84px] min-w-0 flex-col items-center justify-center gap-1 rounded-[16px] border px-1 py-2.5 ${door.door.enabled ? "" : "opacity-55"} ${
                door.gold
                  ? "border-[#f0cd84] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_45%,#c99b45_100%)] text-black shadow-[0_2px_14px_rgba(224,184,106,0.3)]"
                  : "border-[#e0b86a]/35 bg-surface text-[#f7efdd] active:bg-[#e0b86a]/5"
              }`}
            >
              <span
                aria-hidden
                className={`grid size-9 shrink-0 place-items-center rounded-full border ${
                  door.gold ? "border-black/50 text-black" : "border-[#e0b86a]/60 text-[#e0b86a]"
                }`}
              >
                {door.icon}
              </span>
              <span className="max-w-full truncate text-[15px] font-black">{door.label}</span>
              <span className={`max-w-full truncate text-[11px] font-semibold ${door.gold ? "text-black/65" : "text-muted"}`}>{door.sublabel}</span>
            </button>
          ))}
        </div>
      )}
      <p className="mt-2 text-center text-[11px] text-muted">
        {practice ? "Practice — no real money. " : ""}
        {coinDetailLeverFooter(coin, side, moveNames)}
      </p>
      {explain ? (
        <div
          className="fixed inset-0 z-[60] flex items-end bg-black/70"
          role="dialog"
          aria-modal="true"
          aria-label={explain.title}
          data-testid="coin-detail-gated-sheet"
          onClick={() => setExplain(null)}
        >
          <div
            className="mx-auto w-full max-w-lg rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-lg font-bold">{explain.title}</p>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setExplain(null)}
                className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-black/60 text-[#f3e3bd]"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <p className="mt-2 text-sm text-pretty text-muted">{explain.reason}</p>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function MoveDoorButton({
  door,
  onMove,
  onExplain,
}: {
  door: CoinDetailMoveDoor;
  onMove: (action: CoinDetailMoveAction) => void;
  onExplain: () => void;
}) {
  const gold = door.id === "send-by-link";
  const icon =
    door.id === "send" ? (
      <ArrowUpRight className="size-5" aria-hidden />
    ) : door.id === "receive" ? (
      <ArrowDownLeft className="size-5" aria-hidden />
    ) : (
      <Mail className="size-5" aria-hidden />
    );
  return (
    <button
      type="button"
      data-testid={`coin-detail-${door.id}`}
      aria-label={door.ariaLabel}
      aria-disabled={!door.enabled}
      title={door.reason ?? undefined}
      onClick={() => (door.enabled ? onMove(door.action) : onExplain())}
      className={`flex min-h-[84px] min-w-0 flex-col items-center justify-center gap-1 rounded-[16px] border px-1 py-2.5 ${door.enabled ? "" : "opacity-55"} ${
        gold
          ? "border-[#f0cd84] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_45%,#c99b45_100%)] text-black shadow-[0_2px_14px_rgba(224,184,106,0.3)]"
          : "border-[#e0b86a]/35 bg-surface text-[#f7efdd] active:bg-[#e0b86a]/5"
      }`}
    >
      <span
        aria-hidden
        className={`grid size-9 shrink-0 place-items-center rounded-full border ${gold ? "border-black/50 text-black" : "border-[#e0b86a]/60 text-[#e0b86a]"}`}
      >
        {icon}
      </span>
      <span className="max-w-full truncate text-[15px] font-black">{door.label}</span>
      <span className={`max-w-full truncate text-[11px] font-semibold ${gold ? "text-black/65" : "text-muted"}`}>{door.sublabel}</span>
    </button>
  );
}

function StatExplainSheet({
  stat,
  explain,
  onClose,
}: {
  stat: CoinDetailStat;
  explain: ReturnType<typeof coinDetailStatExplain>;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-end bg-black/70"
      role="dialog"
      aria-modal="true"
      aria-label={explain.title}
      data-testid="coin-detail-stat-sheet"
      onClick={onClose}
    >
      <div
        className="mx-auto w-full max-w-lg rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold tracking-[0.18em] text-[#e0b86a] uppercase">{explain.title}</p>
            <p className="mt-1 truncate text-2xl font-bold tabular-nums">
              {stat.value === null ? "—" : stat.kind === "usd" ? formatCompactUsd(stat.value) : Math.round(stat.value).toLocaleString("en-US")}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-10 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-black/60 text-[#f3e3bd]"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <p className="mt-3 text-[15px] leading-snug text-pretty">{explain.meaning}</p>
        <p className="mt-3 flex items-start gap-2 border-t border-[#e0b86a]/25 pt-3 text-[13px] leading-snug text-pretty text-muted">
          <span aria-hidden className="mt-1 size-1.5 shrink-0 rotate-45 bg-[#e0b86a]/80" />
          <span>{explain.source}</span>
        </p>
        <p className="mt-1.5 text-[13px] text-muted">{explain.dash}</p>
      </div>
    </div>
  );
}

function CoinIcon({ symbol, src }: { symbol: string; src: string | null }) {
  const [failed, setFailed] = useState(false);
  const image = privateImageSrc(src);
  if (image && !failed)
    return (
      <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full border border-[#e0b86a]/40 bg-black/60">
        <img src={image} alt="" referrerPolicy="no-referrer" className="size-full object-cover" onError={() => setFailed(true)} />
      </span>
    );
  return (
    <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full border border-[#e0b86a]/40 bg-black/60 font-mono text-xs text-[#e0b86a]">
      {symbol.slice(0, 1)}
    </span>
  );
}


/**
 * Engraved emblem seal (Joe 2027-01-02: cap/fee/quote circles become
 * emblems): concentric gold rings, cardinal rivets, diamond star,
 * stamped-metal face. Decoration only — aria-hidden, fee/cap facts
 * stay in the visible row text. Long seal words wrap inside the
 * ring instead of spilling at 390px.
 */
function EmblemSeal({ top, bottom }: { top: string; bottom: string }) {
  const long = bottom.length > 8;
  return (
    <span
      aria-hidden
      data-testid="coin-detail-emblem-seal"
      className="relative grid size-16 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-[#e0b86a]/85 bg-[radial-gradient(circle_at_38%_30%,#332612,#14100a_68%,#0b0906)] text-center shadow-[inset_0_1px_0_rgba(240,205,132,0.45),inset_0_-3px_6px_rgba(0,0,0,0.6),0_2px_8px_rgba(0,0,0,0.5)]"
    >
      <span className="absolute inset-[3px] rounded-full border border-[#e0b86a]/50" />
      <span className="absolute inset-[6px] rounded-full border border-dashed border-[#e0b86a]/35" />
      <span className="absolute top-[5px] left-1/2 size-1 -translate-x-1/2 rotate-45 bg-[#e0b86a]" />
      <span className="absolute bottom-[5px] left-1/2 size-1 -translate-x-1/2 rotate-45 bg-[#e0b86a]/80" />
      <span className="absolute top-1/2 left-[5px] size-1 -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
      <span className="absolute top-1/2 right-[5px] size-1 -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
      <span className="relative px-2 leading-tight">
        <span className="block text-[7px] font-bold tracking-[0.2em] text-[#c9a45c]">{top}</span>
        <span className={`block font-extrabold text-[#f6ecd4] ${long ? "text-[8px] leading-[1.1] break-words" : "text-[10px] whitespace-nowrap"}`}>{bottom}</span>
      </span>
    </span>
  );
}

/** Designer 5 stamp-label section head: dashed perforation box. */
function StampLabel({ children }: { children: string }) {
  return (
    <h3 className="inline-flex shrink-0 items-center rounded-[6px] border border-dashed border-[#e0b86a]/65 bg-black/40 px-2.5 py-1 text-[11px] font-extrabold tracking-[0.24em] text-[#f6ecd4]">
      {children}
    </h3>
  );
}

/** Corner rivets on a glass plate; decoration only, never over text. */
function Rivets() {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0">
      <span className="absolute top-1.5 left-1.5 size-1.5 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
      <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
      <span className="absolute bottom-1.5 left-1.5 size-1.5 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
      <span className="absolute right-1.5 bottom-1.5 size-1.5 rounded-full bg-[radial-gradient(circle_at_35%_35%,#ffe9b8,#a97e35)]" />
    </span>
  );
}

function Signal({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[11px] text-muted">{label}</p>
      <p className="truncate text-sm font-bold tabular-nums">{value}</p>
    </div>
  );
}

function TxnBar({ left, right, leftText, rightText }: { left: number | null; right: number | null; leftText: string; rightText: string }) {
  const split = txnBarSplit(left, right);
  return (
    <div className="mt-2 first:mt-0">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-white/10" aria-hidden>
        {split !== null ? (
          <>
            <span className="bg-[#82b99b]" style={{ width: `${Math.round(split * 100)}%` }} />
            <span className="flex-1 bg-[#e2947e]" />
          </>
        ) : null}
      </div>
      <div className="mt-1 flex justify-between gap-2 text-xs tabular-nums">
        <span className="min-w-0 truncate">{leftText}</span>
        <span className="min-w-0 truncate text-right">{rightText}</span>
      </div>
    </div>
  );
}
