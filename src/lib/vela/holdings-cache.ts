// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * One in-memory holdings snapshot per address, shared by every screen.
 *
 * Phone check 2026-12-14: Home showed exact balances and Market Trending
 * showed a dash on every row a minute later. Each screen made its own fresh
 * RPC read, so Market started from nothing and a slow, rate-limited or
 * failed re-read left dashes where Home had already proved the wallet.
 * Screens now reuse a recent proven snapshot for the SAME address and share
 * one in-flight read; an explicit refresh still re-reads. Nothing is
 * persisted, a different address never sees another wallet's snapshot, and
 * a failed read is never cached as an answer.
 */
export const HOLDINGS_CACHE_MS = 45_000;

export function createHoldingsCache<T>(now: () => number = Date.now) {
  const entries = new Map<string, { at: number; value: T }>();
  const inflight = new Map<string, Promise<T>>();
  return {
    /** Recent proven snapshot for this exact address, or null. */
    fresh(address: string): T | null {
      const hit = entries.get(address);
      return hit && now() - hit.at < HOLDINGS_CACHE_MS ? hit.value : null;
    },
    /** Cached or shared in-flight read; `force` always re-reads (explicit refresh). */
    async load(address: string, read: () => Promise<T>, force = false): Promise<T> {
      if (!force) {
        const hit = this.fresh(address);
        if (hit !== null) return hit;
        const pending = inflight.get(address);
        if (pending) return pending;
      }
      const job = read().then((value) => {
        entries.set(address, { at: now(), value });
        return value;
      });
      inflight.set(address, job);
      void job.catch(() => {}).finally(() => {
        if (inflight.get(address) === job) inflight.delete(address);
      });
      return job;
    },
  };
}
