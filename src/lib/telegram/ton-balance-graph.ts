// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Pure client helpers for the Telegram TON wallet-value graph. No data is stored. */
export const BALANCE_RANGES = ["1d", "1w", "1m", "ytd"] as const;
export type BalanceRange = (typeof BALANCE_RANGES)[number];
export type BalancePoint = { t: number; v: number };
export type BalanceHistoryReply = {
  range: BalanceRange;
  status: "ok" | "empty" | "unavailable" | "too_many";
  points: BalancePoint[];
  at: number;
  priceAt: number | null;
};

export function parseBalanceHistory(json: unknown, range: BalanceRange): BalanceHistoryReply | null {
  const j = json as Record<string, unknown> | null;
  if (!j || j.range !== range || typeof j.at !== "number" || !Number.isFinite(j.at)) return null;
  if (!(["ok", "empty", "unavailable", "too_many"] as unknown[]).includes(j.status)) return null;
  if (j.priceAt !== null && (typeof j.priceAt !== "number" || !Number.isFinite(j.priceAt))) return null;
  if (!Array.isArray(j.points) || j.points.length > 1000) return null;
  const points: BalancePoint[] = [];
  for (const raw of j.points) {
    const p = raw as Record<string, unknown> | null;
    if (!p || typeof p.t !== "number" || typeof p.v !== "number" || !Number.isFinite(p.t) || !Number.isFinite(p.v) || p.v < 0) return null;
    if (points.length && p.t < points[points.length - 1]!.t) return null;
    points.push({ t: p.t, v: p.v });
  }
  if (j.status === "ok" && points.length < 2) return null;
  return { range, status: j.status as BalanceHistoryReply["status"], points, at: j.at, priceAt: j.priceAt as number | null };
}

export function formatUsd(v: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: v !== 0 && Math.abs(v) < 1 ? 4 : 2 }).format(v);
}

/** Dollar change always; percent only when the range did not start at zero. */
export function balanceChange(points: BalancePoint[]): { dollars: number; pct: number | null } | null {
  if (points.length < 2) return null;
  const first = points[0]!.v;
  const dollars = points[points.length - 1]!.v - first;
  return { dollars, pct: first > 0 ? (dollars / first) * 100 : null };
}

/** SVG coords in a 320x96 viewBox, placed by time. Flat series stay centred. */
export function graphCoords(points: BalancePoint[], width = 320, height = 96): Array<readonly [number, number]> {
  if (points.length < 2) return [];
  const values = points.map((p) => p.v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = 6;
  const t0 = points[0]!.t;
  const tSpan = points[points.length - 1]!.t - t0 || 1;
  return points.map((p) => {
    const x = ((p.t - t0) / tSpan) * width;
    const y = max === min ? height / 2 : pad + (1 - (p.v - min) / (max - min)) * (height - pad * 2);
    return [x, y] as const;
  });
}
export function graphPath(points: BalancePoint[], width = 320, height = 96): string {
  return graphCoords(points, width, height).map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}
