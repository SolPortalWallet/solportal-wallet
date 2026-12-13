// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useId, useRef, useState } from "react";
import {
  BALANCE_RANGES,
  BALANCE_RANGE_WORD,
  balanceChange,
  balanceGraphPlan,
  describeBalanceChange,
  formatUsd,
  graphCoords,
  graphPath,
  fetchBalanceHistory,
  type BalanceHistoryReply,
  type BalancePoint,
  type BalanceRange,
} from "@/lib/telegram/ton-balance-graph";
import type { ChartTheme } from "@/lib/vela/use-portfolio-history";

const LABELS: Record<BalanceRange, string> = { "1d": "1D", "1w": "1W", "1m": "1M", ytd: "YTD" };

/** What the line is, kept off the card face: chart title and screen-reader text only. */
const GRAPH_NOTE =
  "GRAM + USDT only — other tokens not included. Deposits and withdrawals show as jumps; this is wallet value, not profit.";

export type TonBalanceGraphState = {
  range: BalanceRange;
  /** Range the drawn series covers; a proven new wallet draws the day under every pill. */
  shownRange: BalanceRange;
  setRange: (range: BalanceRange) => void;
  status: "loading" | BalanceHistoryReply["status"];
  points: BalancePoint[];
  /** Big number on the card: last graph point. `null` = no honest dollar value, show TON. */
  valueUsd: number | null;
  /** Always present, so the card never changes height when history lands. */
  change: { text: string; up: boolean | null };
  /** Fetch the day again after an unavailable answer, without a full Home refresh. */
  retry: () => void;
};

/**
 * Telegram TON Home wallet-value graph: real TON + official USDT balances over
 * time at real prices (server reconstruction). This is wallet value, not
 * profit: deposits and withdrawals honestly show as jumps. Range answers are
 * kept only in component state; nothing is stored on the device or server.
 * State lives in a hook, as the Solana card's `usePortfolioHistory` does, so
 * the balance card itself can show the dollar amount and change line.
 */
