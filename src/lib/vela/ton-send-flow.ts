// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * State machine and controller for the full-screen TON Send screen (wired from TON Home via lib/vela/ton-send-entry.ts).
 * The React screen (components/vela/ton-send-screen.tsx) is a thin view over this: every
 * rule about what resets, what may be closed and what may be sent lives here so it is
 * tested without a DOM.
 *
 * Nothing here signs, builds or broadcasts. The controller calls the EXISTING prepare /
 * execute clients, injected as deps (the screen passes the real ones; tests pass mocks).
 * It reads the EXISTING one-send-at-a-time flag (tonTransferInFlight) through deps too; no
 * new global is added anywhere. Amounts are bigint base units; no floats.
 *
 * Every send writes the wallet-scoped lock (ton-send-lock.ts) BEFORE its one broadcast,
 * through the execute clients' beforeBroadcast hook, with exactly the signed seqno and
 * validUntil; a refused write aborts before broadcast. So the lock outlives this screen and a
 * reload mid-broadcast: prepare and execute read it before anything else and refuse for that
 * wallet. runSend clears it on confirmed / failed and on a provably-not-sent broadcast
 * (not_sent, rejected) — only by compare-and-delete of the exact record it armed (clearIfSame),
 * never another tab's newer lock — and keeps it on unknown, on `expired` (the clients decide that from the
 * DEVICE clock, which proves nothing about the chain) and on any other post-hook error.
 * runRefresh clears it only on chain proof (sendLockResolved): a seqno advance, or two agreeing
 * expiry reads a few seconds apart. A corrupt lock is cleared only by
 * runRecover, after the user checked activity and acknowledged a duplicate send is possible.
 * A synchronous gate (deps.gate) is taken before the first await, so a double tap or
 * concurrent confirm runs prepare/execute at most once and a refused tap dispatches nothing.
 */
import { TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, type PreparedTonTransfer, type TonBeforeBroadcast, type TonTransferPhase, type TonTransferResult, type TonWalletState } from "./ton-send-client.ts";
import type { PreparedJetton, UsdtResult } from "./ton-jetton-client.ts";
import type { KeypadKey } from "../telegram/keypad.ts";
import { SEND_ASSETS, amountState, jettonIdForAsset, recipientState, sendAssetSymbol, sendKeypadPress, type SendAsset, type SendBalances } from "./ton-send-rules.ts";
import { checkTonComment } from "./ton-send.ts";
import { formatTon } from "./ton-parse.ts";
import { formatPinnedUnits } from "./ton-jetton-registry.ts";
import { TON_LOCK_EXPIRY_RECHECK_MS, sendLockExpiryCandidate, sendLockResolved, sendLockSeqnoAdvanced, type ClearIfSame, type SendLockRead, type SendLockStateRead, type SendLocks, type UnknownSendLock } from "./ton-send-lock.ts";

export type SendStep = "to" | "amount" | "review";
export type SendReview = { asset: "GRAM"; p: PreparedTonTransfer } | { asset: Exclude<SendAsset, "GRAM">; p: PreparedJetton };

export type SendState = {
  /** The wallet this state belongs to. Any change of wallet resets everything below. */
  from: string;
  asset: SendAsset;
  step: SendStep;
  to: string;
  comment: string;
  amount: string;
  review: SendReview | null;
  result: string | null;
  error: string | null;
  /** Busy text while preparing or sending; null when idle. */
  busy: string | null;
  /** A send that could not be confirmed: nothing may close or resend until "Refresh TON activity". */
  unknown: boolean;
  /** This wallet's lock is present but unreadable/corrupt: only the explicit recovery below can clear it. */
  corrupt: boolean;
  /** Recovery step 1: the user opened TON activity (Home refetch + explorer) for this wallet. */
  activityChecked: boolean;
  /** Recovery step 2: the user acknowledged that a duplicate send is possible. Only after step 1. */
  duplicateAck: boolean;
};

/** How a lock read opens the screen: true = locked; "corrupt" = locked by a lock no read can resolve. */
export type LockOpen = boolean | "corrupt";
export function lockOpen(r: SendLockRead): LockOpen {
  return !r.locked ? false : r.lock === null ? "corrupt" : true;
}

