// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Executing one native TON transfer from the browser: fresh state, one signed broadcast,
 * poll for the landed transaction. Extracted from the TON send panel so the reverse
 * cross-chain deposit (ton.ton -> sol.sol) sends through exactly the same path as a plain
 * send — same 75 GRAM signer cap, fee reserve, bounce table and confirmation rule.
 *
 * The rule that must not bend: an ambiguous broadcast is never retried or rebuilt. The signed
 * message expires in 120 seconds and the poll resolves it as confirmed, failed, expired or
 * unknown; unknown means it may have gone through, and only a person looking at activity
 * decides what happens next. Errors thrown from executeTonTransfer are all pre-broadcast
 * (or an explicit upstream refusal), so a throw means nothing was sent.
 */
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import {
  TON_BROADCAST_NOT_SENT, TON_FEE_RESERVE_NANO, TON_SEND_CAP_NANO, TON_SEND_CAP_TON, checkTonComment,
  checkTonRecipient, isOwnTonAddress, tonBalanceCheck, tonBounceFlag, tonConfirmation, tonMatchingTx, tonValidUntil,
  type TonAccountState, type TonBroadcastResult, type TonLandedTx,
} from "@/lib/vela/ton-send";

export type TonWalletState = {
  state: TonAccountState;
  balanceNano: string;
  seqno: number;
  lastLt: string;
  syncUtime: number | null;
  destinationState: TonAccountState | null;
};

/** One /api/ton-send call. Injectable so tests never touch the network. */
export type TonSendApi = (body: Record<string, unknown>) => Promise<unknown>;

/** estimateBody carries a zero signature; bodyHash binds confirmation. The signed body itself never leaves the keystore except inside the broadcast BoC. */
export type SignedTonMessage = { boc: string; estimateBody: string; bodyHash: string; initCode: string | null; initData: string | null; from: string };

/**
 * The fee estimate, fail-closed. Only the zero-signature estimate body is sent (the server
 * refuses anything else and estimates with ignore_chksig), so the estimator can never
 * broadcast the send. A missing/malformed estimate is retried briefly — anonymous
 * Toncenter is about 1 rps and the state reads just spent calls — then the send is refused
 * before broadcast rather than skipping the fee ceiling the review screen promised.
 */
export async function checkedTonFeeNano(
  api: TonSendApi, address: string, signed: SignedTonMessage, sleep: (ms: number) => Promise<void>,
): Promise<bigint> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(1_100);
    const fee = (await api({ action: "fee", address, body: signed.estimateBody, initCode: signed.initCode, initData: signed.initData }).catch(() => null)) as { feeNano?: unknown } | null;
    if (typeof fee?.feeNano === "string" && /^\d{1,40}$/.test(fee.feeNano)) return BigInt(fee.feeNano);
  }
  throw new Error("Couldn't check the TON network fee, so nothing was sent. Try again in a minute.");
}

export type TonTransferDeps = {
  api?: TonSendApi;
  sign?: (args: {
    destination: string;
    amountNano: bigint;
    bounce: boolean;
    comment: string | null;
    seqno: number;
    validUntil: number;
    deploy: boolean;
  }) => Promise<SignedTonMessage>;
  sleep?: (ms: number) => Promise<void>;
  nowSeconds?: () => number;
};

export const tonSendApi: TonSendApi = async (body) => {
  const res = await fetch("/api/ton-send", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => null)) as { error?: string; code?: unknown; outcome?: unknown } | null;
  // The structured pre-broadcast budget denial, and only that exact shape:
  // a broadcast request, HTTP 429, the server's not-sent code and outcome
  // together. A bare 429 (a proxy, a stale bundle's server), any other
  // status, or a lost answer proves nothing and must stay an error the
  // broadcast caller reads as unknown.
  if (body.action === "broadcast" && res.status === 429 && j?.code === TON_BROADCAST_NOT_SENT && j?.outcome === "not_sent")
    return { outcome: "not_sent" };
  // Not-sent under any other shape (a 200 included) is not the server's
  // denial and proves nothing.
  if (!res.ok || !j || j.outcome === "not_sent") throw new Error(j?.error ?? "TON service didn't answer. Nothing was sent.");
  return j;
};

