// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { SparklineChart } from "@/components/vela/sparkline";
import type { SparkPoint } from "@/lib/vela/sparklines";
import { chartRetryDelay, cleanCoinCandles, marketSpark24h } from "@/lib/telegram/coin-chart";

/**
 * Real pool chart for a Telegram TON row, fetched only when the row nears the
 * screen. One small request per pool through a bounded queue, so each graph
 * appears the moment it lands instead of waiting for a whole 12-pool batch
 * (and a per-pool URL is reusable by the CDN). Visible rows queue first,
 * at most 6 run at once, transient misses retry after the server's delay
 * (a 429 pauses the whole queue), and public pool series are kept on the
 * phone for 60 minutes so tabs, sorts and reopening are instant. Nothing
 * about the user or wallet is stored or sent. No pool/candles = empty space.
 *
 * Round 2: the feed itself carries every already-cached graph (seeded here
 * before rows render), and loading the feed on Home prewarms its pools in
 * feed order in the background, so Market is mostly ready by the tap.
 * Visible rows always jump the background queue; one pool's 429/budget wait
 * no longer pauses the whole queue (that blocked CDN-cached graphs too).
 */
const CONCURRENT = 6;
const TTL_MS = 60 * 60_000;
const MAX_STORED = 160;
const STORE_KEY = "sp-ton-sparks-v1";
const cache = new Map<string, SparkPoint[]>();
const waiters = new Map<string, Set<(p: SparkPoint[]) => void>>();
type Job = { pool: string; tries: number };
const visibleQueue: Job[] = [];
const warmQueue: Job[] = [];
const queued = new Set<string>();
let running = 0;
let loaded = false;

function loadStored() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, { at: number; points: SparkPoint[] }>;
    for (const [pool, v] of Object.entries(raw)) if (Date.now() - v.at < TTL_MS && v.points?.length >= 2) cache.set(pool, v.points);
  } catch { /* private mode etc: memory cache still works */ }
}
function store(pool: string, points: SparkPoint[]) {
  cache.set(pool, points);
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, { at: number; points: SparkPoint[] }>;
    raw[pool] = { at: Date.now(), points };
    const keep = Object.entries(raw).filter(([, v]) => Date.now() - v.at < TTL_MS).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_STORED);
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch { /* ignore */ }
}
function settle(pool: string, points: SparkPoint[]) {
  queued.delete(pool);
  waiters.get(pool)?.forEach((fn) => fn(points));
  waiters.delete(pool);
}
function enqueue(pool: string, visible: boolean) {
  loadStored();
  if (cache.has(pool)) return;
  if (queued.has(pool)) {
    if (visible) { const i = warmQueue.findIndex((j) => j.pool === pool); if (i >= 0) visibleQueue.push(warmQueue.splice(i, 1)[0]!); }
    return;
  }
  queued.add(pool); (visible ? visibleQueue : warmQueue).push({ pool, tries: 0 }); pump();
}
/** Graphs the feed already had cached: render them with no request at all. */
export function seedTonSparks(sparks: Record<string, SparkPoint[]> | undefined) {
  if (!sparks) return; loadStored();
  for (const [pool, points] of Object.entries(sparks)) if (points?.length >= 2 && !cache.has(pool)) { store(pool, points); settle(pool, points); }
}
/** Background-warm a feed's pools in feed order; visible rows jump ahead, cached pools are skipped. */
export function prewarmTonSparks(pools: readonly (string | null | undefined)[]) {
  for (const pool of pools) if (pool) enqueue(pool, false);
}
function pump() {
  while (running < CONCURRENT && (visibleQueue.length || warmQueue.length)) {
    const job = (visibleQueue.length ? visibleQueue : warmQueue).shift()!;
    if (cache.has(job.pool)) { settle(job.pool, cache.get(job.pool)!); continue; }
    running++;
    void fetch(`/api/telegram-ton-sparklines?pools=${encodeURIComponent(job.pool)}`)
      .then(async (res) => ({ ok: res.ok, body: await res.json().catch(() => null) }))
      .catch(() => ({ ok: false, body: null }))
      .then(({ body }: { ok: boolean; body: { sparks?: Record<string, SparkPoint[]>; retryMs?: number } | null }) => {
        const points = body?.sparks?.[job.pool] ?? [];
        if (points.length >= 2) { store(job.pool, points); settle(job.pool, points); return; }
        const retryMs = body?.retryMs ?? 5_000;
        if (retryMs > 0 && job.tries < 5) {
          // Transient/budget/cooldown, not "no data": this pool waits, the rest keep loading.
          setTimeout(() => { if (!cache.has(job.pool)) { warmQueue.unshift({ pool: job.pool, tries: job.tries + 1 }); pump(); } }, retryMs);
        } else settle(job.pool, []);
      })
      .finally(() => { running--; pump(); });
  }
}

