// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Client-side store for 24h sparklines, shared by every mini chart on screen.
 *
 * Charts ask for a mint; asks made within a few milliseconds of each other are batched into
 * /api/sparklines requests of up to SPARK_BATCH_SIZE mints, at most two requests at a time, retried
 * with backoff when they fail. Series are kept in memory and in localStorage for SPARK_TTL_MS, so a
 * reload or a tab switch draws straight from cache. A mint with no series is marked "missing" and
 * asked again after SPARK_MISS_TTL_MS.
 */
import {
  SPARK_BATCH_SIZE,
  SPARK_MISS_TTL_MS,
  SPARK_TTL_MS,
  backoffDelay,
  chunk,
  type SparkPoint,
} from "@/lib/vela/sparklines";

export type SparkStatus = "loading" | "ready" | "missing";
export type SparkState = { status: SparkStatus; points: SparkPoint[] };

type Entry = { at: number; points: SparkPoint[] };
type StorageLike = Pick<Storage, "getItem" | "setItem">;

export type SparkStoreDeps = {
  /** Fetch one batch; mint -> series, optionally with retryMs when blanks were transient upstream. */
  fetchBatch: (mints: string[]) => Promise<{ sparks: Record<string, SparkPoint[]>; retryMs?: number }>;
  storage?: StorageLike | null;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  batchDelayMs?: number;
  maxConcurrent?: number;
  maxAttempts?: number;
};

// v2: v1 could hold synthetic lines built from % changes; a new key purges them instead of redrawing them.
export const SPARK_STORAGE_KEY = "solportal:sparks:v2";
const MAX_STORED = 150;
const EMPTY: SparkState = { status: "loading", points: [] };

