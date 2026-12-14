// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wrong-password pause for the extension unlock (audit M21), same policy as the web app's guard
 * (mainnet-keyring.ts): 5 wrong passwords in a row pause password tries for a minute, then tries
 * resume. A legitimate user is delayed, never locked out. Pure state transitions over counts and
 * a timestamp only (never a password or key), so the background can persist it in
 * chrome.storage.local and tests can run it without Chrome. Honest limit: someone who can clear
 * the extension's storage or copy the ciphertext can clear the count too; PBKDF2-SHA256 600k is
 * what slows offline guessing.
 */
export const UNLOCK_MAX_TRIES = 5;
export const UNLOCK_LOCKOUT_MS = 60_000;

export type UnlockGuardState = { fails: number; lockedUntil: number };

/** Whatever was stored, as a sane state (missing or damaged counts as no fails). */
export function parseUnlockGuard(raw: unknown): UnlockGuardState {
  if (!raw || typeof raw !== "object") return { fails: 0, lockedUntil: 0 };
  const g = raw as Partial<UnlockGuardState>;
  return {
    fails: Number.isFinite(g.fails) ? Math.max(0, Math.floor(g.fails as number)) : 0,
    lockedUntil: Number.isFinite(g.lockedUntil) ? (g.lockedUntil as number) : 0,
  };
}

/** Milliseconds left on the pause (0 when tries are allowed). A clock moved back shortens it to the max. */
export function unlockLockRemaining(state: UnlockGuardState, now: number): number {
  if (state.lockedUntil <= now) return 0;
  return Math.min(state.lockedUntil - now, UNLOCK_LOCKOUT_MS);
}

/**
 * One password check at a time, in arrival order. Without this, checks started together
 * (double tap, popup + approval window, two unlock cards) all read the same guard state,
 * so more than five passwords can be tried before the pause is written and a late failure
 * can overwrite a fresh pause. A failed attempt never blocks the ones queued behind it.
 */
export function createPasswordAttemptQueue(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

/** The state after one wrong password: counted, or paused for a minute on the last try. */
export function unlockGuardAfterFail(state: UnlockGuardState, now: number): UnlockGuardState {
  // Monotonic: a pause that is still running is never shortened or erased by a late failure.
  if (state.lockedUntil > now) return state;
  const fails = (state.lockedUntil > 0 ? 0 : state.fails) + 1;
  return fails >= UNLOCK_MAX_TRIES ? { fails: 0, lockedUntil: now + UNLOCK_LOCKOUT_MS } : { fails, lockedUntil: 0 };
}

export function unlockLockedMessage(retryInMs: number): string {
  return `Too many wrong passwords. Try again in ${Math.max(1, Math.ceil(retryInMs / 1000))} seconds.`;
}