/** `locked`: this wallet holds a persisted send lock, so the screen opens on it. */
export function initialSendState(from: string, asset: SendAsset = "GRAM", locked: LockOpen = false): SendState {
  const s: SendState = { from, asset, step: "to", to: "", comment: "", amount: "", review: null, result: null, error: null, busy: null, unknown: false, corrupt: false, activityChecked: false, duplicateAck: false };
  return locked ? lockedState(s, locked === "corrupt") : s;
}

function lockedState(s: SendState, corrupt: boolean): SendState {
  return { ...s, unknown: true, result: UNKNOWN_RESULT_MESSAGE, review: null, busy: null, corrupt, activityChecked: corrupt && s.corrupt ? s.activityChecked : false, duplicateAck: corrupt && s.corrupt ? s.duplicateAck : false };
}

const UNLOCKED = { corrupt: false, activityChecked: false, duplicateAck: false } as const;

export const PHASE_TEXT: Readonly<Record<SendAsset, Record<TonTransferPhase, string>>> = Object.fromEntries(
  SEND_ASSETS.map((a) => [a, {
    signing: "Signing on this device…",
    sending: "Sending…",
    confirming: a === "GRAM" ? "Waiting for TON to confirm…" : `Waiting for the ${sendAssetSymbol(a)} transfer to confirm…`,
    confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
  }]),
) as Record<SendAsset, Record<TonTransferPhase, string>>;

export const IN_FLIGHT_MESSAGE = "Another TON send is still in progress on this device. Wait for it to finish before sending again.";
export const WALLET_CHANGED_MESSAGE = "The wallet changed since review. Nothing was sent — check the details again.";
export const UNKNOWN_RESULT_MESSAGE = "Couldn't confirm this send. It may have gone through. Check your TON activity before sending again.";
/** A client `expired` (device clock) before any chain proof: no "expired", "send again" or "nothing was sent". */
export const NOT_CONFIRMED_MESSAGE = "Not confirmed yet. Refresh TON activity to check.";
export const REFRESH_PENDING_MESSAGE = "TON doesn't show this send as settled yet. Sending stays paused for this wallet — try Refresh again in a minute.";
export const REFRESH_FAILED_MESSAGE = "Couldn't read this wallet from TON. Sending stays paused for this wallet — try Refresh again in a minute.";
export const LOCK_UNREADABLE_MESSAGE = "This device's record of the unconfirmed send can't be read, so sending stays paused for this wallet.";
export const LOCK_WRITE_FAILED_MESSAGE = "This device couldn't save a record of the send before broadcasting it, so nothing was sent.";
export const LOCK_STUCK_MESSAGE = "This device couldn't clear its record of the send, so sending stays paused for this wallet. Tap Refresh to check TON again.";
export const RECOVERY_NEEDS_CHECK_MESSAGE = "Check your TON activity first, then confirm below.";
export const DUPLICATE_ACK_TEXT = "I checked my TON activity. I understand that if the earlier send went through, sending again could send it twice.";

export type SendAction =
  | { type: "wallet"; from: string; locked?: LockOpen }
  | { type: "asset"; asset: SendAsset }
  | { type: "to"; value: string }
  | { type: "comment"; value: string }
  | { type: "key"; key: KeypadKey }
  | { type: "amount"; value: string }
  | { type: "go"; step: SendStep }
  | { type: "back" }
  | { type: "busy"; from: string; text: string }
  | { type: "prepared"; from: string; review: SendReview }
  | { type: "failed"; from: string; error: string }
  | { type: "result"; from: string; text: string; unknown: boolean }
  | { type: "locked"; from: string; corrupt?: boolean }
  | { type: "refresh"; from: string }
  | { type: "activity_checked"; from: string }
  | { type: "duplicate_ack"; from: string; value: boolean }
  | { type: "recovered"; from: string };

/** Back/close is allowed only when nothing is in progress and no send is in an unknown state. */
export function canLeave(s: SendState): boolean {
  return s.busy === null && !s.unknown;
}

/**
 * Closing the whole screen from the unknown result. The lock is persisted per wallet, so
 * closing loses nothing and reopening shows it again; without this a lock no read can clear
 * yet would trap the user on this screen.
 */
export function canClose(s: SendState): boolean {
  return s.busy === null;
}

