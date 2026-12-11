// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { SparklineChart } from "@/components/vela/sparkline";
import type { SparkPoint } from "@/lib/vela/sparklines";

/**
 * Real pool chart for a Telegram TON row, fetched only when the row nears the
 * screen. One small request per pool through a bounded queue, so each graph
 * appears the moment it lands instead of waiting for a whole 12-pool batch
 * (and a per-pool URL is reusable by the CDN). Visible rows queue first,
 * at most 6 run at once, transient misses retry after the server's delay
 * (a 429 pauses the whole queue), and public pool series are kept on the
 * phone for 15 minutes so tabs, sorts and reopening are instant. Nothing
 * about the user or wallet is stored or sent. No pool/candles = empty space.
 */
const CONCURRENT = 6;
const TTL_MS = 15 * 60_000;
const MAX_STORED = 80;
const STORE_KEY = "sp-ton-sparks-v1";
const cache = new Map<string, SparkPoint[]>();
const waiters = new Map<string, Set<(p: SparkPoint[]) => void>>();
const queue: Array<{ pool: string; tries: number }> = [];
const queued = new Set<string>();
let running = 0;
let pausedUntil = 0;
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
function pump() {
  while (running < CONCURRENT && queue.length && Date.now() >= pausedUntil) {
    const job = queue.shift()!;
    running++;
    void fetch(`/api/telegram-ton-sparklines?pools=${encodeURIComponent(job.pool)}`)
      .then(async (res) => ({ ok: res.ok, body: await res.json().catch(() => null) }))
      .catch(() => ({ ok: false, body: null }))
      .then(({ body }: { ok: boolean; body: { sparks?: Record<string, SparkPoint[]>; retryMs?: number } | null }) => {
        const points = body?.sparks?.[job.pool] ?? [];
        if (points.length >= 2) { store(job.pool, points); settle(job.pool, points); return; }
        const retryMs = body?.retryMs ?? 5_000;
        if (retryMs > 0 && job.tries < 3) {
          // Transient/cooldown, not "no data": pause the queue for a 429-length delay, then ask again.
          if (retryMs >= 20_000) pausedUntil = Date.now() + retryMs;
          setTimeout(() => { queue.unshift({ pool: job.pool, tries: job.tries + 1 }); pump(); }, retryMs);
        } else settle(job.pool, []);
      })
      .finally(() => { running--; pump(); });
  }
  if (queue.length && Date.now() < pausedUntil) setTimeout(pump, pausedUntil - Date.now() + 50);
}

export function TonSparkline({ pool, change24hPct, width = 64, height = 28 }: { pool?: string | null; change24hPct?: number | null; width?: number; height?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [points, setPoints] = useState<SparkPoint[]>(() => { loadStored(); return pool ? cache.get(pool) ?? [] : []; });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "200px" });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !pool) return;
    loadStored();
    const hit = cache.get(pool);
    if (hit) { setPoints(hit); return; }
    let live = true;
    const fn = (p: SparkPoint[]) => live && setPoints(p);
    if (!waiters.has(pool)) waiters.set(pool, new Set());
    waiters.get(pool)!.add(fn);
    if (!queued.has(pool)) { queued.add(pool); queue.push({ pool, tries: 0 }); pump(); }
    return () => { live = false; waiters.get(pool)?.delete(fn); };
  }, [near, pool]);
  return (
    <span ref={ref} className="shrink-0" style={{ width, height }} aria-hidden={points.length < 2}>
      {points.length >= 2 ? <SparklineChart points={points} width={width} height={height} change24hPct={change24hPct} /> : null}
    </span>
  );
}
