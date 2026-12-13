// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet-scoped lock for a TON send that was (or is about to be) broadcast and is not yet
 * resolved. Same pattern as backup-pending.ts: public, per-wallet data in localStorage on this
 * device only, behind an injectable Store so tests never touch a browser. While a wallet holds
 * a lock, the Send screen refuses to prepare or execute GRAM and USDT for that wallet; other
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
import type { SendAsset } from "./ton-send-rules.ts";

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
};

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
  if (r.asset !== "GRAM" && r.asset !== "USDT") return null;
  if (!safeUint(r.seqno)) return null;
  if (r.v === 1) return "validUntil" in r ? null : { v: 1, from: r.from, asset: r.asset, seqno: r.seqno };
  if (!safeUint(r.validUntil) || r.validUntil === 0) return null;
  return { v: 2, from: r.from, asset: r.asset, seqno: r.seqno, validUntil: r.validUntil };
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
 */
export function createSendLocks(getStore: () => Store | null = local): SendLocks {
  const session = new Map<string, UnknownSendLock>();
  const readStored = (id: string): SendLockRead => {
    const store = getStore();
    if (!store) return { locked: false };
    let raw: string | null;
    try { raw = store.getItem(TON_SEND_LOCK_PREFIX + id); } catch { return { locked: true, lock: null }; }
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
      const json = JSON.stringify(lock);
      try {
        const store = getStore();
        if (!store) return false;
        store.setItem(TON_SEND_LOCK_PREFIX + id, json);
        return store.getItem(TON_SEND_LOCK_PREFIX + id) === json;
      } catch {
        return false; // the session mirror still holds it
      }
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