/** Anything that changes what would be sent drops the review it was built on. */
function edit(s: SendState, patch: Partial<SendState>): SendState {
  return { ...s, ...patch, review: null, error: null, step: s.step === "review" ? "amount" : (patch.step ?? s.step) };
}

export function sendReducer(s: SendState, a: SendAction): SendState {
  // Results of async work started for another wallet are dropped: that wallet's screen is gone.
  if ("from" in a && a.type !== "wallet" && a.from !== s.from) return s;
  switch (a.type) {
    case "wallet":
      if (a.from !== s.from) return initialSendState(a.from, s.asset, a.locked ?? false);
      if (!a.locked || s.busy) return s;
      if (!s.unknown) return lockedState(s, a.locked === "corrupt");
      return a.locked === "corrupt" && !s.corrupt ? lockedState(s, true) : s;
    case "locked":
      if (s.busy) return s.unknown ? s : lockedState(s, a.corrupt === true);
      if (s.unknown && s.corrupt === (a.corrupt === true)) return s;
      return lockedState(s, a.corrupt === true);
    case "asset":
      if (s.busy || s.unknown || a.asset === s.asset) return s;
      return edit(s, { asset: a.asset, amount: "" }); // decimals differ; never carry an amount across assets
    case "to":
      if (s.busy || s.unknown) return s;
      return { ...edit(s, { to: a.value }), step: s.step === "review" ? "to" : s.step };
    case "comment":
      if (s.busy || s.unknown) return s;
      return { ...edit(s, { comment: a.value }), step: s.step === "review" ? "to" : s.step };
    case "key":
      if (s.busy || s.unknown) return s;
      return edit(s, { amount: sendKeypadPress(s.asset, s.amount, a.key) });
    case "amount":
      if (s.busy || s.unknown) return s;
      return edit(s, { amount: a.value });
    case "go":
      if (s.busy || s.unknown || a.step === "review") return s; // review is reached only through "prepared"
      return { ...s, step: a.step, error: null };
    case "back":
      if (!canLeave(s)) return s;
      if (s.step === "review") return { ...s, step: "amount", review: null, error: null };
      if (s.step === "amount") return { ...s, step: "to", error: null };
      return s;
    case "busy":
      return { ...s, busy: a.text, error: null };
    case "prepared":
      return { ...s, busy: null, review: a.review, step: "review", error: null };
    case "failed":
      return { ...s, busy: null, error: a.error };
    case "result":
      return { ...s, busy: null, result: a.text, unknown: a.unknown, amount: a.unknown ? s.amount : "" };
    case "refresh":
    case "recovered":
      // Dispatched only by runRefresh / runRecover after the lock is actually cleared.
      if (!s.unknown) return s;
      return { ...s, ...UNLOCKED, unknown: false, busy: null, review: null, amount: "", result: null, error: null, step: "amount" };
    case "activity_checked":
      if (!s.unknown || !s.corrupt || s.busy) return s;
      return { ...s, activityChecked: true, error: null };
    case "duplicate_ack":
      // The acknowledgment can only be given after the activity check.
      if (!s.unknown || !s.corrupt || s.busy || !s.activityChecked) return s;
      return { ...s, duplicateAck: a.value, error: null };
  }
}

export type SendDeps = {
  prepareTon: (input: { from: string; destination: string; amountNano: bigint; comment: string }) => Promise<PreparedTonTransfer>;
  prepareJetton: (input: { jettonId: NonNullable<ReturnType<typeof jettonIdForAsset>>; from: string; destination: string; amountUnits: bigint; comment: string }) => Promise<PreparedJetton>;
  executeTon: (input: { from: string; destination: string; amountNano: bigint; comment: string | null; expectedState: TonWalletState; onPhase: (p: TonTransferPhase) => void; beforeBroadcast: TonBeforeBroadcast }) => Promise<TonTransferResult>;
  executeJetton: (input: { jettonId: NonNullable<ReturnType<typeof jettonIdForAsset>>; from: string; destination: string; amountUnits: bigint; comment: string | null; expectedState: TonWalletState; onPhase: (p: TonTransferPhase) => void; beforeBroadcast: TonBeforeBroadcast }) => Promise<UsdtResult>;
  /** The existing one-TON-send-at-a-time flag (ton-send-client tonTransferInFlight). */
  inFlight: () => boolean;
  errText: (e: unknown) => Promise<string> | string;
  /** Wallet-scoped persisted unknown-send lock (ton-send-lock.ts). */
  lock: SendLocks;
  /** This wallet's seqno and the chain's syncUtime from the existing /api/ton-send state read; null when it can't be read. */
  readState: (from: string) => Promise<SendLockStateRead | null>;
  /** Waits between the two state reads an expiry unlock needs (TON_LOCK_EXPIRY_RECHECK_MS); injectable for tests. */
  wait: (ms: number) => Promise<void>;
  /** Taken synchronously before any await; one prepare / send / refresh at a time per screen. */
  gate: { held: boolean };
};

