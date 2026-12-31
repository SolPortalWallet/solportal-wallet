// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet-scoped lock for a TON send that was (or is about to be) broadcast and is not yet
 * resolved. Same pattern as backup-pending.ts: public, per-wallet data in localStorage on this
 * device only, behind an injectable Store so tests never touch a browser. While a wallet holds
 * a lock, the Send screen refuses to prepare or execute TON sends for that wallet; other
 * wallets are not affected. It survives remount, lock/unlock, reload and wallet switches.
 *
 * The Send screen writes it BEFORE the one broadcast (execute clients' beforeBroadcast hook),
 * so a reload mid-broadcast still finds it, and clears it only on a resolved outcome
 * (ton-send-flow.ts runSend) or an authoritative read (runRefresh, sendLockResolved below).
 *
 * Stored, per wallet, and nothing else:
 *   v2: { v: 2, from, asset, seqno, validUntil } — seqno and validUntil exactly as signed.
 *   v1: { v: 1, from, asset, seqno } — written by #235 (and still as a fallback when an
 *       execute client reports unknown without having called the hook). A v1 lock has no
 *       validUntil, so it is resolved by a seqno advance only, never by expiry.
 * The storage key keeps its "v1:" prefix so locks written by #235 are still found.
 * No seed, key, password, recipient, amount, comment, hash or device timestamp is stored, and
 * nothing is sent anywhere.
 *
 * Fails CLOSED: a lock that is present but unreadable, corrupt, for another wallet, or of an
 * unknown version reads as locked with `lock: null`, which no read can resolve; only the
 * Send screen's explicit recovery (activity check + duplicate-send acknowledgment) clears it.
 * A storage read that throws reads as locked too. The device clock is never used to unlock:
 * an execute client's `expired` outcome (device-clock based) keeps the lock too, and only chain
 * proof (sendLockResolved: a seqno advance, or two agreeing expiry reads) clears it.
 */
import { tonAddressIdentity } from "./ton-parse.ts";
import { SEND_ASSETS, type SendAsset } from "./ton-send-rules.ts";

export const TON_SEND_LOCK_PREFIX = "solportal.ton.send-unknown.v1:";
/** Chain seconds past validUntil before an unchanged seqno proves the message can no longer land (same grace as tonConfirmation). */
export const TON_LOCK_EXPIRY_GRACE_SECONDS = 30;
/** Gap between the two state reads an expiry unlock needs (runRefresh), so they are separate upstream reads. */
export const TON_LOCK_EXPIRY_RECHECK_MS = 3_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type UnknownSendLock =
  | { v: 1; from: string; asset: SendAsset; seqno: number }
  | { v: 2; from: string; asset: SendAsset; seqno: number; validUntil: number };
/** `lock: null` = a lock is present but can't be trusted: locked, and no read can resolve it. */
export type SendLockRead = { locked: false } | { locked: true; lock: UnknownSendLock | null };

export type SendLocks = {
  read: (from: string) => SendLockRead;
  /**
   * Writes the lock (v2 with validUntil, v1 without). Always held for this session; returns
   * true only when storage accepted it and it reads back exactly — the pre-broadcast write
   * requires true and aborts the send otherwise.
   */
  set: (lock: { from: string; asset: SendAsset; seqno: number; validUntil?: number }) => boolean;
  /** Returns true only when the lock now reads as gone (a refused removal stays locked). */
  clear: (from: string) => boolean;
  /**
   * Refresh's compare-and-delete: removes the lock only if the record is still EXACTLY
   * `proven` (v, from, asset, seqno, validUntil), read from storage itself (not the session
   * mirror) in the same synchronous step as the removal. See createSendLocks for the cases.
   */
  clearIfSame: (from: string, proven: UnknownSendLock) => ClearIfSame;
};

/**
 * clearIfSame outcome. Only "cleared" removed anything.
 *  changed    — storage holds a different valid lock (another tab/send): mirror now mirrors it.
 *  corrupt    — storage holds a lock that can't be parsed: mirror dropped, it reads as corrupt.
 *  missing    — storage is readable and the persisted lock is gone (removed elsewhere).
 *  unreadable — storage threw, or refused / didn't take the removal: nothing assumed.
 */
export type ClearIfSame = "cleared" | "changed" | "corrupt" | "missing" | "unreadable";

/** Every field equal: v, from (exact string), asset, seqno and, for v2, validUntil. */
export function sameSendLock(a: UnknownSendLock, b: UnknownSendLock): boolean {
  if (a.v !== b.v || a.from !== b.from || a.asset !== b.asset || a.seqno !== b.seqno) return false;
  return a.v === 1 || (b.v === 2 && a.validUntil === b.validUntil);
}