export function useTonBalanceGraph(address: string | null, refreshKey: string, ready: boolean): TonBalanceGraphState {
  const [range, setRange] = useState<BalanceRange>("1d");
  const [cache, setCache] = useState<Record<string, BalanceHistoryReply | undefined>>({});
  const [failed, setFailed] = useState<Record<string, boolean | undefined>>({});
  const [attempt, setAttempt] = useState(0);
  const gated = useRef<string | null>(null);
  // A retry is a new key, like a refresh: a failed or unavailable answer
  // recorded under the old attempt never blocks it.
  const key = `${refreshKey}#${attempt}`;
  // Refresh is in every key, so tapping it always fetches again: a recorded
  // failure, unavailable or too_many answer only ever blocks its own refresh.
  // The plan (pure, tested) fetches the day first, reuses it under every pill
  // for a proven new wallet, and never refetches a loaded range.
  const plan = address
    ? balanceGraphPlan(cache, failed, address, key, range)
    : { reply: undefined, shownRange: range, fetchRange: null, failed: false };
  const { reply, shownRange, fetchRange } = plan;
  const fetchKey = address && fetchRange ? `${address}|${key}|${fetchRange}` : null;

  useEffect(() => {
    if (!address || !fetchRange || !fetchKey || !ready) return;
    const ctrl = new AbortController();
    // Pacing is per server request, so a fixed 1.2 s delay still landed the
    // graph inside Home's balance/history/USDT retries (phone, 2026-12-13:
    // 0 GRAM loaded, graph unavailable). Home now opens this gate only once
    // those reads settle (or a bounded wait passes); one more second clears
    // anonymous Toncenter's ~1 rps window before the first graph call of a
    // refresh or retry. Pill fetches after that need no extra wait.
    const delay = gated.current === key ? 0 : 1_100;
    gated.current = key;
    const timer = window.setTimeout(() => {
      // Hard timeout inside: a stalled connection answers unavailable with
      // a retry, never endless loading (phone, 2026-12-11).
      void fetchBalanceHistory(address, fetchRange, { signal: ctrl.signal }).then((data) => {
        if (ctrl.signal.aborted) return;
        if (data) setCache((c) => ({ ...c, [fetchKey]: data }));
        else setFailed((f) => ({ ...f, [fetchKey]: true }));
      });
    }, delay);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
    // Keyed by the fetch itself, so tapping another pill while the day loads
    // does not abort the day fetch that decides whether that pill needs one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchKey, ready]);

  const status: TonBalanceGraphState["status"] = plan.failed ? "unavailable" : (reply?.status ?? "loading");
  const points = status === "ok" || status === "empty" ? (reply?.points ?? []) : [];
  // While another range loads, the dollar value already read for this wallet and
  // refresh stays up instead of flashing back to TON. Never across a refresh,
  // and never once a range answers unavailable: then the card shows TON.
  const lastRead =
    status === "loading"
      ? Object.entries(cache)
          .filter(([k, r]) => k.startsWith(`${address}|${key}|`) && (r?.status === "ok" || r?.status === "empty"))
          .at(-1)?.[1]
      : undefined;
  const valueUsd =
    status === "ok" || status === "empty"
      ? (points[points.length - 1]?.v ?? 0)
      : status === "loading" && lastRead
        ? (lastRead.points[lastRead.points.length - 1]?.v ?? 0)
        : null;
  const change: TonBalanceGraphState["change"] =
    status === "loading"
      ? { text: "Loading history…", up: null }
      : status === "too_many"
        ? { text: "Too much activity for this range", up: null }
        : status === "unavailable"
          ? { text: "History unavailable right now", up: null }
          : (describeBalanceChange(points, shownRange) ?? { text: `$0.00 ${BALANCE_RANGE_WORD[shownRange]}`, up: null });

  return { range, shownRange, setRange, status, points, valueUsd, change, retry: () => setAttempt((a) => a + 1) };
}

function label(t: number, range: BalanceRange): string {
  const d = new Date(t);
  if (range === "1d") return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (range === "1w") return d.toLocaleString("en-US", { weekday: "short", hour: "numeric" });
  if (range === "1m") return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Line + range pills inside the balance card, drawn exactly as the Solana
 * card's `PortfolioChart` is: 60px of line across the card over the artwork,
 * skin colors (dark gold on light art, bright gold on dark, gold/red on
 * Classic), then the pills. Only the ranges differ: YTD, not 1Y. Scrubbing
 * shows that moment's value in a small tooltip, like the Solana chart's;
 * the big number stays the current value.
 */
export function TonBalanceChart({ graph, theme }: { graph: TonBalanceGraphState; theme: ChartTheme }) {
  const { range, shownRange, setRange, status, points, retry } = graph;
  const [scrub, setScrub] = useState<number | null>(null);
  const gradientId = `tonbal-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  useEffect(() => setScrub(null), [range]);

  const up = (balanceChange(points)?.dollars ?? 0) >= 0;
  const color = theme.line ?? (up ? "var(--color-accent)" : "var(--color-danger)");
  const coords = graphCoords(points, 320, 60);
  const path = graphPath(points, 320, 60);
  const shown = scrub !== null ? points[scrub] : undefined;

  function onScrub(e: React.PointerEvent<SVGSVGElement>) {
    if (points.length < 2) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 320;
    let best = 0;
    coords.forEach(([cx], i) => { if (Math.abs(cx - x) < Math.abs(coords[best]![0] - x)) best = i; });
    setScrub(best);
  }

  return (
    <div data-testid="ton-balance-graph" title={GRAPH_NOTE}>
      <p className="sr-only">{GRAPH_NOTE}</p>
      <div className="relative -mx-1 h-[60px]">
        {points.length > 1 ? (
          <>
            <svg
              viewBox="0 0 320 60" className="h-full w-full touch-pan-y" preserveAspectRatio="none" role="img"
              aria-label={`Wallet value (GRAM + USDT) ${LABELS[shownRange]}, from ${formatUsd(points[0]!.v)} to ${formatUsd(points[points.length - 1]!.v)}`}
              onPointerDown={onScrub} onPointerMove={(e) => { if (e.buttons) onScrub(e); }} onPointerLeave={() => setScrub(null)} onPointerUp={() => setScrub(null)} onPointerCancel={() => setScrub(null)}
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={theme.fillOpacity} />
                  <stop offset="100%" stopColor={color} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`${path} L320,60 L0,60 Z`} fill={`url(#${gradientId})`} />
              <path d={path} fill="none" stroke={color} strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" style={{ filter: theme.lineShadow }} />
              {scrub !== null && coords[scrub] ? (
                <>
                  <line x1={coords[scrub][0]} y1="0" x2={coords[scrub][0]} y2="60" stroke={color} strokeOpacity="0.5" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                  <circle cx={coords[scrub][0]} cy={coords[scrub][1]} r="4" fill={color} stroke={theme.tabActiveBg} strokeWidth="2" />
                </>
              ) : null}
            </svg>
            {shown && scrub !== null && coords[scrub] ? (
              <span
                className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-xl border border-line bg-surface-2 px-2.5 py-1 text-[11px] whitespace-nowrap text-muted tabular-nums"
                style={{ left: `${Math.min(82, Math.max(18, (coords[scrub][0] / 320) * 100))}%` }}
              >
                {label(shown.t, shownRange)} · <span className="font-semibold text-accent">{formatUsd(shown.v)}</span>
              </span>
            ) : null}
          </>
        ) : (
          <div
            className="grid h-full place-items-center rounded-card border border-dashed px-3 text-center text-xs"
            style={{ borderColor: theme.tabBorder, color: theme.tabFg }}
          >
            {status === "loading" ? (
              "Loading chart…"
            ) : status === "empty" ? (
              "No balance yet"
            ) : status === "too_many" ? (
              "Too much activity for this range"
            ) : (
              <span>
                Graph unavailable{" "}
                <button type="button" onClick={retry} className="font-semibold underline underline-offset-2">
                  Retry
                </button>
              </span>
            )}
          </div>
        )}
      </div>
      <div className="mt-1.5 flex justify-between gap-2" role="group" aria-label="Graph range">
        {BALANCE_RANGES.map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setRange(item)}
            aria-pressed={range === item}
            className="h-7 flex-1 rounded-full border font-mono text-xs backdrop-blur-sm"
            style={
              range === item
                ? { background: theme.tabActiveBg, color: theme.tabActiveFg, borderColor: theme.tabActiveBg }
                : { background: theme.tabBg, color: theme.tabFg, borderColor: theme.tabBorder }
            }
          >
            {LABELS[item]}
          </button>
        ))}
      </div>
    </div>
  );
}