/** Why Review / Send can't be pressed right now, or null. Checked again inside the controller. */
export function sendBlock(s: SendState, inFlight: boolean): string | null {
  if (s.unknown) return UNKNOWN_RESULT_MESSAGE;
  if (inFlight && s.busy === null) return IN_FLIGHT_MESSAGE;
  return null;
}

/** Recipient + memo valid (and, for USDT, gas not known to be short) — the "to" step may continue. */
export function toReady(s: SendState, gasShort: boolean): boolean {
  return recipientState(s.to, s.from).ok && checkTonComment(s.comment).ok && !(s.asset !== "GRAM" && gasShort);
}

/**
 * Check the typed send against fresh wallet state with the existing prepare client. Refuses
 * (without calling prepare) while busy, unknown, another send is in flight, or the inputs
 * are invalid. `from` is the screen's CURRENT wallet.
 */
export async function runPrepare(s: SendState, from: string, balances: SendBalances, deps: SendDeps, dispatch: (a: SendAction) => void): Promise<void> {
  if (deps.gate.held || s.from !== from || s.busy || s.unknown) return;
  const held = deps.lock.read(from);
  if (held.locked) { dispatch({ type: "locked", from, corrupt: held.lock === null }); return; }
  if (deps.inFlight()) { dispatch({ type: "failed", from, error: IN_FLIGHT_MESSAGE }); return; }
  const recipient = recipientState(s.to, from);
  const amt = amountState(s.asset, s.amount, balances);
  if (!recipient.ok || amt.kind !== "ok" || !checkTonComment(s.comment).ok) return;
  deps.gate.held = true;
  dispatch({ type: "busy", from, text: "Checking the wallet…" });
  try {
    const review: SendReview = s.asset === "GRAM"
      ? { asset: "GRAM", p: await deps.prepareTon({ from, destination: recipient.address, amountNano: amt.units, comment: s.comment }) }
      : { asset: s.asset, p: await deps.prepareJetton({ jettonId: jettonIdForAsset(s.asset)!, from, destination: recipient.address, amountUnits: amt.units, comment: s.comment }) };
    if (review.p.from !== from) { dispatch({ type: "failed", from, error: WALLET_CHANGED_MESSAGE }); return; }
    dispatch({ type: "prepared", from, review });
  } catch (e) {
    dispatch({ type: "failed", from, error: e instanceof Error ? e.message : "Couldn't check the wallet." });
  } finally {
    deps.gate.held = false;
  }
}

/** Errors the execute clients throw AFTER beforeBroadcast that prove the broadcast was not sent. */
function provablyNotSent(e: unknown): boolean {
  return e instanceof Error && (e.message === TON_NOT_SENT_MESSAGE || e.message === TON_REJECTED_MESSAGE);
}

/**
 * Sign and broadcast the REVIEWED send through the existing execute client, exactly once.
 * Refuses (execute never called) when the review was built for another wallet
 * (review.p.from !== current from), while busy, after an unknown outcome, while the wallet is
 * locked, or while another TON send is in flight.
 *
 * The wallet lock is written in the client's beforeBroadcast hook, with the seqno and
 * validUntil the client just signed; if the write is refused, the hook throws and the client
 * stops before broadcasting. After the hook:
 *  - confirmed / failed, or a thrown not_sent / rejected broadcast: clear the lock, but ONLY
 *    through clearIfSame(from, the exact record armed in the hook). The execute await is long,
 *    and meanwhile another tab's Refresh can legitimately clear this lock (seqno advanced) and
 *    lock a newer send of its own; a blind clear here would delete that newer lock. Only
 *    "cleared" frees the wallet. "changed" (the mirror adopts the newer lock), "missing"
 *    (another tab already cleared it: only the existing Refresh path may treat that as
 *    resolved), "unreadable" keep the screen locked behind Refresh (LOCK_STUCK_MESSAGE);
 *    "corrupt" goes to the corrupt-lock recovery. Nothing is deleted in any of those cases;
 *  - unknown, or any other throw: keep it (the broadcast may have landed);
 *  - expired: keep it and show NOT_CONFIRMED_MESSAGE with Refresh. The clients call it expired
 *    from the DEVICE clock (tonConfirmation nowSeconds), so a fast clock could call a message
 *    expired that the chain can still accept. Only runRefresh's chain proof clears it.
 * A clear storage refuses keeps the wallet locked behind Refresh (fail closed).
 */