/** One pool's real series through the shared queue/cache. `settled` is true once the queue answered (points or an honest empty), so a big chart can say loading vs unavailable instead of spinning or faking a line. */
function useTonSpark(pool: string | null | undefined, active: boolean): { points: SparkPoint[]; settled: boolean } {
  const [state, setState] = useState<{ pool: string | null; points: SparkPoint[]; settled: boolean }>(() => {
    loadStored();
    const hit = pool ? cache.get(pool) : undefined;
    return { pool: pool ?? null, points: hit ?? [], settled: Boolean(hit) || !pool };
  });
  useEffect(() => {
    if (!active) return;
    loadStored();
    if (!pool) { setState({ pool: null, points: [], settled: true }); return; }
    const hit = cache.get(pool);
    if (hit) { setState({ pool, points: hit, settled: true }); return; }
    setState((prev) => (prev.pool === pool ? prev : { pool, points: [], settled: false }));
    let live = true;
    const fn = (points: SparkPoint[]) => live && setState({ pool, points, settled: true });
    if (!waiters.has(pool)) waiters.set(pool, new Set());
    waiters.get(pool)!.add(fn);
    enqueue(pool, true);
    return () => { live = false; waiters.get(pool)?.delete(fn); };
  }, [active, pool]);
  return state.pool === (pool ?? null) ? state : { points: [], settled: !pool };
}

export function TonSparkline({ pool, change24hPct, width = 64, height = 28 }: { pool?: string | null; change24hPct?: number | null; width?: number; height?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const { points } = useTonSpark(pool, near);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "200px" });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return (
    <span ref={ref} className="shrink-0" style={{ width, height }} aria-hidden={points.length < 2}>
      {points.length >= 2 ? <SparklineChart points={points} width={width} height={height} change24hPct={change24hPct} /> : null}
    </span>
  );
}


/**
 * Native GRAM's Market graph and 24h (Joe, 2026-12-13: GRAM should have a
 * graph too). GRAM has no pool row of its own, so this reuses the coin
 * screen's exact cached route — local "gram" id, 15m, the pinned DeDust
 * GRAM/USDT pool's quote-token candles decided server-side (#255), same
 * shared upstream budget, per-IP limit and 429 hard stop. One shared
 * in-flight request and a five-minute phone cache across Home and the
 * Market tab, at most two bounded retries honouring the server's delay,
 * so it can never become a rate storm. A server-flagged stale chart,
 * an old/sparse series or any failure is no line and an honest dash
 * (marketSpark24h); USDT's roughly-$1 base series is never asked for.
 */
export type GramMarketSpark = { points: SparkPoint[]; change24hPct: number | null };
const GRAM_SPARK_NONE: GramMarketSpark = { points: [], change24hPct: null };
let gramSparkCache: { at: number; value: GramMarketSpark } | null = null;
let gramSparkInflight: Promise<GramMarketSpark> | null = null;

function loadGramMarketSpark(): Promise<GramMarketSpark> {
  if (gramSparkCache && Date.now() - gramSparkCache.at < 5 * 60_000) return Promise.resolve(gramSparkCache.value);
  if (gramSparkInflight) return gramSparkInflight;
  const attempt = async (retries: number): Promise<GramMarketSpark> => {
    const body = await fetch("/api/telegram-ton-sparklines?coin=gram&tf=15m")
      .then((r) => r.json().catch(() => null))
      .catch(() => null) as { candles?: unknown; retryMs?: number; stale?: unknown } | null;
    if (body?.stale === true) return GRAM_SPARK_NONE; // a row cannot label an old chart
    const value = marketSpark24h(cleanCoinCandles(body?.candles), Date.now());
    if (value.points.length >= 2) { gramSparkCache = { at: Date.now(), value }; return value; }
    const delay = chartRetryDelay(body ? body.retryMs : 5_000, retries);
    if (delay === null) return GRAM_SPARK_NONE;
    await new Promise((resolve) => setTimeout(resolve, delay));
    return attempt(retries + 1);
  };
  gramSparkInflight = attempt(0).catch(() => GRAM_SPARK_NONE).finally(() => { gramSparkInflight = null; });
  return gramSparkInflight;
}

export function useGramMarketSpark(enabled: boolean): GramMarketSpark {
  const [value, setValue] = useState<GramMarketSpark>(() =>
    gramSparkCache && Date.now() - gramSparkCache.at < 5 * 60_000 ? gramSparkCache.value : GRAM_SPARK_NONE);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadGramMarketSpark().then((next) => { if (live) setValue(next); });
    return () => { live = false; };
  }, [enabled]);
  return value;
}

export function GramSparkline({ spark, width = 64, height = 28 }: { spark: GramMarketSpark; width?: number; height?: number }) {
  return (
    <span className="shrink-0" style={{ width, height }} aria-hidden={spark.points.length < 2}>
      {spark.points.length >= 2 ? <SparklineChart points={spark.points} width={width} height={height} change24hPct={spark.change24hPct} /> : null}
    </span>
  );
}
