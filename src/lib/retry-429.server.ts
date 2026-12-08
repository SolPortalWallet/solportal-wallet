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
