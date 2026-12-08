// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit M4 remainder: SolPortal passwords set before round 2 may be 8–11 characters, or long but
 * easy to guess. They keep working, but after a password unlock we remember (as a single flag, never
 * the password or its length) that it should be upgraded, and the Mainnet Wallet shows a
 * non-blocking prompt until the password is changed. "Later" hides it for this browser session
 * only, so it comes back next time.
 */
import { passwordNeedsUpgrade } from "../../../extension/src/shared/password-strength.ts";

/** "1" while the SolPortal password on this device should be upgraded. Safe to lose. */
export const PASSWORD_UPGRADE_KEY = "solportal.mainnet.password-upgrade.v1";
/** sessionStorage: "1" after "Later" in this browser session. */
export const PASSWORD_UPGRADE_SNOOZE_KEY = "solportal.mainnet.password-upgrade-snooze.v1";

export type FlagStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Called with the password that just unwrapped the SolPortal keyring. */
export function notePasswordUnlock(store: FlagStore, password: string): boolean {
  const weak = passwordNeedsUpgrade(password);
  try {
    if (weak) store.setItem(PASSWORD_UPGRADE_KEY, "1");
    else store.removeItem(PASSWORD_UPGRADE_KEY);
  } catch {
    /* the prompt just won't show; nothing else depends on it */
  }
  return weak;
}

/** Called after a new password that passed the strength rule was saved (change or first set). */
export function clearPasswordUpgrade(store: FlagStore, session?: FlagStore | null): void {
  try {
    store.removeItem(PASSWORD_UPGRADE_KEY);
    session?.removeItem(PASSWORD_UPGRADE_SNOOZE_KEY);
  } catch {
    /* ignore */
  }
}

export function snoozePasswordUpgrade(session: FlagStore | null): void {
  try {
    session?.setItem(PASSWORD_UPGRADE_SNOOZE_KEY, "1");
  } catch {
    /* shows again; that's fine */
  }
}

/* ---------------- "open Change password" hand-off (memory only, like mainnet-intent.ts) ---------------- */

export const CHANGE_PASSWORD_EVENT = "solportal:change-password";
let changeRequested = false;

/** Asks the Mainnet Wallet page to open its Change password form (it may mount after this). */
export function requestChangePassword(): void {
  changeRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_PASSWORD_EVENT));
}

/** Read once by the Security section on mount or on the event. */
export function takeChangePasswordRequest(): boolean {
  const r = changeRequested;
  changeRequested = false;
  return r;
}

/** True when the prompt should show: flagged and not snoozed in this session. */
export function passwordUpgradeDue(store: FlagStore, session: FlagStore | null): boolean {
  try {
    if (store.getItem(PASSWORD_UPGRADE_KEY) !== "1") return false;
    return session?.getItem(PASSWORD_UPGRADE_SNOOZE_KEY) !== "1";
  } catch {
    return false;
  }
}