/** One authoritative state read from the existing /api/ton-send "state" action. */
export type SendLockStateRead = { seqno: number; syncUtime: number | null };

const safeUint = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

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
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  const r = d as Record<string, unknown>;
  if ((r.v !== 1 && r.v !== 2) || typeof r.from !== "string" || tonAddressIdentity(r.from) !== id) return null;
  if (typeof r.asset !== "string" || !(SEND_ASSETS as readonly string[]).includes(r.asset)) return null;
  if (!safeUint(r.seqno)) return null;
  if (r.v === 1) return "validUntil" in r ? null : { v: 1, from: r.from, asset: r.asset as SendAsset, seqno: r.seqno };
  if (!safeUint(r.validUntil) || r.validUntil === 0) return null;
  return { v: 2, from: r.from, asset: r.asset as SendAsset, seqno: r.seqno, validUntil: r.validUntil };
}

/** This read's seqno is past the signed seqno: that seqno is consumed, so the locked message can never land later. */
export function sendLockSeqnoAdvanced(lock: UnknownSendLock, read: SendLockStateRead | null): boolean {
  return !!read && safeUint(read.seqno) && read.seqno > lock.seqno;
}

/**
 * One read that, on its own, LOOKS like expiry: v2 lock, seqno exactly the signed seqno, and a
 * valid integer chain syncUtime more than TON_LOCK_EXPIRY_GRACE_SECONDS past the signed
 * validUntil. Not enough to unlock: seqno and syncUtime come from two separate upstream calls
 * in the state read, so one read may pair a lagging seqno with a fresh syncUtime.
 */
export function sendLockExpiryCandidate(lock: UnknownSendLock, read: SendLockStateRead | null): boolean {
  if (!read || lock.v !== 2 || !safeUint(read.seqno) || read.seqno !== lock.seqno) return false;
  return safeUint(read.syncUtime) && read.syncUtime > lock.validUntil + TON_LOCK_EXPIRY_GRACE_SECONDS;
}

/**
 * Do authoritative state reads prove the locked message can never be accepted later?
 *  - `first` shows the wallet's seqno past the signed seqno (it landed or was superseded:
 *    either way that seqno is consumed). One read is enough here; or
 *  - EXPIRY, which needs TWO successful reads taken a few seconds apart (runRefresh waits
 *    between them): both are expiry candidates (seqno exactly the signed seqno, valid integer
 *    syncUtime > validUntil + grace), they agree on the seqno, and the second syncUtime is not
 *    earlier than the first. A missing, failed, lower, stale or disagreeing second read is not
 *    proof, and neither is a single read.
 * Everything else (lower/stale seqno, missing or invalid syncUtime, a v1 lock with no
 * validUntil, exactly validUntil + grace) is not proof. The device clock is never consulted.
 */
export function sendLockResolved(lock: UnknownSendLock, first: SendLockStateRead | null, second?: SendLockStateRead | null): boolean {
  if (sendLockSeqnoAdvanced(lock, first)) return true;
  if (!first || !second) return false;
  if (!sendLockExpiryCandidate(lock, first) || !sendLockExpiryCandidate(lock, second)) return false;
  if (second.seqno !== first.seqno) return false;
  return (second.syncUtime as number) >= (first.syncUtime as number);
}

/**
 * One lock book per app (the screen uses tonSendLocks below). `getStore` is read on every
 * call; a session mirror keeps a lock this session wrote even if storage refused the write
 * (private mode), so it still holds across remounts and wallet switches until reload.
 *
 * clearIfSame (Refresh only) does not trust the mirror while storage can be read, because
 * another tab of the app shares localStorage but not this tab's mirror. Immediately before
 * removing, it reads storage directly and removes only an exact match, with no await between
 * the read and the removal (JS runs this tab single-threaded, so nothing in this tab can run
 * in between). Cases:
 *  - storage holds the exact proven lock → remove it, drop the mirror → "cleared" (if the
 *    removal reads back gone; otherwise "unreadable" and the mirror keeps the lock).
 *  - storage holds a different valid lock (newer seqno/validUntil, other asset/version) →
 *    not removed; the mirror takes that lock so this tab stays locked on it → "changed".
 *  - storage holds something unparseable → not removed; mirror dropped so the wallet reads
 *    as corrupt and goes to the existing recovery path → "corrupt".
 *  - storage readable but the key is absent:
 *      · if the lock only ever lived in this tab's mirror (storage never accepted it, e.g.
 *        Safari private mode: reads work, writes throw), no other tab could see or change it,
 *        so the mirror IS the record: removed only if the mirror is the exact proven lock;
 *      · otherwise the lock was in storage and something else removed it: nothing is removed
 *        here and Refresh does not report its own unlock ("missing"); the mirror is dropped
 *        to match storage, so the next read reports what storage says.
 *  - storage absent (getStore() null) or getItem throws → storage can't be compared:
 *      · mirror-only mode (no storage read or write has ever succeeded in this book, and the
 *        proven lock is this tab's unpersisted mirror entry): compare against the mirror, and
 *        remove it only if the wallet then reads as unlocked — true with no storage at all;
 *        storage that throws on every read reads as locked (fails closed, as clear() does on
 *        main), so there nothing changes → "unreadable";
 *      · otherwise nothing is removed and the mirror is left as is → "unreadable".
 */
