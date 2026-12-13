// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * State machine and controller for the full-screen TON Send screen (UI only, not wired).
 * The React screen (components/vela/ton-send-screen.tsx) is a thin view over this: every
 * rule about what resets, what may be closed and what may be sent lives here so it is
 * tested without a DOM.
 *
 * Nothing here signs, builds or broadcasts. The controller calls the EXISTING prepare /
 * execute clients, injected as deps (the screen passes the real ones; tests pass mocks).
 * It reads the EXISTING one-send-at-a-time flag (tonTransferInFlight) through deps too; no
 * new global is added anywhere. Amounts are bigint base units; no floats.
 */
import type { PreparedTonTransfer, TonTransferPhase, TonTransferResult, TonWalletState } from "./ton-send-client.ts";
import type { PreparedUsdt, UsdtResult } from "./ton-jetton-client.ts";
import type { KeypadKey } from "../telegram/keypad.ts";
import { amountState, recipientState, sendKeypadPress, type SendAsset, type SendBalances } from "./ton-send-rules.ts";
import { checkTonComment } from "./ton-send.ts";
import { formatTon } from "./ton-parse.ts";
import { formatUsdt } from "./ton-jetton.ts";

export type SendStep = "to" | "amount" | "review";
export type SendReview = { asset: "GRAM"; p: PreparedTonTransfer } | { asset: "USDT"; p: PreparedUsdt };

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
};

export function initialSendState(from: string, asset: SendAsset = "GRAM"): SendState {
  return { from, asset, step: "to", to: "", comment: "", amount: "", review: null, result: null, error: null, busy: null, unknown: false };
}

export const PHASE_TEXT: Readonly<Record<SendAsset, Record<TonTransferPhase, string>>> = {
  GRAM: {
    signing: "Signing on this device…",
    sending: "Sending…",
    confirming: "Waiting for TON to confirm…",
    confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
  },
  USDT: {
    signing: "Signing on this device…",
    sending: "Sending…",
    confirming: "Waiting for the USDT transfer to confirm…",
    confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
  },
};

export const IN_FLIGHT_MESSAGE = "Another TON send is still in progress on this device. Wait for it to finish before sending again.";
export const WALLET_CHANGED_MESSAGE = "The wallet changed since review. Nothing was sent — check the details again.";
export const UNKNOWN_RESULT_MESSAGE = "Couldn't confirm this send. It may have gone through. Check your TON activity before sending again.";

export type SendAction =
  | { type: "wallet"; from: string }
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
  | { type: "refresh" };

/** Back/close is allowed only when nothing is in progress and no send is in an unknown state. */
export function canLeave(s: SendState): boolean {
  return s.busy === null && !s.unknown;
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
      return a.from === s.from ? s : initialSendState(a.from, s.asset);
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
      if (!s.unknown || s.busy) return s;
      return { ...s, unknown: false, review: null, amount: "", result: null, error: null, step: "amount" };
  }
}

export type SendDeps = {
  prepareTon: (input: { from: string; destination: string; amountNano: bigint; comment: string }) => Promise<PreparedTonTransfer>;
  prepareUsdt: (input: { from: string; destination: string; amountUnits: bigint; comment: string }) => Promise<PreparedUsdt>;
  executeTon: (input: { from: string; destination: string; amountNano: bigint; comment: string | null; expectedState: TonWalletState; onPhase: (p: TonTransferPhase) => void }) => Promise<TonTransferResult>;
  executeUsdt: (input: { from: string; destination: string; amountUnits: bigint; comment: string | null; expectedState: TonWalletState; onPhase: (p: TonTransferPhase) => void }) => Promise<UsdtResult>;
  /** The existing one-TON-send-at-a-time flag (ton-send-client tonTransferInFlight). */
  inFlight: () => boolean;
  errText: (e: unknown) => Promise<string> | string;
};

/** Why Review / Send can't be pressed right now, or null. Checked again inside the controller. */
export function sendBlock(s: SendState, inFlight: boolean): string | null {
  if (s.unknown) return UNKNOWN_RESULT_MESSAGE;
  if (inFlight && s.busy === null) return IN_FLIGHT_MESSAGE;
  return null;
}

/** Recipient + memo valid (and, for USDT, gas not known to be short) — the "to" step may continue. */
export function toReady(s: SendState, gasShort: boolean): boolean {
  return recipientState(s.to, s.from).ok && checkTonComment(s.comment).ok && !(s.asset === "USDT" && gasShort);
}