export async function runSend(s: SendState, from: string, deps: SendDeps, dispatch: (a: SendAction) => void, onDone: () => void): Promise<void> {
  const review = s.review;
  // A tap refused by the gate dispatches nothing: the attempt holding it owns busy/result.
  if (deps.gate.held || !review || s.busy || s.unknown || s.step !== "review") return;
  if (s.from !== from || review.p.from !== from) { dispatch({ type: "failed", from: s.from, error: WALLET_CHANGED_MESSAGE }); return; }
  const held = deps.lock.read(from);
  if (held.locked) { dispatch({ type: "locked", from, corrupt: held.lock === null }); return; }
  if (deps.inFlight()) { dispatch({ type: "failed", from, error: IN_FLIGHT_MESSAGE }); return; }
  deps.gate.held = true;
  const phases = PHASE_TEXT[review.asset];
  const onPhase = (phase: TonTransferPhase) => dispatch({ type: "busy", from, text: phases[phase] });
  /** The exact lock record written and verified in the hook for this broadcast; null until then. */
  let armed: UnknownSendLock | null = null;
  /** Outcome of removing a lock record the hook wrote but storage refused; null when the write never failed. */
  let setFailed: ClearIfSame | null = null;
  let hookCalls = 0;
  const beforeBroadcast: TonBeforeBroadcast = ({ seqno, validUntil }) => {
    // Called once, after every pre-broadcast check; any throw here means nothing is sent.
    if (++hookCalls !== 1 || armed) throw new Error(LOCK_WRITE_FAILED_MESSAGE);
    // Both clients refuse unless fresh seqno === reviewed seqno, so anything else is a bug: stop.
    if (seqno !== review.p.state.seqno || !Number.isSafeInteger(validUntil) || validUntil <= 0) throw new Error(LOCK_WRITE_FAILED_MESSAGE);
    if (deps.lock.read(from).locked) throw new Error(LOCK_WRITE_FAILED_MESSAGE); // another tab/screen locked it meanwhile
    const record: UnknownSendLock = { v: 2, from, asset: review.asset, seqno, validUntil }; // exactly what set() writes
    if (!deps.lock.set({ from, asset: review.asset, seqno, validUntil })) {
      // Nothing will be sent. Remove only our own record (usually just this tab's mirror entry);
      // a lock another tab holds in storage is never touched.
      setFailed = deps.lock.clearIfSame(from, record);
      throw new Error(LOCK_WRITE_FAILED_MESSAGE);
    }
    armed = record;
  };
  /**
   * Resolved outcome: compare-and-delete the exact armed record. "cleared" = the wallet is free.
   * No armed record (the hook never ran) = nothing was written by this send, nothing is cleared.
   */
  const release = (): ClearIfSame => armed ? deps.lock.clearIfSame(from, armed) : (setFailed ?? "cleared");
  dispatch({ type: "busy", from, text: phases.signing });
  try {
    let status: TonTransferResult["status"];
    let hash = "";
    let shown: string;
    if (review.asset === "GRAM") {
      const p = review.p;
      const r = await deps.executeTon({ from: p.from, destination: p.to, amountNano: p.amountNano, comment: p.comment, expectedState: p.state, onPhase, beforeBroadcast });
      status = r.status; if (r.status === "confirmed") hash = r.hash;
      shown = `${formatTon(p.amountNano.toString())} GRAM`;
    } else {
      const p = review.p;
      const r = await deps.executeJetton({ jettonId: p.asset.id, from: p.from, destination: p.to, amountUnits: p.amountUnits, comment: p.comment, expectedState: p.state, onPhase, beforeBroadcast });
      status = r.status; if (r.status === "confirmed") hash = r.hash;
      shown = `${formatPinnedUnits(p.amountUnits.toString(), p.asset.decimals)} ${p.asset.symbol}`;
    }
    if (status === "unknown" || status === "expired") {
      // Keep the pre-broadcast lock. A client that reported this without calling the hook
      // gets the #235 seqno-only lock (v1, never expiry-unlocked). `expired` is device-clock
      // based, so it is NOT proof: same lock, Refresh decides from chain reads.
      if (!armed) deps.lock.set({ from, asset: review.asset, seqno: review.p.state.seqno });
      dispatch({ type: "result", from, text: status === "expired" ? NOT_CONFIRMED_MESSAGE : UNKNOWN_RESULT_MESSAGE, unknown: true });
      return;
    }
    const text = status === "confirmed" ? `Sent ${shown}. Transaction ${hash.slice(0, 12)}…`
      : "The wallet processed the message but the transfer didn't go out. Check activity before trying again.";
    const freed = release();
    if (freed === "cleared") dispatch({ type: "result", from, text, unknown: false });
    else if (freed === "corrupt") {
      // Recovery first (it resets the result text), then keep this send's own outcome on screen.
      dispatch({ type: "locked", from, corrupt: true });
      dispatch({ type: "result", from, text, unknown: true });
      dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE });
    } else { dispatch({ type: "result", from, text, unknown: true }); dispatch({ type: "failed", from, error: LOCK_STUCK_MESSAGE }); }
    onDone();
  } catch (e) {
    if (armed && !provablyNotSent(e)) {
      // After the hook, anything but a provable not-sent may have landed: keep the lock.
      dispatch({ type: "result", from, text: UNKNOWN_RESULT_MESSAGE, unknown: true });
      return;
    }
    const error = await deps.errText(e);
    const freed = release(); // after the errText await: compare against storage as it is now
    if (freed === "cleared") dispatch({ type: "failed", from, error });
    else {
      dispatch({ type: "locked", from, corrupt: freed === "corrupt" });
      dispatch({ type: "failed", from, error: !armed ? error : freed === "corrupt" ? LOCK_UNREADABLE_MESSAGE : LOCK_STUCK_MESSAGE });
    }
  } finally {
    deps.gate.held = false;
  }
}

