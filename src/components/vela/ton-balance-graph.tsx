// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useId, useRef, useState } from "react";
import {
  BALANCE_RANGES,
  balanceChange,
  formatUsd,
  graphCoords,
  graphPath,
  parseBalanceHistory,
  type BalanceHistoryReply,
  type BalanceRange,
} from "@/lib/telegram/ton-balance-graph";

const LABELS: Record<BalanceRange, string> = { "1d": "1D", "1w": "1W", "1m": "1M", ytd: "YTD" };

/**
 * Telegram TON Home wallet-value graph: real TON + official USDT balances over
 * time at real prices (server reconstruction). This is wallet value, not
 * profit: deposits and withdrawals honestly show as jumps. Range answers are
 * kept only in component state; nothing is stored on the device or server.
 */
export function TonBalanceGraph({ address, refreshKey }: { address: string; refreshKey: string }) {
  const [range, setRange] = useState<BalanceRange>("1d");
  const [cache, setCache] = useState<Record<string, BalanceHistoryReply>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [scrub, setScrub] = useState<number | null>(null);
  const first = useRef(true);
  const gradientId = `tonbal-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const key = `${address}|${refreshKey}|${range}`;
  const reply = cache[key];

  useEffect(() => {
    if (cache[key] || failed[key]) return;
    const ctrl = new AbortController();
    // Home already fires balance/history/jetton reads at once; let those land first.
    const delay = first.current ? 1_200 : 0;
    first.current = false;
    const timer = window.setTimeout(() => {
      void fetch(`/api/ton-balance-history?address=${encodeURIComponent(address)}&range=${range}`, { cache: "no-store", signal: ctrl.signal })
        .then(async (res) => (res.ok ? parseBalanceHistory(await res.json(), range) : null))
        .then((data) => {
          if (ctrl.signal.aborted) return;
          if (data) setCache((c) => ({ ...c, [key]: data }));
          else setFailed((f) => ({ ...f, [key]: true }));
        })
        .catch(() => { if (!ctrl.signal.aborted) setFailed((f) => ({ ...f, [key]: true })); });
    }, delay);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const points = reply?.status === "ok" || reply?.status === "empty" ? reply.points : [];
  const shown = scrub !== null && points[scrub] ? points[scrub] : points[points.length - 1];
  const change = balanceChange(points);
  const coords = graphCoords(points);

  function onScrub(e: React.PointerEvent<SVGSVGElement>) {
    if (points.length < 2) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 320;
    let best = 0;
    coords.forEach(([cx], i) => { if (Math.abs(cx - x) < Math.abs(coords[best]![0] - x)) best = i; });
    setScrub(best);
  }

  return (
    <section className="mt-3 overflow-hidden rounded-card border border-[#e0b86a]/25 bg-[linear-gradient(180deg,#171410,#100e0b)] px-4 pt-3 pb-3" data-testid="ton-balance-graph" aria-label="Wallet value graph">
      <div className="flex min-h-10 items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold tracking-widest text-muted uppercase">Wallet value · TON + USDT</p>
          <p className="truncate text-lg leading-tight font-semibold tabular-nums">
            {shown ? formatUsd(shown.v) : reply?.status === "empty" ? "$0.00" : "—"}
            {change && scrub === null ? (
              <span className={`ml-2 text-xs font-medium ${change.dollars >= 0 ? "text-[#5fd4c4]" : "text-[#f08a7a]"}`}>
                {change.dollars >= 0 ? "+" : "−"}{formatUsd(Math.abs(change.dollars))}{change.pct !== null ? ` (${change.pct >= 0 ? "+" : ""}${change.pct.toFixed(1)}%)` : ""}
              </span>
            ) : null}
          </p>
          <p className="h-4 text-[11px] text-muted">
            {scrub !== null && shown ? new Date(shown.t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Deposits and withdrawals show as jumps"}
          </p>
        </div>
      </div>

      <div className="mt-1 h-24">
        {!reply && !failed[key] ? (
          <p className="grid h-full place-items-center text-sm text-muted">Loading graph…</p>
        ) : failed[key] || reply?.status === "unavailable" ? (
          <p className="grid h-full place-items-center px-3 text-center text-sm text-muted">Graph unavailable right now. Your balances above are unaffected.</p>
        ) : reply?.status === "too_many" ? (
          <p className="grid h-full place-items-center px-3 text-center text-sm text-muted">Too much activity to chart this range yet.</p>
        ) : points.length < 2 ? (
          <p className="grid h-full place-items-center text-sm text-muted">No balance yet.</p>
        ) : (
          <svg
            viewBox="0 0 320 96" className="h-full w-full touch-pan-y" preserveAspectRatio="none" role="img"
            aria-label={`Wallet value ${LABELS[range]}, from ${formatUsd(points[0]!.v)} to ${formatUsd(points[points.length - 1]!.v)}`}
            onPointerDown={onScrub} onPointerMove={(e) => { if (e.buttons) onScrub(e); }} onPointerLeave={() => setScrub(null)} onPointerUp={() => setScrub(null)}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#e0b86a" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#e0b86a" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={`${graphPath(points)} L320,96 L0,96 Z`} fill={`url(#${gradientId})`} />
            <path d={graphPath(points)} fill="none" stroke="#e0b86a" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {scrub !== null && coords[scrub] ? <circle cx={coords[scrub][0]} cy={coords[scrub][1]} r="4" fill="#100e0b" stroke="#e0b86a" strokeWidth="2" /> : null}
          </svg>
        )}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex gap-1" role="group" aria-label="Graph range">
          {BALANCE_RANGES.map((r) => (
            <button
              key={r} type="button" aria-pressed={range === r}
              onClick={() => { setRange(r); setScrub(null); }}
              className={`min-h-9 min-w-11 rounded-full px-3 text-xs font-semibold ${range === r ? "bg-[#e0b86a] text-black" : "border border-line text-muted"}`}
            >{LABELS[r]}</button>
          ))}
        </div>
        <span className="text-[10px] text-muted">Other tokens not included</span>
      </div>
    </section>
  );
}
