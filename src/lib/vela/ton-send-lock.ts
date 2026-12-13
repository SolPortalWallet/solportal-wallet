// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet-scoped lock for a TON send whose outcome is unknown (the broadcast may have landed).
 * Same pattern as backup-pending.ts: public, per-wallet data in localStorage on this device
 * only, behind an injectable Store so tests never touch a browser. While a wallet holds a
 * lock, the Send screen refuses to prepare or execute GRAM and USDT for that wallet; other
 * wallets are not affected. It survives remount, lock/unlock, reload and wallet switches.
 *
 * Stored, per wallet, and nothing else: { v, from, asset, seqno }. `seqno` is the wallet seqno
 * the unknown message was signed with: both execute clients refuse unless fresh state.seqno
 * equals the reviewed expectedState.seqno and then sign with state.seqno, so the reviewed
 * seqno IS the signed seqno. No seed, key, password, recipient, amount, comment, hash or
 * timestamp is stored, and nothing is sent anywhere.
 *
 * Fails CLOSED: a lock that is present but unreadable, corrupt, for another wallet, or of an
 * unknown version reads as locked (with no seqno, so no read can resolve it). A storage read
 * that throws reads as locked too. Only a seqno read past the stored seqno clears a lock
 * (ton-send-flow.ts runRefresh); there is no time-based unlock.
 */
import { tonAddressIdentity } from "./ton-parse.ts";
import type { SendAsset } from "./ton-send-rules.ts";

export const TON_SEND_LOCK_PREFIX = "solportal.ton.send-unknown.v1:";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type UnknownSendLock = { v: 1; from: string; asset: SendAsset; seqno: number };
/** `lock: null` = a lock is present but can't be trusted: locked, and no read can resolve it. */
export type SendLockRead = { locked: false } | { locked: true; lock: UnknownSendLock | null };

export type SendLocks = {
  read: (from: string) => SendLockRead;
  set: (lock: { from: string; asset: SendAsset; seqno: number }) => void;
  /** Returns true only when the lock now reads as gone (a refused removal stays locked). */
  clear: (from: string) => boolean;
};

function local(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function parseSendLock(raw: string, id: string): UnknownSendLock | null {
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return null; }
  if (!d || typeof d !== "object") return null;
  const r = d as Record<string, unknown>;
  if (r.v !== 1 || typeof r.from !== "string" || tonAddressIdentity(r.from) !== id) return null;
  if (r.asset !== "GRAM" && r.asset !== "USDT") return null;
  if (typeof r.seqno !== "number" || !Number.isSafeInteger(r.seqno) || r.seqno < 0) return null;
  return { v: 1, from: r.from, asset: r.asset, seqno: r.seqno };
}

/**
 * One lock book per app (the screen uses tonSendLocks below). `getStore` is read on every
 * call; a session mirror keeps a lock this session wrote even if storage refused the write
 * (private mode), so it still holds across remounts and wallet switches until reload.
 */
export function createSendLocks(getStore: () => Store | null = local): SendLocks {
  const session = new Map<string, UnknownSendLock>();
  const read = (from: string): SendLockRead => {
    const id = tonAddressIdentity(from);
    if (!id) return { locked: true, lock: null };
    const mirrored = session.get(id);
    if (mirrored) return { locked: true, lock: mirrored };
    const store = getStore();
    if (!store) return { locked: false };
    let raw: string | null;
    try { raw = store.getItem(TON_SEND_LOCK_PREFIX + id); } catch { return { locked: true, lock: null }; }
    if (raw === null) return { locked: false };
    return { locked: true, lock: parseSendLock(raw, id) };
  };
  return {
    read,
    set({ from, asset, seqno }) {
      const id = tonAddressIdentity(from);
      if (!id) return;
      const lock: UnknownSendLock = { v: 1, from, asset, seqno };
      session.set(id, lock);
      try { getStore()?.setItem(TON_SEND_LOCK_PREFIX + id, JSON.stringify(lock)); } catch { /* the session mirror still holds it */ }
    },
    clear(from) {
      const id = tonAddressIdentity(from);
      if (!id) return false;
      session.delete(id);
      try { getStore()?.removeItem(TON_SEND_LOCK_PREFIX + id); } catch { /* still present: it reads as locked again */ }
      return read(from).locked === false;
    },
  };
}

export const tonSendLocks: SendLocks = createSendLocks();