const validRead = (r: SendLockStateRead | null): r is SendLockStateRead =>
  !!r && typeof r.seqno === "number" && Number.isSafeInteger(r.seqno) && r.seqno >= 0;
const sameLock = (a: UnknownSendLock, b: UnknownSendLock) => JSON.stringify(a) === JSON.stringify(b);

/**
 * "Refresh TON activity" on a locked wallet. Clears the lock only on chain proof
 * (sendLockResolved):
 *  - one read with the seqno past the signed seqno (that seqno is consumed, whoever used it), or
 *  - EXPIRY (v2 locks only): a first read with the seqno exactly the signed seqno and the
 *    chain's syncUtime more than 30 s past the signed validUntil, then, after deps.wait
 *    (TON_LOCK_EXPIRY_RECHECK_MS), a second successful read that says the same: same seqno,
 *    valid syncUtime past validUntil + 30 and not earlier than the first. seqno and syncUtime
 *    come from two separate upstream calls, so one read can pair a lagging seqno with fresh
 *    time; two agreeing reads seconds apart narrow that.
 * A failed, stale (lower), unchanged-and-unexpired read, a missing syncUtime, a second read
 * that fails, disagrees (seqno differs, syncUtime goes back) or doesn't prove, a lock that
 * changed during the wait, or a lock this device can't read keeps it locked. The final clear
 * is a compare-and-delete against storage (clearIfSame), so a lock another tab replaced,
 * corrupted or removed during any of the awaits is never removed by this Refresh. Nothing is
 * re-signed or resent, and the device clock is never used.
 */