export function createSendLocks(getStore: () => Store | null = local): SendLocks {
  const session = new Map<string, UnknownSendLock>();
  /** Mirror entries storage never accepted (set() didn't read back): only this tab holds them. */
  const unpersisted = new Set<string>();
  /** True once any storage read or write succeeded in this book. */
  let storageWorked = false;
  const mirrorOnly = (id: string, proven: UnknownSendLock): ClearIfSame => {
    const mine = session.get(id);
    if (!mine || !unpersisted.has(id) || !sameSendLock(mine, proven)) return mine ? "changed" : "missing";
    session.delete(id);
    unpersisted.delete(id);
    // Same rule as clear(): done only if it now reads as gone. Storage that throws on read
    // reads as locked (fails closed), so there the mirror is put back and nothing changes.
    if (readStored(id).locked) { session.set(id, mine); unpersisted.add(id); return "unreadable"; }
    return "cleared";
  };
  const readStored = (id: string): SendLockRead => {
    const store = getStore();
    if (!store) return { locked: false };
    let raw: string | null;
    try { raw = store.getItem(TON_SEND_LOCK_PREFIX + id); } catch { return { locked: true, lock: null }; }
    storageWorked = true;
    if (raw === null) return { locked: false };
    return { locked: true, lock: parseSendLock(raw, id) };
  };
  const read = (from: string): SendLockRead => {
    const id = tonAddressIdentity(from);
    if (!id) return { locked: true, lock: null };
    const mirrored = session.get(id);
    if (mirrored) return { locked: true, lock: mirrored };
    return readStored(id);
  };
  return {
    read,
    set({ from, asset, seqno, validUntil }) {
      const id = tonAddressIdentity(from);
      if (!id) return false;
      const lock: UnknownSendLock = validUntil === undefined ? { v: 1, from, asset, seqno } : { v: 2, from, asset, seqno, validUntil };
      session.set(id, lock);
      unpersisted.add(id);
      const json = JSON.stringify(lock);
      try {
        const store = getStore();
        if (!store) return false;
        store.setItem(TON_SEND_LOCK_PREFIX + id, json);
        const ok = store.getItem(TON_SEND_LOCK_PREFIX + id) === json;
        storageWorked = true;
        if (ok) unpersisted.delete(id);
        return ok;
      } catch {
        return false; // the session mirror still holds it
      }
    },
    clear(from) {
      const id = tonAddressIdentity(from);
      if (!id) return false;
      session.delete(id);
      unpersisted.delete(id);
      try { getStore()?.removeItem(TON_SEND_LOCK_PREFIX + id); } catch { /* still present: it reads as locked again */ }
      return read(from).locked === false;
    },
    clearIfSame(from, proven) {
      const id = tonAddressIdentity(from);
      if (!id || tonAddressIdentity(proven.from) !== id) return "unreadable";
      const key = TON_SEND_LOCK_PREFIX + id;
      const store = getStore();
      if (!store) return storageWorked ? "unreadable" : mirrorOnly(id, proven);
      // From here to the removal there is no await: nothing else in this tab runs in between.
      let raw: string | null;
      try { raw = store.getItem(key); } catch { return storageWorked ? "unreadable" : mirrorOnly(id, proven); }
      storageWorked = true;
      if (raw === null) {
        if (unpersisted.has(id)) return mirrorOnly(id, proven); // only ever in this tab's mirror
        session.delete(id); // removed elsewhere: mirror follows storage
        return "missing";
      }
      const stored = parseSendLock(raw, id);
      if (!stored) { session.delete(id); unpersisted.delete(id); return "corrupt"; }
      if (!sameSendLock(stored, proven)) { session.set(id, stored); unpersisted.delete(id); return "changed"; }
      try {
        store.removeItem(key);
        if (store.getItem(key) !== null) { session.set(id, stored); unpersisted.delete(id); return "unreadable"; }
      } catch {
        session.set(id, stored); unpersisted.delete(id);
        return "unreadable"; // removal refused or unverifiable: still locked
      }
      session.delete(id);
      unpersisted.delete(id);
      return "cleared";
    },
  };
}

export const tonSendLocks: SendLocks = createSendLocks();