/** Plain words for the provably-not-sent budget denial. A later attempt re-reviews and re-signs; nothing here resends. */
export const TON_NOT_SENT_MESSAGE = "Too many TON requests right now. Nothing was sent — wait a minute, then try again.";
/** Plain words for the explicit upstream refusal ("rejected" in broadcastTonBoc): nothing was sent. Same text as before. */
export const TON_REJECTED_MESSAGE = "TON refused the message. Nothing was sent.";

/**
 * Optional pre-broadcast hook for execute callers. Called at most once, with exactly the
 * seqno and validUntil that were signed, after every pre-broadcast check and immediately
 * before the one broadcast. A throw (or rejection) aborts before broadcast: nothing is sent.
 * It sees nothing else (no body, recipient, amount or key) and changes nothing that is signed.
 */
export type TonBeforeBroadcast = (signed: { seqno: number; validUntil: number }) => void | Promise<void>;

/**
 * One broadcast attempt, never retried. "not_sent" only for the server's
 * structured pre-upstream budget denial (tonSendApi above); "rejected" only
 * for its explicit upstream refusal; a thrown/lost/malformed answer is
 * "unknown" — it may have landed, so callers poll and never resend.
 */
export async function broadcastTonBoc(api: TonSendApi, boc: string): Promise<TonBroadcastResult> {
  const r = (await api({ action: "broadcast", boc }).catch(() => null)) as { outcome?: unknown } | null;
  return r?.outcome === "accepted" || r?.outcome === "rejected" || r?.outcome === "not_sent" ? r.outcome : "unknown";
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type TonTransferInput = {
  /** This wallet's friendly TON address. */
  from: string;
  /** Friendly (EQ…/UQ…) destination; the raw form is refused. */
  destination: string;
  amountNano: bigint;
  /** Public comment, or null/omitted. The reverse swap deposit passes none: its memo must be null. */
  comment?: string | null;
};

/** A transfer checked against fresh wallet state, ready to show on a review screen. */
export type PreparedTonTransfer = {
  from: string;
  to: string;
  bounceable: boolean;
  amountNano: bigint;
  comment: string | null;
  state: TonWalletState;
};

function checkedInput(input: TonTransferInput): { to: string; bounceable: boolean; comment: string | null } {
  const check = checkTonRecipient(input.destination);
  if (!check.ok) throw new Error(check.error);
  if (isOwnTonAddress(input.from, check.address)) throw new Error("That's this wallet's own TON address.");
  if (input.amountNano <= 0n) throw new Error("Enter an amount in GRAM, up to 9 decimals.");
  if (input.amountNano > TON_SEND_CAP_NANO) throw new Error(`Beta cap: up to ${TON_SEND_CAP_TON} GRAM per send.`);
  const c = checkTonComment(input.comment ?? null);
  if (!c.ok) throw new Error(c.error);
  return { to: check.address, bounceable: check.bounceable, comment: c.comment };
}

async function freshState(api: TonSendApi, from: string, destination: string, amountNano: bigint): Promise<TonWalletState> {
  const state = (await api({ action: "state", address: from, destination })) as TonWalletState;
  if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send.");
  const bal = tonBalanceCheck(amountNano, BigInt(state.balanceNano));
  if (!bal.ok) throw new Error(bal.error);
  return state;
}

/** Validate and check fresh state (frozen, balance plus fee reserve) without signing anything. */
export async function prepareTonTransfer(input: TonTransferInput, deps: TonTransferDeps = {}): Promise<PreparedTonTransfer> {
  const { to, bounceable, comment } = checkedInput(input);
  const state = await freshState(deps.api ?? tonSendApi, input.from, to, input.amountNano);
  return { from: input.from, to, bounceable, amountNano: input.amountNano, comment, state };
}

export type TonTransferPhase = "signing" | "sending" | "confirming" | "confirming_unknown";

export type TonTransferResult =
  | { status: "confirmed"; hash: string; lt: string; tx: TonLandedTx }
  | { status: "failed" | "expired" | "unknown" };

let inFlight = false; // one TON transfer at a time, across panels, remounts and double taps

export function tonTransferInFlight(): boolean {
  return inFlight;
}
/** Shared with the USDT jetton client: one TON send of any kind at a time. */
export function beginTonSend(): boolean {
  if (inFlight) return false;
  inFlight = true;
  return true;
}
export function endTonSend(): void {
  inFlight = false;
}

/**
 * Sign and broadcast one transfer, then poll until it resolves. `expectedState` is the state a
 * review screen was built on: a seqno or account state that moved since means another send
 * happened, and this refuses rather than signing over it. Without one, the fresh state read
 * here is the baseline. A throw means nothing was sent (validation, changed wallet, fee over
 * the reserve, explicit refusal); "unknown" means the broadcast may have landed and must
 * never be resent on this evidence.
 */
export async function executeTonTransfer(
  input: TonTransferInput & { expectedState?: TonWalletState; onPhase?: (phase: TonTransferPhase) => void; beforeBroadcast?: TonBeforeBroadcast },
  deps: TonTransferDeps = {},
): Promise<TonTransferResult> {
  if (inFlight) throw new Error("A TON send is already in progress. Nothing was sent.");
  inFlight = true;
  const api = deps.api ?? tonSendApi;
  const sleep = deps.sleep ?? sleepReal;
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  try {
    const { to, bounceable, comment } = checkedInput(input);
    input.onPhase?.("signing");
    // Fresh state again: a seqno that moved since review means another send happened.
    const state = (await api({ action: "state", address: input.from, destination: to })) as TonWalletState;
    if (input.expectedState && (state.seqno !== input.expectedState.seqno || state.state !== input.expectedState.state))
      throw new Error("The wallet changed since review. Nothing was sent — check activity and try again.");
    if (state.state === "frozen") throw new Error("This TON account is frozen, so it can't send.");
    const bal = tonBalanceCheck(input.amountNano, BigInt(state.balanceNano));
    if (!bal.ok) throw new Error(bal.error);
    const validUntil = tonValidUntil(state.syncUtime, nowSeconds());
    const sign = deps.sign ?? (async (args) => (await loadMainnet()).signTonTransfer(args));
    const signed = await sign({
      destination: to,
      amountNano: input.amountNano,
      bounce: tonBounceFlag(bounceable, state.destinationState ?? "uninitialized"),
      comment,
      seqno: state.seqno,
      validUntil,
      deploy: state.state === "uninitialized",
    });
    if (signed.from !== input.from) throw new Error("Wallet mismatch. Nothing was sent.");
    if ((await checkedTonFeeNano(api, input.from, signed, sleep)) > TON_FEE_RESERVE_NANO)
      throw new Error("The estimated network fee is unusually high, so nothing was sent.");
    await input.beforeBroadcast?.({ seqno: state.seqno, validUntil }); // the values just signed; a throw stops here
    input.onPhase?.("sending");
    const outcome = await broadcastTonBoc(api, signed.boc);
    // A lost answer may still have landed: poll below, never resend. Only the
    // structured budget denial is provably not sent, and it stops cleanly.
    if (outcome === "not_sent") throw new Error(TON_NOT_SENT_MESSAGE);
    if (outcome === "rejected") throw new Error(TON_REJECTED_MESSAGE);
    input.onPhase?.(outcome === "accepted" ? "confirming" : "confirming_unknown");
    for (;;) {
      const c = (await api({ action: "confirm", address: input.from, baselineLt: state.lastLt }).catch(() => ({ seqno: null, txs: [], windowComplete: false }))) as { seqno: number | null; txs: TonLandedTx[]; windowComplete?: boolean };
      const matched = tonMatchingTx(c.txs, state.lastLt, to, input.amountNano, signed.bodyHash);
      const status = tonConfirmation({ signedSeqno: state.seqno, currentSeqno: c.seqno, matched: Boolean(matched), validUntil, nowSeconds: nowSeconds(), windowComplete: c.windowComplete === true });
      if (status === "confirmed") return { status, hash: matched!.hash, lt: matched!.lt, tx: matched! };
      if (status !== "pending") return { status };
      await sleep(4_000); // pending, including the extra minute while the seqno read keeps failing
    }
  } finally {
    inFlight = false;
  }
}