export async function runRefresh(s: SendState, from: string, deps: SendDeps, dispatch: (a: SendAction) => void, onDone: () => void): Promise<void> {
  if (deps.gate.held || s.from !== from || !s.unknown || s.busy) return;
  deps.gate.held = true;
  try {
    const held = deps.lock.read(from);
    if (!held.locked) { dispatch({ type: "refresh", from }); onDone(); return; } // already resolved
    if (!held.lock) { dispatch({ type: "locked", from, corrupt: true }); dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE }); return; }
    const lock = held.lock;
    dispatch({ type: "busy", from, text: "Checking TON activity…" });
    const first = await deps.readState(from).catch(() => null);
    if (!validRead(first)) { dispatch({ type: "failed", from, error: REFRESH_FAILED_MESSAGE }); return; }
    if (!sendLockSeqnoAdvanced(lock, first)) {
      if (!sendLockExpiryCandidate(lock, first)) { dispatch({ type: "failed", from, error: REFRESH_PENDING_MESSAGE }); return; }
      // Looks expired on one read: wait, then require a second, independent read to agree.
      try { await deps.wait(TON_LOCK_EXPIRY_RECHECK_MS); } catch { dispatch({ type: "failed", from, error: REFRESH_PENDING_MESSAGE }); return; }
      const again = deps.lock.read(from);
      if (!again.locked) { dispatch({ type: "refresh", from }); onDone(); return; }
      // busy is set here, so end it first; "locked" then switches the screen to the corrupt-lock recovery.
      if (!again.lock) { dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE }); dispatch({ type: "locked", from, corrupt: true }); return; }
      if (!sameLock(again.lock, lock)) { dispatch({ type: "failed", from, error: REFRESH_PENDING_MESSAGE }); return; } // another send re-locked it
      const second = await deps.readState(from).catch(() => null);
      if (!validRead(second)) { dispatch({ type: "failed", from, error: REFRESH_FAILED_MESSAGE }); return; }
      if (!sendLockResolved(lock, first, second)) { dispatch({ type: "failed", from, error: REFRESH_PENDING_MESSAGE }); return; }
    }
    // Compare-and-delete against storage itself (not this tab's mirror): another tab may have
    // replaced, corrupted or removed the lock while the reads above were awaited. Only the exact
    // lock this Refresh proved is removed (ton-send-lock.ts clearIfSame).
    const cleared = deps.lock.clearIfSame(from, lock);
    if (cleared === "corrupt") { dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE }); dispatch({ type: "locked", from, corrupt: true }); return; }
    if (cleared === "changed" || cleared === "missing") { dispatch({ type: "failed", from, error: REFRESH_PENDING_MESSAGE }); return; }
    if (cleared !== "cleared") { dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE }); return; }
    dispatch({ type: "refresh", from });
    onDone();
  } finally {
    deps.gate.held = false;
  }
}

/**
 * Corrupt-lock recovery, step 1: the user checks TON activity through the existing path
 * (onDone makes Home refetch balance + activity; the screen also opens the wallet's explorer
 * page from the same tap). Only offered for a corrupt lock.
 */
export function runCheckActivity(s: SendState, from: string, dispatch: (a: SendAction) => void, onDone: () => void): void {
  if (s.from !== from || !s.unknown || !s.corrupt || s.busy) return;
  onDone();
  dispatch({ type: "activity_checked", from });
}

/**
 * Corrupt-lock recovery, step 2: clear THIS wallet's unreadable lock, only after the activity
 * check and the explicit duplicate-send acknowledgment. Refuses for a valid lock (those follow
 * the Refresh rules) and never touches another wallet's lock.
 */
export async function runRecover(s: SendState, from: string, deps: SendDeps, dispatch: (a: SendAction) => void, onDone: () => void): Promise<void> {
  if (deps.gate.held || s.from !== from || !s.unknown || !s.corrupt || s.busy) return;
  if (!s.activityChecked || !s.duplicateAck) { dispatch({ type: "failed", from, error: RECOVERY_NEEDS_CHECK_MESSAGE }); return; }
  deps.gate.held = true;
  try {
    const held = deps.lock.read(from);
    if (!held.locked) { dispatch({ type: "recovered", from }); onDone(); return; }
    if (held.lock) { dispatch({ type: "locked", from, corrupt: false }); return; } // readable now: Refresh rules apply
    if (!deps.lock.clear(from)) { dispatch({ type: "failed", from, error: LOCK_UNREADABLE_MESSAGE }); return; }
    dispatch({ type: "recovered", from });
    onDone();
  } finally {
    deps.gate.held = false;
  }
}
