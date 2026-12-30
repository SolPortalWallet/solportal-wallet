// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The Solana coin screen, TON's flow for the exact receive mint in Swap
 * (Joe, 2026-12-16): icon/name/ticker, mint + Copy, the unverified line,
 * big Jupiter price and 24h, the Token Check verdict chip ABOVE the
 * chart, one credited pool's real candles, proven balances, that pool's
 * CoinGecko-reported numbers, the Token Check details card Swap already
 * loaded, then sticky Sell / gold Buy. The chart never becomes a way
 * around the warning, and no amount field lives here, so the keypad
 * never fights it. Buy returns to the unchanged Swap; Sell flips the
 * exact coin into the pay side in swap-view and clears the amount.
 *
 * Data is explicit-tap only: 15m candles and one Jupiter price when the
 * sheet opens, other timeframes only on their tap. No polling, no
 * prefetch, no client pool address — the route takes mint + timeframe
 * and proves the pool server-side. TON's chart component is untouched;
 * this one reuses its pure candle math with the Solana span floor,
 * line-gap breaks and plain-decimal prices from lib/vela/solana-coin-sheet.
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import {
  axisLabelHidden,
  chartTimeLabels,
  COIN_TIMEFRAMES,
  type CoinTimeframe,
} from "@/lib/telegram/coin-chart";
import { formatAmt, formatCompactUsd } from "@/lib/vela/format";
import { privateImageSrc } from "@/lib/vela/private-image";
import {
  coinSheetAxisPriceTexts,
  coinSheetCandleAgeNote,
  coinSheetDelayedNote,
  coinSheetHeaderPrice,
  coinSheetChangeText,
  coinSheetChartPriceText,
  coinSheetLineSegments,
  coinSheetPriceText,
  coinSheetSparseNote,
  coinSheetUnverifiedNote,
  parseJupiterCoinPrice,
  parseSolanaCoinChart,
  solanaChartRetryDelay,
  solanaChartGeometry,
  type SolanaCoinChartAnswer,
} from "@/lib/vela/solana-coin-sheet";
import { CopyAddressButton } from "@/components/vela/address-actions";
import { LEVEL_STYLE, LevelIcon, TokenCheckCard, TokenCheckSheet, type TokenCheckState } from "@/components/vela/token-check-ui";

export type SolanaCoinSheetToken = { symbol: string; name: string; mint: string };
export type SolanaCoinSheetChart = {
  status: "loading" | "busy" | "ready" | "unavailable";
  answer: SolanaCoinChartAnswer | null;
  /** Seconds until the next automatic ask while busy; null when not waiting. */
  retryInSec?: number | null;
};
export type SolanaCoinSheetPrice = { priceUsd: number | null; change24hPct: number | null };

const PLOT_W = 268;
const PLOT_H = 196;

