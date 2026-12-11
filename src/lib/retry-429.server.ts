// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Retry a transient upstream 429 with a short backoff.
 *
 * Helius's free plan allows ~10 requests/second: a burst (Home load) trips 429 even with
 * credits to spare (327K of 1M used at the time this was added). A 429 is transient, so the
 * call is retried a few times instead of failing. Only 429 is retried: anything else (400,
 * 500, timeout) fails fast, and callers never use this for writes.
 */

/** Total attempts, including the first. */
export const RETRY_429_ATTEMPTS = 3;
/** Wait before attempt 2, then before attempt 3. */
export const RETRY_429_BACKOFF_MS = [250, 500] as const;

export const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Run `attempt`, retrying while it answers 429, up to RETRY_429_ATTEMPTS total tries. */
export async function with429Retry<T extends { status: number }>(
  attempt: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = sleepMs,
): Promise<T> {
  let res = await attempt();
  for (let i = 1; res.status === 429 && i < RETRY_429_ATTEMPTS; i++) {
    await sleep(RETRY_429_BACKOFF_MS[i - 1] ?? 500);
    res = await attempt();
  }
  return res;
}

/**
 * Bounded retry for read-only upstream GETs: 429, 5xx and network/timeout throws only.
 * Other 4xx fails fast. A Retry-After longer than 3 s is respected by not retrying at
 * all, rather than hammering an upstream that asked for a longer wait. Never use for
 * writes or broadcasts: an unknown write outcome must not be resent.
 */
export async function withTransientRetry<T extends { status: number; headers?: Headers }>(
  attempt: () => Promise<T>,
  opts: { attempts?: number; backoffMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const backoff = opts.backoffMs ?? [600, 1_600];
  const sleep = opts.sleep ?? sleepMs;
  let lastError: unknown;
  let lastTransient: T | undefined;
  for (let i = 0; i < attempts; i++) {
    if (i) await sleep(backoff[i - 1] ?? backoff[backoff.length - 1] ?? 1_000);
    let res: T;
    try { res = await attempt(); } catch (e) { lastError = e; continue; }
    if (res.status !== 429 && res.status < 500) return res;
    lastTransient = res;
    if (i === attempts - 1) return res;
    const ra = Number(res.headers?.get("retry-after"));
    if (Number.isFinite(ra) && ra > 3) return res;
    if (Number.isFinite(ra) && ra > 0) await sleep(Math.min(ra * 1_000, 3_000));
  }
  if (lastTransient) return lastTransient;
  throw lastError;
}