/**
 * Check the typed send against fresh wallet state with the existing prepare client. Refuses
 * (without calling prepare) while busy, unknown, another send is in flight, or the inputs
 * are invalid. `from` is the screen's CURRENT wallet.
 */
export async function runPrepare(s: SendState, from: string, balances: SendBalances, deps: SendDeps, dispatch: (a: SendAction) => void): Promise<void> {
  if (s.from !== from || s.busy || s.unknown) return;
  if (deps.inFlight()) { dispatch({ type: "failed", from, error: IN_FLIGHT_MESSAGE }); return; }
  const recipient = recipientState(s.to, from);
  const amt = amountState(s.asset, s.amount, balances);
  if (!recipient.ok || amt.kind !== "ok" || !checkTonComment(s.comment).ok) return;
  dispatch({ type: "busy", from, text: "Checking the wallet…" });
  try {
    const review: SendReview = s.asset === "GRAM"
      ? { asset: "GRAM", p: await deps.prepareTon({ from, destination: recipient.address, amountNano: amt.units, comment: s.comment }) }
      : { asset: "USDT", p: await deps.prepareUsdt({ from, destination: recipient.address, amountUnits: amt.units, comment: s.comment }) };
    if (review.p.from !== from) { dispatch({ type: "failed", from, error: WALLET_CHANGED_MESSAGE }); return; }
    dispatch({ type: "prepared", from, review });
  } catch (e) {
    dispatch({ type: "failed", from, error: e instanceof Error ? e.message : "Couldn't check the wallet." });
  }
}

/**
 * Sign and broadcast the REVIEWED send through the existing execute client, exactly once.
 * Refuses (execute never called) when the review was built for another wallet
 * (review.p.from !== current from), while busy, after an unknown outcome, or while another
 * TON send is in flight. An "unknown" outcome locks the screen until Refresh TON activity.
 */
export async function runSend(s: SendState, from: string, deps: SendDeps, dispatch: (a: SendAction) => void, onDone: () => void): Promise<void> {
  const review = s.review;
  if (!review || s.busy || s.unknown || s.step !== "review") return;
  if (s.from !== from || review.p.from !== from) { dispatch({ type: "failed", from: s.from, error: WALLET_CHANGED_MESSAGE }); return; }
  if (deps.inFlight()) { dispatch({ type: "failed", from, error: IN_FLIGHT_MESSAGE }); return; }
  const phases = PHASE_TEXT[review.asset];
  const onPhase = (phase: TonTransferPhase) => dispatch({ type: "busy", from, text: phases[phase] });
  dispatch({ type: "busy", from, text: phases.signing });
  try {
    let status: TonTransferResult["status"];
    let hash = "";
    let shown: string;
    if (review.asset === "GRAM") {
      const p = review.p;
      const r = await deps.executeTon({ from: p.from, destination: p.to, amountNano: p.amountNano, comment: p.comment, expectedState: p.state, onPhase });
      status = r.status; if (r.status === "confirmed") hash = r.hash;
      shown = `${formatTon(p.amountNano.toString())} GRAM`;
    } else {
      const p = review.p;
      const r = await deps.executeUsdt({ from: p.from, destination: p.to, amountUnits: p.amountUnits, comment: p.comment, expectedState: p.state, onPhase });
      status = r.status; if (r.status === "confirmed") hash = r.hash;
      shown = `${formatUsdt(p.amountUnits.toString())} USDT`;
    }
    if (status === "confirmed") { dispatch({ type: "result", from, text: `Sent ${shown}. Transaction ${hash.slice(0, 12)}…`, unknown: false }); onDone(); }
    else if (status === "failed") { dispatch({ type: "result", from, text: "The wallet processed the message but the transfer didn't go out. Check activity before trying again.", unknown: false }); onDone(); }
    else if (status === "expired") { dispatch({ type: "result", from, text: "The signed message expired without landing. Check activity, then you can try again.", unknown: false }); onDone(); }
    // No onDone here: activity is refreshed only by the user's own tap, which also unlocks the screen.
    else dispatch({ type: "result", from, text: UNKNOWN_RESULT_MESSAGE, unknown: true });
  } catch (e) {
    dispatch({ type: "failed", from, error: await deps.errText(e) });
  }
}
