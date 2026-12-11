// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { SparklineChart } from "@/components/vela/sparkline";
import type { SparkPoint } from "@/lib/vela/sparklines";

/**
 * Real pool chart for a Telegram TON row, fetched only when the row nears the
 * screen. Rows that become visible together share one request of at most 12
 * pools, so a 60-row Market never fires 60 upstream calls on load; scrolling
 * asks for the next rows. In-memory cache only, nothing persisted or tracked.
 * No pool or no candles = an empty space, never a made-up line.
 */
const BATCH = 12;
const cache = new Map<string, SparkPoint[]>();
const waiters = new Map<string, Set<(p: SparkPoint[]) => void>>();
const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  const pools = [...queued].slice(0, BATCH);
  pools.forEach((p) => queued.delete(p));
  if (queued.size) timer = setTimeout(flush, 250);
  if (!pools.length) return;
  void fetch(`/api/telegram-ton-sparklines?pools=${pools.map(encodeURIComponent).join(",")}`)
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null)
    .then((body: { sparks?: Record<string, SparkPoint[]> } | null) => {
      for (const pool of pools) {
        const points = body?.sparks?.[pool] ?? [];
        if (points.length >= 2) cache.set(pool, points);
        waiters.get(pool)?.forEach((fn) => fn(points));
        waiters.delete(pool);
      }
    });
}

export function TonSparkline({ pool, change24hPct, width = 64, height = 28 }: { pool?: string | null; change24hPct?: number | null; width?: number; height?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [points, setPoints] = useState<SparkPoint[]>(() => (pool ? cache.get(pool) ?? [] : []));
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "300px" });
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !pool) return;
    const hit = cache.get(pool);
    if (hit) { setPoints(hit); return; }
    let live = true;
    const fn = (p: SparkPoint[]) => live && setPoints(p);
    if (!waiters.has(pool)) waiters.set(pool, new Set());
    waiters.get(pool)!.add(fn);
    queued.add(pool);
    timer ??= setTimeout(flush, 80);
    return () => { live = false; waiters.get(pool)?.delete(fn); };
  }, [near, pool]);
  return (
    <span ref={ref} className="shrink-0" style={{ width, height }} aria-hidden={points.length < 2}>
      {points.length >= 2 ? <SparklineChart points={points} width={width} height={height} change24hPct={change24hPct} /> : null}
    </span>
  );
}
