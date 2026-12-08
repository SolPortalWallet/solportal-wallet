// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Mainnet wallets created with "Skip for now" on the backup step. Addresses only (public), never keys
 * or words. Home shows a "Back up now" banner while the active wallet is in this list; it leaves the
 * list once the user shows the phrase and passes the word check.
 */
import { useEffect, useState } from "react";

export const BACKUP_PENDING_KEY = "solportal.mainnet.backup-pending.v1";
const BACKUP_EVENT = "solportal:backup-pending";

type Store = Pick<Storage, "getItem" | "setItem">;

export function parseBackupPending(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return [...new Set(data.filter((v): v is string => typeof v === "string" && v.length > 0))];
  } catch {
    return [];
  }
}

function local(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function write(store: Store, list: string[]): void {
  store.setItem(BACKUP_PENDING_KEY, JSON.stringify(list));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKUP_EVENT));
}

export function isBackupPending(address: string | null, store: Store | null = local()): boolean {
  if (!address || !store) return false;
  return parseBackupPending(store.getItem(BACKUP_PENDING_KEY)).includes(address);
}

/**
 * The full-screen reminder shows once per app launch. Skipping during setup counts as this launch's
 * reminder, so it first appears the next time the app is opened.
 */
let reminderShownThisLaunch = false;
export function takeLaunchReminder(): boolean {
  if (reminderShownThisLaunch) return false;
  reminderShownThisLaunch = true;
  return true;
}

export function markBackupPending(address: string, store: Store | null = local()): void {
  reminderShownThisLaunch = true;
  if (!store) return;
  const list = parseBackupPending(store.getItem(BACKUP_PENDING_KEY));
  if (!list.includes(address)) write(store, [...list, address]);
}

export function clearBackupPending(address: string, store: Store | null = local()): void {
  if (!store) return;
  const list = parseBackupPending(store.getItem(BACKUP_PENDING_KEY));
  if (list.includes(address)) write(store, list.filter((a) => a !== address));
}

/** Live: true while `address` still needs its backup. */
export function useBackupPending(address: string | null): boolean {
  const [pending, setPending] = useState(() => isBackupPending(address));
  useEffect(() => {
    const read = () => setPending(isBackupPending(address));
    read();
    window.addEventListener(BACKUP_EVENT, read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener(BACKUP_EVENT, read);
      window.removeEventListener("storage", read);
    };
  }, [address]);
  return pending;
}