export function SolanaCoinSheet({
  token,
  icon,
  unverified,
  tokenCheck,
  onRetryCheck,
  balances,
  practice = false,
  fallbackPrice = null,
  tradeBlocked = false,
  onClose,
  onBuy,
  onSell,
}: {
  token: SolanaCoinSheetToken;
  icon: string | null;
  unverified: boolean;
  tokenCheck: TokenCheckState;
  onRetryCheck: () => void;
  balances: { coin: number | null; sol: number | null };
  /** Practice: read-only credited chart, practice balances, Buy/Sell prefill a practice swap. */
  practice?: boolean;
  /** Price already known for this exact mint (the Market row tapped): header fallback, never a quote. */
  fallbackPrice?: SolanaCoinSheetPrice | null;
  /** Decimals unproven: viewing/chart open, Buy/Sell blocked honestly until proven. */
  tradeBlocked?: boolean;
  onClose: () => void;
  onBuy: () => void;
  onSell: () => void;
}) {
  const [tf, setTf] = useState<CoinTimeframe>("15m");
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const [attempt, setAttempt] = useState(0);
  const [chart, setChart] = useState<SolanaCoinSheetChart & { key: string }>({ key: "", status: "loading", answer: null });
  const [price, setPrice] = useState<SolanaCoinSheetPrice>({ priceUsd: null, change24hPct: null });
  // Fresh answers this sheet already proved, so timeframe taps back and
  // forth spend nothing. Stale and unavailable are never remembered.
  const proved = useRef(new Map<string, SolanaCoinChartAnswer>());
  const key = `${token.mint}:${tf}`;

  // One Jupiter price on open, exact mint only. No polling.
  useEffect(() => {
    const ctrl = new AbortController();
    let live = true;
    void fetch(`/api/price?mint=${encodeURIComponent(token.mint)}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => r.json().catch(() => null))
      .catch(() => null)
      .then((body: unknown) => {
        if (live) setPrice(parseJupiterCoinPrice(body, token.mint));
      });
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [token.mint]);

  useEffect(() => {
    const hit = proved.current.get(key);
    if (hit) {
      setChart({ key, status: "ready", answer: hit });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    // Last real (labelled-stale) chart this sheet drew: a later busy
    // blank never replaces real candles with an empty box.
    let lastStale: SolanaCoinChartAnswer | null = null;
    const ctrl = new AbortController();
    setChart({ key, status: "loading", answer: null });
    const schedule = (delay: number, retries: number) => {
      const deadline = Date.now() + delay;
      const paint = () =>
        setChart((prev) =>
          prev.key === key ? { ...prev, retryInSec: Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) } : prev,
        );
      paint();
      tick = setInterval(paint, 1_000);
      timer = setTimeout(() => {
        if (tick) clearInterval(tick);
        if (live) load(retries + 1);
      }, delay);
    };
    const load = (retries: number) => {
      void fetch(`/api/solana-coin-chart?mint=${encodeURIComponent(token.mint)}&tf=${tf}`, { signal: ctrl.signal })
        .then((r) => r.json().catch(() => null))
        .catch(() => null)
        .then((body: unknown) => {
          if (!live) return;
          // Exact mint + timeframe or nothing: a late answer for a coin
          // already left is dropped here, never drawn.
          const answer = parseSolanaCoinChart(body, token.mint, tf);
          if (answer?.candles.length) {
            if (!answer.stale) proved.current.set(key, answer);
            else lastStale = answer;
            setChart({ key, status: "ready", answer, retryInSec: null });
            // A labelled-delayed chart keeps chasing live while open.
            const delay = answer.stale ? solanaChartRetryDelay(answer.retryMs, retries) : null;
            if (delay !== null) schedule(delay, retries);
            return;
          }
          const delay = solanaChartRetryDelay(answer ? answer.retryMs : 5_000, retries);
          if (delay === null) {
            // Definitive fresh answer wins: a labelled-stale chart never
            // outlives a fresh no-credited-pool / no-candles refusal.
            lastStale = null;
            setChart({ key, status: "unavailable", answer, retryInSec: null });
            return;
          }
          if (lastStale?.asOf && Date.now() - lastStale.asOf > 6 * 60 * 60_000) lastStale = null; // stale bound holds on the client too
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
  }, [token.mint, tf, key, attempt]);

  return (
    <SolanaCoinSheetView
      token={token}
      icon={icon}
      unverified={unverified}
      tokenCheck={tokenCheck}
      onRetryCheck={onRetryCheck}
      balances={balances}
      practice={practice}
      price={price}
      fallbackPrice={fallbackPrice}
      tradeBlocked={tradeBlocked}
      chart={chart.key === key ? chart : { status: "loading", answer: null }}
      tf={tf}
      mode={mode}
      onTf={setTf}
      onMode={setMode}
      onRetryChart={() => setAttempt((n) => n + 1)}
      onClose={onClose}
      onBuy={onBuy}
      onSell={onSell}
    />
  );
}

/** The sheet itself, props in and pixels out, so phone renders need no network. */
export function SolanaCoinSheetView({
  token,
  icon,
  unverified,
  tokenCheck,
  onRetryCheck,
  balances,
  practice = false,
  price,
  fallbackPrice = null,
  tradeBlocked = false,
  chart,
  tf,
  mode,
  onTf,
  onMode,
  onRetryChart,
  onClose,
  onBuy,
  onSell,
}: {
  token: SolanaCoinSheetToken;
  icon: string | null;
  unverified: boolean;
  tokenCheck: TokenCheckState;
  onRetryCheck: () => void;
  balances: { coin: number | null; sol: number | null };
  practice?: boolean;
  price: SolanaCoinSheetPrice;
  fallbackPrice?: SolanaCoinSheetPrice | null;
  tradeBlocked?: boolean;
  chart: SolanaCoinSheetChart;
  tf: CoinTimeframe;
  mode: "candles" | "line";
  onTf: (tf: CoinTimeframe) => void;
  onMode: (mode: "candles" | "line") => void;
  onRetryChart: () => void;
  onClose: () => void;
  onBuy: () => void;
  onSell: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Swap's loaded check, only when it names this exact mint; a check for
  // the coin before it is still loading here, never borrowed.
  const check: TokenCheckState =
    tokenCheck.kind === "done" && tokenCheck.result.address !== token.mint ? { kind: "loading" } : tokenCheck;
  const note = coinSheetUnverifiedNote(unverified);
  const answer = chart.answer;
  // Live Jupiter -> price already known for this mint -> chart last close
  // -> honest dash. The label names the source; a fallback never poses live.
  const header = coinSheetHeaderPrice(price, fallbackPrice, chart.answer?.candles.at(-1)?.c);
  const change = header.change24hPct;
  const priceText = coinSheetPriceText(header.priceUsd);
  const priceLabel =
    header.source === "live" ? "Jupiter price" : header.source === "known" ? "Market price" : header.source === "chart" ? "Chart price" : "Price";
  const stat = (label: string, value: string, testid: string) => (
    <div className="min-w-0 rounded-card border border-line bg-surface px-3 py-3" data-testid={testid}>
      <p className="text-[11px] font-semibold tracking-widest text-muted uppercase">{label}</p>
      <p className="mt-1 truncate text-base font-semibold tabular-nums">{value}</p>
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" role="dialog" aria-modal="true" aria-label={token.symbol} onClick={onClose}>
      <div
        className="mx-auto h-[96dvh] w-full max-w-lg overflow-y-auto rounded-t-[24px] border-t border-[#e0b86a]/50 bg-bg px-4 pt-3"
        onClick={(event) => event.stopPropagation()}
        data-testid="solana-coin-screen"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[#e0b86a]/50" aria-hidden />
        {practice ? (
          <p data-testid="solana-coin-practice" className="mb-3 rounded-control border border-[#5fd4c4]/40 bg-[#0b2420] px-3 py-2 text-center font-mono text-[10px] font-bold tracking-[0.14em] text-[#5fd4c4] uppercase">
            Demo · Practice — read-only chart, practice balances, no real money
          </p>
        ) : null}
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface text-muted"
          >
            <X className="size-5" aria-hidden />
          </button>
          <CoinIcon symbol={token.symbol} src={icon} />
          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 items-baseline gap-2 text-xl font-semibold">
              <span className="min-w-0 truncate">{token.name}</span>
              <span className="max-w-[40%] shrink-0 truncate text-sm font-bold text-[#e0b86a]">{token.symbol}</span>
            </h2>
            <div className="mt-1 flex items-center gap-2">
              <p className="min-w-0 flex-1 font-mono text-[11px] break-all text-muted select-text" data-testid="solana-coin-mint">
                Mint {token.mint}
              </p>
              <CopyAddressButton address={token.mint} label="mint" />
            </div>
          </div>
        </div>
        {note ? (
          <p
            className="mt-3 flex items-center gap-2 rounded-control border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300"
            data-testid="solana-coin-unverified"
          >
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">{note}</span>
          </p>
        ) : null}
        <p className="mt-4 text-[11px] font-semibold tracking-widest text-muted uppercase">{priceLabel}</p>
        <p
          className={`mt-1 leading-none font-semibold whitespace-nowrap tabular-nums ${priceText.length > 12 ? "text-3xl" : "text-[40px]"}`}
          data-testid="solana-coin-price"
        >
          {priceText}
        </p>
        <p className={`mt-2 text-base font-semibold tabular-nums ${change === null ? "text-muted" : change < 0 ? "text-danger" : "text-[#5fd4c4]"}`}>
          {coinSheetChangeText(change)}
        </p>
        <VerdictChip check={check} onDetails={() => setDetailsOpen(true)} />
        <div className="mt-3">
          <SolanaCoinChartPanel mint={token.mint} chart={chart} tf={tf} mode={mode} onTf={onTf} onMode={onMode} onRetry={onRetryChart} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {stat(practice ? "Practice balance" : "Balance", balances.coin === null ? "—" : `${formatAmt(balances.coin, 6)} ${token.symbol}`, "solana-coin-balance")}
          {stat(practice ? "Practice SOL" : "SOL", balances.sol === null ? "—" : `${formatAmt(balances.sol, 6)} SOL`, "solana-coin-sol")}
          {answer?.pool ? (
            <>
              {stat("Pool liquidity", answer.liquidityUsd === null ? "—" : formatCompactUsd(answer.liquidityUsd), "solana-coin-liquidity")}
              {stat("Volume 24h", answer.volume24hUsd === null ? "—" : formatCompactUsd(answer.volume24hUsd), "solana-coin-volume")}
            </>
          ) : null}
        </div>
        {answer?.pool ? (
          <p className="mt-2 text-[11px] text-pretty text-muted" data-testid="solana-coin-source">
            Chart: {answer.candleSource === "birdeye" ? "Birdeye candles for this exact mint (GeckoTerminal pool chart unavailable)" : "one credited GeckoTerminal pool for this exact mint"}. Liquidity and volume are {answer.poolSource === "dexscreener" ? "DexScreener" : "CoinGecko"}-reported for that pool
            {answer.generatedAt
              ? `, as of ${new Date(answer.generatedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
              : ""}
            . Jupiter may route elsewhere, so your quote can differ. A dash means unread, never 0.
          </p>
        ) : chart.status === "unavailable" ? (
          <p className="mt-2 text-[11px] text-pretty text-muted" data-testid="solana-coin-source">
            No credited pool chart is shown for this exact mint. Jupiter may route elsewhere, so your quote can differ. A dash means unread, never 0.
          </p>
        ) : null}
        <TokenCheckCard state={check} symbol={token.symbol} onDetails={() => setDetailsOpen(true)} onRetry={onRetryCheck} />
        {tradeBlocked ? (
          <p className="mt-3 rounded-control border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-300" data-testid="solana-coin-trade-blocked" role="status">
            Viewing only for now: this coin&apos;s decimals couldn&apos;t be proven yet, so Swap is blocked. The chart and Token Check above are still exact-mint.
          </p>
        ) : null}
        <div
          className="sticky bottom-0 -mx-4 mt-3 flex gap-2 border-t border-[#e0b86a]/25 bg-bg px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-[linear-gradient(to_top,var(--color-bg),transparent)] before:content-['']"
          data-testid="solana-coin-sticky-trade"
        >
          <button
            type="button"
            data-testid="solana-coin-sell"
            onClick={onSell}
            disabled={tradeBlocked}
            className="h-14 flex-1 rounded-full border border-line bg-surface text-base font-black disabled:opacity-40"
          >
            {practice ? "Sell (practice)" : "Sell"}
          </button>
          <button
            type="button"
            data-testid="solana-coin-buy"
            onClick={onBuy}
            disabled={tradeBlocked}
            className="h-14 flex-1 rounded-full bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-base font-black text-black shadow-[0_4px_24px_rgba(224,184,106,0.35)] disabled:opacity-40"
          >
            {practice ? "Buy (practice)" : "Buy"}
          </button>
        </div>
        {detailsOpen && check.kind === "done" ? <TokenCheckSheet result={check.result} onClose={() => setDetailsOpen(false)} /> : null}
      </div>
    </div>
  );
}

/**
 * Caller-supplied picture, display only. Callers prefer exact-mint Jupiter
 * metadata and may fall back to a feed/row image; a picture never settles
 * identity, which is why the full mint and unverified line sit beside it.
 */
function CoinIcon({ symbol, src }: { symbol: string; src: string | null }) {
  const [failed, setFailed] = useState(false);
  const image = privateImageSrc(src);
  if (image && !failed)
    return (
      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-2">
        <img src={image} alt="" referrerPolicy="no-referrer" className="size-full object-cover" onError={() => setFailed(true)} />
      </span>
    );
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface-2 font-mono text-xs text-accent">
      {symbol.slice(0, 1)}
    </span>
  );
}