export function createSparkStore(deps: SparkStoreDeps) {
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const batchDelayMs = deps.batchDelayMs ?? 25;
  const maxConcurrent = deps.maxConcurrent ?? 2;
  const maxAttempts = deps.maxAttempts ?? 3;

  const entries = new Map<string, Entry>();
  const misses = new Map<string, number>();
  const states = new Map<string, SparkState>();
  const listeners = new Map<string, Set<() => void>>();
  const queued = new Set<string>();
  const inflight = new Set<string>();
  const jobs: Array<() => void> = [];
  let active = 0;
  let flushScheduled = false;
  let hydrated = false;

  function hydrate() {
    if (hydrated) return;
    hydrated = true;
    try {
      const raw = deps.storage?.getItem(SPARK_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, Entry>) : null;
      const t = now();
      for (const [mint, entry] of Object.entries(parsed ?? {})) {
        if (entry && Array.isArray(entry.points) && entry.points.length >= 2 && t - entry.at < SPARK_TTL_MS) {
          entries.set(mint, entry);
          states.set(mint, { status: "ready", points: entry.points });
        }
      }
    } catch {
      // unreadable storage: start empty
    }
  }

  function persist() {
    if (!deps.storage) return;
    try {
      const t = now();
      const fresh = [...entries.entries()].filter(([, entry]) => t - entry.at < SPARK_TTL_MS).slice(-MAX_STORED);
      deps.storage.setItem(SPARK_STORAGE_KEY, JSON.stringify(Object.fromEntries(fresh)));
    } catch {
      // quota or private mode: memory cache still works
    }
  }

  function emit(mint: string, state: SparkState) {
    states.set(mint, state);
    listeners.get(mint)?.forEach((fn) => fn());
  }

  function needsFetch(mint: string): boolean {
    const t = now();
    const entry = entries.get(mint);
    if (entry && t - entry.at < SPARK_TTL_MS) return false;
    const missAt = misses.get(mint);
    if (missAt !== undefined && t - missAt < SPARK_MISS_TTL_MS) return false;
    return !queued.has(mint) && !inflight.has(mint);
  }

  function pump() {
    while (active < maxConcurrent && jobs.length) {
      active += 1;
      jobs.shift()!();
    }
  }

  function runBatch(mints: string[], attempt: number, transientTries = 0) {
    jobs.push(() => {
      deps
        .fetchBatch(mints)
        .then(
          (answer) => {
            const found = answer.sparks;
            const retryMs = Number.isFinite(answer.retryMs) ? Math.min(5 * 60_000, Math.max(0, answer.retryMs ?? 0)) : 0;
            const t = now();
            const blank: string[] = [];
            for (const mint of mints) {
              const points = found[mint];
              if (points && points.length >= 2) {
                inflight.delete(mint);
                entries.set(mint, { at: t, points });
                misses.delete(mint);
                emit(mint, { status: "ready", points });
              } else blank.push(mint);
            }
            // Transient blanks (429 cooldown, budget, timeout) are asked
            // again on their own — the 2026-12-14 phone blanks were real
            // candles nobody re-asked for. Only a settled answer is a miss.
            if (retryMs > 0 && blank.length && transientTries < 5) {
              schedule(() => runBatch(blank, 0, transientTries + 1), retryMs);
            } else {
              for (const mint of blank) {
                inflight.delete(mint);
                misses.set(mint, t);
                const stale = entries.get(mint)?.points;
                emit(mint, stale?.length ? { status: "ready", points: stale } : { status: "missing", points: [] });
              }
            }
            persist();
          },
          () => {
            if (attempt + 1 < maxAttempts) {
              schedule(() => runBatch(mints, attempt + 1), backoffDelay(attempt, null, 1_000, 8_000));
              return;
            }
            const t = now();
            for (const mint of mints) {
              inflight.delete(mint);
              misses.set(mint, t);
              const stale = entries.get(mint)?.points;
              emit(mint, stale?.length ? { status: "ready", points: stale } : { status: "missing", points: [] });
            }
          },
        )
        .finally(() => {
          active -= 1;
          pump();
        });
    });
    pump();
  }

  function flush() {
    flushScheduled = false;
    const mints = [...queued];
    queued.clear();
    for (const mint of mints) inflight.add(mint);
    for (const group of chunk(mints, SPARK_BATCH_SIZE)) runBatch(group, 0);
  }

  return {
    /** Current state for a mint (from memory or localStorage). */
    get(mint: string): SparkState {
      hydrate();
      return states.get(mint) ?? EMPTY;
    },
    /** Ask for a mint's series; no-op while it is fresh, queued, in flight, or recently missing. */
    request(mint: string): void {
      hydrate();
      if (!mint || !needsFetch(mint)) return;
      queued.add(mint);
      if (!states.has(mint)) states.set(mint, EMPTY);
      if (!flushScheduled) {
        flushScheduled = true;
        schedule(flush, batchDelayMs);
      }
    },
    subscribe(mint: string, fn: () => void): () => void {
      let set = listeners.get(mint);
      if (!set) listeners.set(mint, (set = new Set()));
      set.add(fn);
      return () => {
        set!.delete(fn);
        if (!set!.size) listeners.delete(mint);
      };
    },
  };
}

export type SparkStore = ReturnType<typeof createSparkStore>;

let shared: SparkStore | null = null;

/** The app-wide store, backed by /api/sparklines and localStorage. */
export function sparkStore(): SparkStore {
  if (shared) return shared;
  let storage: StorageLike | null = null;
  try {
    storage = typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    storage = null;
  }
  shared = createSparkStore({
    storage,
    fetchBatch: async (mints) => {
      const res = await fetch(`/api/sparklines?mints=${encodeURIComponent(mints.join(","))}`);
      if (!res.ok) throw new Error(`sparklines ${res.status}`);
      const body = (await res.json()) as { sparks?: Record<string, SparkPoint[]>; retryMs?: number };
      return { sparks: body.sparks ?? {}, retryMs: body.retryMs ?? 0 };
    },
  });
  return shared;
}
