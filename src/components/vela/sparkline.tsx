// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useId, useSyncExternalStore } from "react";
import { sparkStore, type SparkState } from "@/lib/vela/spark-store";
import { sparkTrendUp, type SparkPoint } from "@/lib/vela/sparklines";

const SERVER_STATE: SparkState = { status: "loading", points: [] };
/** How often a mounted chart re-asks the store; the store only fetches when its cache is stale or a miss has aged out. */
const REFRESH_MS = 60_000;

/**
 * 24h mini chart for a coin row or card. Series come from the shared, batched, cached store
 * (see spark-store.ts). While loading, or when no series exists, it draws a neutral flat line
 * so the row keeps its shape instead of showing a gap.
 *
 * `change24hPct`, when given, sets the colour (green up, red down) so the line agrees with the
 * % shown beside it; otherwise the series' own direction does.
 */
export function Sparkline({
  mint,
  width = 72,
  height = 28,
  change24hPct,
}: {
  mint: string;
  width?: number;
  height?: number;
  change24hPct?: number | null;
}) {
  const store = sparkStore();
  const subscribe = useCallback((fn: () => void) => store.subscribe(mint, fn), [store, mint]);
  const state = useSyncExternalStore(subscribe, () => store.get(mint), () => SERVER_STATE);

  useEffect(() => {
    store.request(mint);
    const timer = window.setInterval(() => store.request(mint), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [store, mint]);

  const { points } = state;
  if (points.length < 2) {
    const loading = state.status === "loading";
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={`shrink-0 text-muted ${loading ? "animate-pulse opacity-40" : "opacity-25"}`}
        role="img"
        aria-label={loading ? "Loading 24 hour chart" : "24 hour chart unavailable"}
      >
        <path
          d={`M0,${height / 2} L${width},${height / 2}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
          strokeDasharray={loading ? undefined : "3 3"}
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return <SparklineChart points={points} width={width} height={height} change24hPct={change24hPct} />;
}

/** The chart itself, shared by Solana mints and Telegram TON pools. Points must be a real series. */
export function SparklineChart({ points, width = 72, height = 28, change24hPct }: { points: SparkPoint[]; width?: number; height?: number; change24hPct?: number | null }) {
  const gradientId = `spark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const values = points.map((point) => point.p);
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Floor the range at 0.5% of price so stablecoins draw flat instead of magnified noise.
  const span = Math.max(max - min, max * 0.005) || 1;
  const mid = (max + min) / 2;
  const lo = mid - span / 2;
  const pad = 2;
  const t0 = points[0]!.t;
  const tSpan = points[points.length - 1]!.t - t0 || 1;
  const coords = points.map((point, i) => {
    // Place by time so coarse fallback series (uneven spacing) keep the right shape.
    const x = (Number.isFinite(point.t) && tSpan > 0 ? (point.t - t0) / tSpan : i / (points.length - 1)) * width;
    const y = pad + (1 - (point.p - lo) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const line = coords.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  const up = sparkTrendUp(points, change24hPct);
  const color = up ? "#34d399" : "var(--color-danger)";

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0" role="img" aria-label={up ? "Up over 24 hours" : "Down over 24 hours"}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.3} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