/**
 * The verdict, above the chart and before any pretty pixels: a credited
 * pool can still be wash-traded or a copycat's, so the warning wins over
 * symmetry. Details stay in the card below; the chip opens them too.
 */
function VerdictChip({ check, onDetails }: { check: TokenCheckState; onDetails: () => void }) {
  if (check.kind === "done") {
    const { verdict } = check.result;
    const style = LEVEL_STYLE[verdict.level];
    return (
      <button
        type="button"
        onClick={onDetails}
        data-testid="solana-coin-verdict"
        aria-label={`Token Check: ${verdict.label}. See details`}
        className={`mt-3 inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border px-3 text-xs font-bold ${style.border} ${style.bg} ${style.text}`}
      >
        <LevelIcon level={verdict.level} className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{verdict.label}</span>
        <span className="shrink-0 font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Token Check</span>
      </button>
    );
  }
  return (
    <p
      className="mt-3 inline-flex min-h-9 max-w-full items-center gap-2 rounded-full border border-line bg-surface px-3 text-xs font-bold text-muted"
      data-testid="solana-coin-verdict"
    >
      <LevelIcon level="unknown" className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{check.kind === "error" ? "Token Check unavailable" : "Token Check · checking…"}</span>
    </p>
  );
}

/** Exported for the Option 2 coin detail page: same real candles, same honesty notes. */
export function SolanaCoinChartPanel({
  mint,
  chart,
  tf,
  mode,
  onTf,
  onMode,
  onRetry,
}: {
  mint: string;
  chart: SolanaCoinSheetChart;
  tf: CoinTimeframe;
  mode: "candles" | "line";
  onTf: (tf: CoinTimeframe) => void;
  onMode: (mode: "candles" | "line") => void;
  onRetry: () => void;
}) {
  const answer = chart.answer;
  const candles = chart.status === "ready" && answer ? answer.candles : [];
  const g = solanaChartGeometry(candles, mint, PLOT_W, PLOT_H, 8);
  const last = candles.at(-1);
  const axisTexts = g ? coinSheetAxisPriceTexts(g.axis) : [];
  const sparse = coinSheetSparseNote(candles, tf);
  const pill = (active: boolean) =>
    `h-9 min-w-11 rounded-control text-xs font-bold ${active ? "bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-black" : "text-muted"}`;
  const emptyText =
    chart.status === "unavailable"
      ? answer?.unavailable === "no-credited-pool"
        ? "No credited pool chart for this exact mint right now."
        : answer?.unavailable === "no-candles"
          ? "No real candles for this timeframe right now."
          : "Chart unavailable for this coin right now."
      : chart.status === "busy"
        ? chart.retryInSec
          ? `Chart busy — retrying in ${chart.retryInSec}s…`
          : "Chart busy — retrying…"
        : "Loading chart…";
  return (
    <div
      className="rounded-card border border-[#e0b86a]/35 bg-[linear-gradient(180deg,rgba(224,184,106,0.08),transparent_45%)] px-2 pt-2 pb-2"
      data-testid="solana-coin-chart"
    >
      {g && last ? (
        <svg
          viewBox={`0 0 360 ${PLOT_H + 34}`}
          className="h-auto w-full"
          role="img"
          aria-label={`${tf} ${mode} chart, ${candles.length} real candles, last ${coinSheetPriceText(last.c)}`}
        >
          {g.axis.map((price, i) => (
            <g key={price}>
              <line x1={0} x2={PLOT_W} y1={g.y(price)} y2={g.y(price)} stroke="currentColor" strokeOpacity={0.1} />
              {axisLabelHidden(g.y(price), g.y(last.c)) ? null : (
                <text x={PLOT_W + 6} y={g.y(price) + 3} fontSize={8.5} fill="currentColor" opacity={0.55}>
                  {axisTexts[i]}
                </text>
              )}
            </g>
          ))}
          <line x1={0} x2={PLOT_W} y1={g.y(last.c)} y2={g.y(last.c)} stroke="#e0b86a" strokeDasharray="3 3" strokeWidth={1} />
          {mode === "candles"
            ? candles.map((c, i) => {
                const up = c.c >= c.o;
                const color = up ? "#5fd4c4" : "#e5484d";
                const top = g.y(Math.max(c.o, c.c));
                return (
                  <g key={c.t}>
                    <line x1={g.x(i)} x2={g.x(i)} y1={g.y(c.h)} y2={g.y(c.l)} stroke={color} strokeWidth={1} />
                    <rect x={g.x(i) - g.bodyWidth / 2} y={top} width={g.bodyWidth} height={Math.max(1.5, g.y(Math.min(c.o, c.c)) - top)} fill={color} rx={0.8} />
                  </g>
                );
              })
            : coinSheetLineSegments(candles, tf).map((segment) =>
                segment.length === 1 ? (
                  <circle key={segment[0]} cx={g.x(segment[0]!)} cy={g.y(candles[segment[0]!]!.c)} r={2.5} fill="#e0b86a" />
                ) : (
                  <polyline
                    key={segment[0]}
                    points={segment.map((i) => `${g.x(i)},${g.y(candles[i]!.c)}`).join(" ")}
                    fill="none"
                    stroke="#e0b86a"
                    strokeWidth={2}
                    strokeLinejoin="round"
                  />
                ),
              )}
          <g>
            <rect x={PLOT_W + 3} y={Math.max(0, g.y(last.c) - 8)} width={89} height={16} rx={8} fill="#e0b86a" />
            <text x={PLOT_W + 8} y={Math.max(0, g.y(last.c) - 8) + 11.5} fontSize={8.5} fontWeight={700} fill="#000">
              {coinSheetChartPriceText(last.c)}
            </text>
          </g>
          {chartTimeLabels(candles, tf).map(({ index, label }, i, labels) => (
            <text
              key={index}
              x={i === 0 ? 0 : i === labels.length - 1 ? PLOT_W : g.x(index)}
              y={PLOT_H + 26}
              fontSize={8.5}
              textAnchor={i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"}
              fill="currentColor"
              opacity={0.55}
            >
              {label}
            </text>
          ))}
        </svg>
      ) : (
        <div className="grid h-[230px] place-items-center text-center" data-testid="solana-coin-chart-empty">
          <div className="px-4">
            <p className="text-sm text-pretty text-muted">{emptyText}</p>
            {chart.status === "unavailable" || chart.status === "busy" ? (
              <button
                type="button"
                onClick={onRetry}
                className="mt-2 h-9 rounded-control border border-[#e0b86a]/60 px-3 text-xs font-bold text-[#e0b86a]"
              >
                Try again
              </button>
            ) : null}
          </div>
        </div>
      )}
      {answer?.stale && answer.asOf ? (
        <p className="px-1 pb-1 text-[11px] font-semibold text-[#e0b86a]" data-testid="solana-coin-chart-stale" role="status">
          {coinSheetDelayedNote(answer.asOf, Date.now())}
        </p>
      ) : null}
      {candles.length ? (
        <p className="px-1 pb-1 text-[11px] text-muted" data-testid="solana-coin-chart-age">
          {coinSheetCandleAgeNote(candles, Date.now())}
        </p>
      ) : null}
      {sparse ? (
        <p className="px-1 pb-1 text-[11px] text-muted" data-testid="solana-coin-chart-sparse">
          {sparse}
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <div className="flex flex-1 gap-1 rounded-control border border-line bg-surface p-1" role="group" aria-label="Chart timeframe">
          {COIN_TIMEFRAMES.map((t) => (
            <button key={t} type="button" aria-pressed={tf === t} data-testid={`solana-chart-tf-${t}`} onClick={() => onTf(t)} className={`${pill(tf === t)} flex-1`}>
              {t}
            </button>
          ))}
        </div>
        <div className="flex gap-1 rounded-control border border-line bg-surface p-1" role="group" aria-label="Chart type">
          {(["candles", "line"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              data-testid={`solana-chart-${m}`}
              onClick={() => onMode(m)}
              className={`${pill(mode === m)} flex-none px-3 capitalize`}
            >
              {m === "candles" ? "Candles" : "Line"}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
