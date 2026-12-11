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
  /**
   * Present only on a 1d ok/empty answer the server PROVED is a new wallet:
   * no on-chain TON or official-USDT activity at all, or the first of either
   * less than 7 days ago. Absent means older or unproven, never "probably
   * new" — those wallets keep real per-range fetches.
   */
  newWallet?: true;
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
  // The new-wallet proof only ever rides a successful day answer.
  if (j.newWallet !== undefined && (j.newWallet !== true || range !== "1d" || (j.status !== "ok" && j.status !== "empty"))) return null;
  return {
    range, status: j.status as BalanceHistoryReply["status"], points, at: j.at, priceAt: j.priceAt as number | null,
    ...(j.newWallet === true ? { newWallet: true as const } : {}),
  };
}

/**
 * Hard ceiling on one history request, from the moment the fetch starts. The
 * server works inside a 24 s budget and its function gets 30 s, so anything
 * still unanswered past this is a stalled connection, not slow data — the
 * phone sat on "Loading chart…" over a minute (2026-12-11) because this
 * fetch had no timeout at all. Past it the card says unavailable and offers
 * a retry; loading is never endless.
 */
export const BALANCE_HISTORY_TIMEOUT_MS = 32_000;

/** One history fetch: the parsed reply, or null on timeout, non-OK, bad body or network error. */
export async function fetchBalanceHistory(
  address: string,
  range: BalanceRange,
  opts: { fetch?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BalanceHistoryReply | null> {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  if (opts.signal?.aborted) return null;
  opts.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, opts.timeoutMs ?? BALANCE_HISTORY_TIMEOUT_MS);
  try {
    const res = await (opts.fetch ?? fetch)(
      `/api/ton-balance-history?address=${encodeURIComponent(address)}&range=${range}`,
      { cache: "no-store", signal: ctrl.signal },
    );
    return res.ok ? parseBalanceHistory(await res.json().catch(() => null), range) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", abort);
  }
}

export type BalanceGraphPlan = {
  /** Answer to draw, if one is already in component state. */
  reply: BalanceHistoryReply | undefined;
  /** Range the drawn series actually covers; wording and scrub labels use this, never the pill tapped. */
  shownRange: BalanceRange;
  /** The one range to fetch now, or null when state already answers this pill. */
  fetchRange: BalanceRange | null;
  /** This pill's own fetch already failed under this refresh. */
  failed: boolean;
};

/**
 * Which answer a pill shows and what (if anything) to fetch, given only the
 * component-state answers for this wallet and refresh.
 *
 * The day is always fetched first, even if another pill is tapped while it
 * loads: the day answer carries the server's new-wallet proof, and a proven
 * new wallet (no on-chain history, or first activity under a week ago) shows
 * that one real day series under every pill with no further upstream calls —
 * repeat 1W/1M/YTD fetches for a wallet with nothing older to show were
 * exactly what ran into Toncenter rate limiting on the phone. The change
 * line stays honest because `shownRange` stays "1d": a day change is never
 * relabelled past month or year to date.
 *
 * Older or unproven wallets keep real per-range data, and a range already
 * loaded (or failed) under this refresh is never refetched by tapping back
 * to it. Refresh changes the key, so it always starts over from the day. A
 * day that failed or answered unavailable/too_many proves nothing, so other
 * pills may still try their own real fetch.
 */
export function balanceGraphPlan(
  cache: Record<string, BalanceHistoryReply | undefined>,
  failed: Record<string, boolean | undefined>,
  address: string,
  refreshKey: string,
  range: BalanceRange,
): BalanceGraphPlan {
  const key = (r: BalanceRange) => `${address}|${refreshKey}|${r}`;
  const day = cache[key("1d")];
  if (day?.newWallet) return { reply: day, shownRange: "1d", fetchRange: null, failed: false };
  if (range !== "1d" && !day && !failed[key("1d")]) return { reply: undefined, shownRange: range, fetchRange: "1d", failed: false };
  const reply = cache[key(range)];
  if (reply) return { reply, shownRange: range, fetchRange: null, failed: false };
  if (failed[key(range)]) return { reply: undefined, shownRange: range, fetchRange: null, failed: true };
  return { reply: undefined, shownRange: range, fetchRange: range, failed: false };
}

/** Same digits as the Solana card's USD (lib/vela/format.ts), kept local so this stays pure. */
export function formatUsd(v: number): string {
  const abs = Math.abs(v);
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: abs > 0 && abs < 0.01 ? 4 : 2,
  });
}

/** Solana card wording (use-portfolio-history.ts), with year to date for our YTD range. */
export const BALANCE_RANGE_WORD: Record<BalanceRange, string> = {
  "1d": "today",
  "1w": "past week",
  "1m": "past month",
  ytd: "year to date",
};

/**
 * Change line for the balance card ("−$0.03 (−7.45%) today"), mirroring the Solana card.
 * Percent only when the range did not start at zero; flat (or too small to show a cent)
 * is a plain neutral "$0.00 today", never a made-up percent. `up: null` = neutral.
 */
export function describeBalanceChange(points: BalancePoint[], range: BalanceRange): { text: string; up: boolean | null } | null {
  const change = balanceChange(points);
  if (!change) return null;
  const dollars = formatUsd(Math.abs(change.dollars));
  if (dollars === "$0.00") return { text: `$0.00 ${BALANCE_RANGE_WORD[range]}`, up: null };
  const up = change.dollars > 0;
  const sign = up ? "+" : "−";
  const pct = change.pct === null ? "" : ` (${sign}${Math.abs(change.pct).toFixed(2)}%)`;
  return { text: `${sign}${dollars}${pct} ${BALANCE_RANGE_WORD[range]}`, up };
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
