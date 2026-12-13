// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** The coin screen's real chart, original SolPortal dark/engraved-gold style.
 * Candles are the pinned pool's own GeckoTerminal OHLCV, asked for by
 * local coin id only (native GRAM is the pinned USDT pool's quote-token
 * series, decided server-side); 15m on the coin tap, other timeframes only on their
 * tap, cached on the phone and the server. No interpolation: a thin pool
 * draws the few candles it really traded and says so. No candles is an
 * honest unavailable, never a line from another pool or a % change. */
import { useEffect, useState } from "react";
import {
  axisLabelHidden, chartGeometry, chartRetryDelay, chartTimeLabels, cleanCoinCandles, COIN_TIMEFRAMES,
  type CoinCandle, type CoinTimeframe,
} from "@/lib/telegram/coin-chart";
import { chartAxisPriceTexts, telegramPriceText } from "@/lib/telegram/market";
import type { TradableJettonId } from "@/lib/vela/mainnet-core";

const cache = new Map<string, { at: number; candles: CoinCandle[] }>();
const PLOT_W = 268;
const PLOT_H = 196;

export function TonCoinChart({ coinId }: { coinId: TradableJettonId | "gram" }) {
  const [tf, setTf] = useState<CoinTimeframe>("15m");
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const [state, setState] = useState<{ key: string; candles: CoinCandle[]; settled: boolean; busy?: boolean; staleAsOf?: number }>({ key: "", candles: [], settled: false });
  const [attempt, setAttempt] = useState(0);
  const key = `${coinId}:${tf}`;

  useEffect(() => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) { setState({ key, candles: hit.candles, settled: true }); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    setState({ key, candles: [], settled: false });
    const load = (retries: number) => {
      void fetch(`/api/telegram-ton-sparklines?coin=${encodeURIComponent(coinId)}&tf=${tf}`, { signal: ctrl.signal })
        .then((r) => r.json().catch(() => null))
        .catch(() => null)
        .then((body: { candles?: unknown; retryMs?: number; stale?: unknown; asOf?: unknown } | null) => {
          if (!live) return;
          const candles = cleanCoinCandles(body?.candles);
          if (candles.length) {
            const staleAsOf = body?.stale === true && typeof body.asOf === "number" && Number.isFinite(body.asOf) ? body.asOf : undefined;
            if (!staleAsOf) cache.set(key, { at: Date.now(), candles }); // stale never becomes phone-fresh
            setState({ key, candles, settled: true, staleAsOf });
            return;
          }
          const delay = chartRetryDelay(body ? body.retryMs : 5_000, retries);
          if (delay === null) { setState({ key, candles: [], settled: true }); return; }
          setState({ key, candles: [], settled: false, busy: true });
          timer = setTimeout(() => { if (live) load(retries + 1); }, delay);
        });
    };
    load(0);
    return () => { live = false; ctrl.abort(); if (timer) clearTimeout(timer); };
  }, [coinId, tf, key, attempt]);

  const candles = state.key === key ? state.candles : [];
  const settled = state.key === key && state.settled;
  const g = chartGeometry(candles, PLOT_W, PLOT_H, 8);
  const last = candles.at(-1);
  const axisTexts = g ? chartAxisPriceTexts(g.axis) : [];
  const pill = (active: boolean) =>
    `h-9 min-w-11 rounded-control text-xs font-bold ${active ? "bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-black" : "text-muted"}`;

  return (
    <div className="rounded-card border border-[#e0b86a]/35 bg-[linear-gradient(180deg,rgba(224,184,106,0.08),transparent_45%)] px-2 pt-2 pb-2" data-testid="ton-coin-chart">
      {g && last ? (
        <svg viewBox={`0 0 360 ${PLOT_H + 34}`} className="h-auto w-full" role="img" aria-label={`${tf} ${mode} chart, ${candles.length} real candles, last ${telegramPriceText(last.c)}`}>
          {g.axis.map((price, i) => (
            <g key={price}>
              <line x1={0} x2={PLOT_W} y1={g.y(price)} y2={g.y(price)} stroke="currentColor" strokeOpacity={0.1} />
              {axisLabelHidden(g.y(price), g.y(last.c)) ? null : <text x={PLOT_W + 6} y={g.y(price) + 3} fontSize={8.5} fill="currentColor" opacity={0.55}>{axisTexts[i]}</text>}
            </g>
          ))}
          <line x1={0} x2={PLOT_W} y1={g.y(last.c)} y2={g.y(last.c)} stroke="#e0b86a" strokeDasharray="3 3" strokeWidth={1} />
          {mode === "candles" ? candles.map((c, i) => {
            const up = c.c >= c.o;
            const color = up ? "#5fd4c4" : "#e5484d";
            const top = g.y(Math.max(c.o, c.c));
            return (
              <g key={c.t}>
                <line x1={g.x(i)} x2={g.x(i)} y1={g.y(c.h)} y2={g.y(c.l)} stroke={color} strokeWidth={1} />
                <rect x={g.x(i) - g.bodyWidth / 2} y={top} width={g.bodyWidth} height={Math.max(1.5, g.y(Math.min(c.o, c.c)) - top)} fill={color} rx={0.8} />
              </g>
            );
          }) : (
            <polyline points={candles.map((c, i) => `${g.x(i)},${g.y(c.c)}`).join(" ")} fill="none" stroke="#e0b86a" strokeWidth={2} strokeLinejoin="round" />
          )}
          <g>
            <rect x={PLOT_W + 3} y={Math.max(0, g.y(last.c) - 8)} width={89} height={16} rx={8} fill="#e0b86a" />
            <text x={PLOT_W + 8} y={Math.max(0, g.y(last.c) - 8) + 11.5} fontSize={8.5} fontWeight={700} fill="#000">{telegramPriceText(last.c)}</text>
          </g>
          {chartTimeLabels(candles, tf).map(({ index, label }, i, labels) => (
            <text key={index} x={i === 0 ? 0 : i === labels.length - 1 ? PLOT_W : g.x(index)} y={PLOT_H + 26} fontSize={8.5} textAnchor={i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"} fill="currentColor" opacity={0.55}>{label}</text>
          ))}
        </svg>
      ) : (
        <div className="grid h-[230px] place-items-center text-center" data-testid="ton-coin-chart-empty">
          <div>
            <p className="text-sm text-muted">{settled ? "Chart unavailable for this coin right now." : state.key === key && state.busy ? "Chart busy — retrying…" : "Loading chart…"}</p>
            {settled ? <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-2 h-9 rounded-control border border-[#e0b86a]/60 px-3 text-xs font-bold text-[#e0b86a]">Try again</button> : null}
          </div>
        </div>
      )}
      {state.key === key && state.staleAsOf ? (
        <p className="px-1 pb-1 text-[11px] text-muted" data-testid="ton-coin-chart-stale">Last good chart · {new Date(state.staleAsOf).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}. Live chart is busy right now.</p>
      ) : null}
      {candles.length > 0 && candles.length < 8 ? (
        <p className="px-1 pb-1 text-[11px] text-muted" data-testid="ton-coin-chart-sparse">{coinId === "gram" ? "Only" : "Thin pool — only"} {candles.length} real candle{candles.length === 1 ? "" : "s"} in this window. Gaps mean no trades, not a flat price.</p>
      ) : null}
      <div className="mt-1 flex items-center gap-1" >
        <div className="flex flex-1 gap-1 rounded-control border border-line bg-surface p-1" role="group" aria-label="Chart timeframe">
          {COIN_TIMEFRAMES.map((t) => (
            <button key={t} type="button" aria-pressed={tf === t} data-testid={`ton-chart-tf-${t}`} onClick={() => setTf(t)} className={`${pill(tf === t)} flex-1`}>{t}</button>
          ))}
        </div>
        <div className="flex gap-1 rounded-control border border-line bg-surface p-1" role="group" aria-label="Chart type">
          {(["candles", "line"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} data-testid={`ton-chart-${m}`} onClick={() => setMode(m)} className={`${pill(mode === m)} flex-none px-3 capitalize`}>{m === "candles" ? "Candles" : "Line"}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
