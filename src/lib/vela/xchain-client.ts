// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Browser side of Swap to other chains (SOL -> TON / Ethereum / BNB Chain / Bitcoin / Base coins): same-origin calls
 * to /api/xchain/* and the on-device swap list. The swap list (including the recipient address) lives only in this
 * device's localStorage.
 */
import { isRetryableQuoteError, type XchainDirection, type XchainQuote, type XchainState, type XchainStatus, type XchainSwap, type XchainTonQuote, type XchainTonSwap, type OtherToSolFromId, type XchainOtherQuote, type XchainOtherSwap } from "@/lib/vela/xchain";

export const XCHAIN_SWAPS_KEY = "solportal.xchain.swaps.v1";
const MAX_LOCAL = 20;

export type LocalSwap = {
  id: string;
  ref: string | null;
  amountSol: string;
  /** Recipient on the target's network (named tonAddress since swaps only went to TON; kept for saved swaps). */
  tonAddress: string;
  depositAddress: string;
  /** depositAmountExact: what was (or is to be) sent. */
  depositAmount: string;
  depositMemo: string | null;
  /** ISO time the deposit address expires. */
  expiresAt: string | null;
  estimatedOut: number | null;
  createdAt: number;
  /** Signature of the SOL deposit, or hash of the TON deposit on a reverse record, once sent. */
  sig: string | null;
  state: XchainState;
  /** Target coin id ("eth.pepe"). Swaps saved before other targets existed have none: GRAM. */
  to?: string;
  /** Which way it ran. Swaps saved before the reverse route have none: sol_to_other. */
  direction?: XchainDirection;
  /** Source coin id. Older swaps have none: sol.sol. */
  from?: string;
  /** Reverse deposit in TON (amountSol stays "0" on a reverse record). */
  amountTon?: string;
  amountDeposit?: string;
  /** Reverse: the Solana recipient. Forward records carry theirs in tonAddress. */
  recipientAddress?: string;
  /** Reverse: the TON refund address. External forward: the named Solana sending address. */
  refundAddress?: string;
  /** Telegram forward order paid from another Solana wallet: no local signature will ever exist. */
  external?: boolean;
  /** Reverse: the SOL floor the order was checked against. */
  minReceived?: number;
  /** Reverse: logical time of the landed TON deposit (sig holds its hash). */
  tonTxLt?: string | null;
  /**
   * How the deposit attempt ended when no confirmed landing came back (either direction).
   * "unknown" may have gone through, so the record must never read as "not sent" or be resent;
   * "failed" / "expired" are evidence the transfer did not land. Kept apart from `state`, which
   * status polling overwrites with the provider's view.
   */
  depositOutcome?: "unknown" | "failed" | "expired";
  /** Client-held status token (L35); older saved swaps have none. */
  statusToken?: string;
};

export class XchainError extends Error {
  readonly status: number;
  readonly reason: string | null;
  /** Route minimum in SOL, when the server's refusal carried one (an amount under the minimum). */
  readonly minAmountSol: number | null;
  /** Route minimum in TON, on a reverse refusal that carried one. Never both. */
  readonly minAmountTon: number | null;
  constructor(message: string, status: number, reason: string | null, minAmountSol: number | null = null, minAmountTon: number | null = null) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.minAmountSol = minAmountSol;
    this.minAmountTon = minAmountTon;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", ...init });
  } catch {
    // Only a call that never got an answer lands here. Every answer the server did send — a too-small
    // amount included — keeps its own words below, so this line really does mean the connection.
    throw new XchainError("Network error. Check your connection.", 0, null);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string; minAmountSol?: unknown; minAmountTon?: unknown }) | null;
  if (!res.ok || !body) {
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
    throw new XchainError(body?.error ?? `Request failed (${res.status})`, res.status, body?.reason ?? null, num(body?.minAmountSol), num(body?.minAmountTon));
  }
  return body;
}

export function fetchXchainQuote(amount: string, ref: string | null, signal?: AbortSignal, to?: string): Promise<{ quote: XchainQuote; at: number }> {
  return call("/api/xchain/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount, ref, ...(to ? { to } : {}) }), signal });
}

/** Waits before each quiet re-ask when the quote route is busy (the server already retried twice itself). */
export const CLIENT_QUOTE_RETRY_MS = [2_000, 4_000] as const;

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/**
 * fetchXchainQuote, but a "route is busy" answer is asked again quietly (up to CLIENT_QUOTE_RETRY_MS.length
 * times) before it surfaces as an error. `onRetry` lets the sheet keep showing "Getting a quote…" meanwhile.
 * Real errors (bad amount, minimum, rate limit, not configured) are thrown at once. Quote only: never a swap.
 */
export function fetchXchainQuoteRetrying(
  amount: string,
  ref: string | null,
  opts: { signal?: AbortSignal; to?: string; onRetry?: (attempt: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; fetchQuote?: typeof fetchXchainQuote } = {},
): Promise<{ quote: XchainQuote; at: number }> {
  const get = opts.fetchQuote ?? fetchXchainQuote;
  return retryBusyQuote(() => get(amount, ref, opts.signal, opts.to), opts);
}

async function retryBusyQuote<T>(
  get: () => Promise<T>,
  opts: { signal?: AbortSignal; onRetry?: (attempt: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> },
): Promise<T> {
  const sleep = opts.sleep ?? abortableSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await get();
    } catch (e) {
      const last = attempt >= CLIENT_QUOTE_RETRY_MS.length;
      if (last || !(e instanceof XchainError) || !isRetryableQuoteError(e.status, e.reason) || opts.signal?.aborted) throw e;
      opts.onRetry?.(attempt + 1);
      await sleep(CLIENT_QUOTE_RETRY_MS[attempt]!, opts.signal);
    }
  }
}

/** Quote error for the sheet. A route still busy after the quiet retries gets a calm line (the quote refreshes on its own); real errors show as they are. */
export function quoteErrorText(e: unknown): string {
  if (e instanceof XchainError && isRetryableQuoteError(e.status, e.reason)) return "This route is busy right now. The quote will refresh in a moment.";
  return e instanceof Error ? e.message : "Quote unavailable";
}

/** expectedOut: the estimate on screen when the user tapped Review (the server refuses to create the order if its quote is already worse). */
export function createXchainSwap(input: {
  amount: string;
  recipientAddress: string;
  refundAddress: string;
  ref: string | null;
  to?: string;
  expectedOut: number;
}): Promise<{ swap: XchainSwap; quote: XchainQuote; ref: string | null; to?: string; recipientAddress?: string; refundAddress?: string; minReceived?: number; statusToken?: string }> {
  return call("/api/xchain/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
}

/* ---------------- reverse route (ton.ton -> sol.sol) ---------------- */

/** The reverse route as every request spells it out. The server refuses any other pairing. */
export const TON_TO_SOL_ROUTE = { direction: "ton_to_sol", from: "ton.ton", to: "sol.sol" } as const;

export type TonToSolQuoteResponse = { quote: XchainTonQuote; at: number; direction: "ton_to_sol"; from: "ton.ton"; to: "sol.sol" };

export type TonToSolSwapResponse = {
  swap: XchainTonSwap;
  quote: XchainTonQuote;
  ref: string | null;
  direction: "ton_to_sol";
  from: "ton.ton";
  to: "sol.sol";
  /** Solana recipient, proven by the server's owner-token status read. */
  recipientAddress: string;
  /** The user's TON refund address. */
  refundAddress: string;
  /** SOL floor: the approved quote less 1%. */
  minReceived: number;
  statusToken?: string;
};

/** Reverse quote: amount in TON, quote.estimatedOut in SOL, quote.minAmountTon the route minimum. */
export function fetchTonToSolQuote(amount: string, ref: string | null, signal?: AbortSignal): Promise<TonToSolQuoteResponse> {
  return call("/api/xchain/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...TON_TO_SOL_ROUTE, amount, ref }), signal });
}

/** fetchTonToSolQuote with the same quiet busy-route retries as the forward quote. Quote only: never a swap. */
export function fetchTonToSolQuoteRetrying(
  amount: string,
  ref: string | null,
  opts: { signal?: AbortSignal; onRetry?: (attempt: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; fetchQuote?: typeof fetchTonToSolQuote } = {},
): Promise<TonToSolQuoteResponse> {
  const get = opts.fetchQuote ?? fetchTonToSolQuote;
  return retryBusyQuote(() => get(amount, ref, opts.signal), opts);
}

/**
 * Create the reverse order. expectedOut is the SOL estimate on screen when the user tapped
 * Review; the server re-quotes, refuses a moved price or over-cap fees, and proves the created
 * order with an owner-token status read before answering. The browser must still run
 * checkTonToSolOrder (xchain-guard) on this reply before signing the TON deposit.
 */
export function createTonToSolSwap(input: {
  /** TON amount, decimal string. */
  amount: string;
  /** The user's Solana address. */
  recipientAddress: string;
  /** The user's TON address. */
  refundAddress: string;
  ref: string | null;
  expectedOut: number;
}): Promise<TonToSolSwapResponse> {
  return call("/api/xchain/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...TON_TO_SOL_ROUTE, ...input }) });
}

/**
 * A reverse swap on this device. It extends LocalSwap so one list holds both directions and
 * old saved swaps keep reading; the legacy fields are pinned (amountSol "0", tonAddress the
 * TON refund address, to "sol.sol") and the direction fields carry the truth. A screen must
 * branch on isTonToSolLocalSwap before rendering a record — the forward row would otherwise
 * label it "0 SOL".
 */
export type LocalTonToSolSwap = LocalSwap & {
  direction: "ton_to_sol";
  from: "ton.ton";
  to: "sol.sol";
  amountTon: string;
  /** Solana recipient. */
  recipientAddress: string;
  /** TON refund address (also tonAddress). */
  refundAddress: string;
  minReceived: number;
};

export function isTonToSolLocalSwap(s: LocalSwap): s is LocalTonToSolSwap {
  return s.direction === "ton_to_sol" && s.from === "ton.ton" && s.to === "sol.sol" && typeof s.amountTon === "string";
}

/** Local record for a just-created reverse order, before the TON deposit is sent (sig null). */
export function localTonToSolSwap(r: TonToSolSwapResponse, createdAt = Date.now()): LocalTonToSolSwap {
  return {
    id: r.swap.id,
    ref: r.ref,
    amountSol: "0",
    tonAddress: r.refundAddress,
    depositAddress: r.swap.depositAddress,
    depositAmount: r.swap.depositAmount,
    depositMemo: null,
    expiresAt: r.swap.expiresAt,
    estimatedOut: r.swap.estimatedOut,
    createdAt,
    sig: null,
    state: "awaiting_deposit",
    direction: "ton_to_sol",
    from: "ton.ton",
    to: "sol.sol",
    amountTon: r.swap.depositAmount,
    recipientAddress: r.recipientAddress,
    refundAddress: r.refundAddress,
    minReceived: r.minReceived,
    statusToken: r.statusToken,
  };
}

export function fetchXchainStatus(id: string, statusToken?: string): Promise<{ status: XchainStatus }> {
  return call(`/api/xchain/status?id=${encodeURIComponent(id)}`, {
    headers: statusToken ? { "x-swap-status-token": statusToken } : undefined,
  });
}

/* ---------------- local list ---------------- */

export function readLocalSwaps(): LocalSwap[] {
  try {
    const raw = window.localStorage.getItem(XCHAIN_SWAPS_KEY);
    const list = raw ? (JSON.parse(raw) as LocalSwap[]) : [];
    return Array.isArray(list) ? list.filter((s) => s && typeof s.id === "string") : [];
  } catch {
    return [];
  }
}

export function saveLocalSwap(swap: LocalSwap): void {
  try {
    const list = [swap, ...readLocalSwaps().filter((s) => s.id !== swap.id)].slice(0, MAX_LOCAL);
    window.localStorage.setItem(XCHAIN_SWAPS_KEY, JSON.stringify(list));
  } catch {
    /* storage blocked */
  }
}

export function patchLocalSwap(id: string, patch: Partial<LocalSwap>): void {
  const cur = readLocalSwaps().find((s) => s.id === id);
  if (cur) saveLocalSwap({ ...cur, ...patch });
}

/**
 * Classify a throw from the internal SOL deposit send (audit B-M5). Only evidence counts:
 * a provably expired blockhash is "expired", an on-chain failure is "failed", and the
 * pre-broadcast refusals that say so (locked wallet, wrong sender, cap/plain-transfer checks —
 * all thrown before anything is submitted) return null, meaning nothing was sent. Everything
 * else is "unknown": the first send can drop its answer after the network took the bytes, and
 * the landing loop can time out after broadcast, so an unclassified error may well be a landed
 * deposit. Unknown is tracked and never resent; it must never read as a plain error that
 * invites a second swap.
 */
export function solDepositOutcome(error: unknown): "unknown" | "failed" | "expired" | null {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/blockhash expired/i.test(msg)) return "expired";
  if (/^Transaction failed on mainnet:/.test(msg)) return "failed";
  if (/nothing was sent\.?$/i.test(msg.trim()) || /^Over the beta send limit/.test(msg)) return null;
  return "unknown";
}

/* ---------------- external-deposit reverse (ETH/BNB/BTC -> SOL) ---------------- */
export type OtherToSolQuoteResponse={quote:XchainOtherQuote;at:number;direction:"other_to_sol";from:OtherToSolFromId;to:"sol.sol"};
export type OtherToSolSwapResponse={swap:XchainOtherSwap;quote:XchainOtherQuote;ref:string|null;direction:"other_to_sol";from:OtherToSolFromId;to:"sol.sol";recipientAddress:string;refundAddress:string;minReceived:number;statusToken?:string};
export function fetchOtherToSolQuote(from:OtherToSolFromId,amount:string,ref:string|null,signal?:AbortSignal):Promise<OtherToSolQuoteResponse>{
 return call("/api/xchain/quote",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({direction:"other_to_sol",from,to:"sol.sol",amount,ref}),signal});
}
export function fetchOtherToSolQuoteRetrying(from:OtherToSolFromId,amount:string,ref:string|null,opts:{signal?:AbortSignal;onRetry?:(attempt:number)=>void}={}):Promise<OtherToSolQuoteResponse>{
 return retryBusyQuote(()=>fetchOtherToSolQuote(from,amount,ref,opts.signal),opts);
}
export function createOtherToSolSwap(input:{from:OtherToSolFromId;amount:string;recipientAddress:string;refundAddress:string;ref:string|null;expectedOut:number}):Promise<OtherToSolSwapResponse>{
 return call("/api/xchain/swap",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({direction:"other_to_sol",to:"sol.sol",...input})});
}
export type LocalOtherToSolSwap=LocalSwap&{direction:"other_to_sol";from:OtherToSolFromId;to:"sol.sol";amountDeposit:string;recipientAddress:string;refundAddress:string;minReceived:number;external:true};
export function isOtherToSolLocalSwap(s:LocalSwap):s is LocalOtherToSolSwap{
 return s.direction==="other_to_sol"&&(s.from==="eth.eth"||s.from==="bsc.bnb"||s.from==="btc.btc")&&s.to==="sol.sol"&&typeof (s as LocalOtherToSolSwap).amountDeposit==="string";
}
export function localOtherToSolSwap(r:OtherToSolSwapResponse,createdAt=Date.now()):LocalOtherToSolSwap{
 return {id:r.swap.id,ref:r.ref,amountSol:"0",tonAddress:r.refundAddress,depositAddress:r.swap.depositAddress,depositAmount:r.swap.depositAmount,depositMemo:null,expiresAt:r.swap.expiresAt,estimatedOut:r.swap.estimatedOut,createdAt,sig:null,state:"awaiting_deposit",direction:"other_to_sol",from:r.from,to:"sol.sol",amountDeposit:r.swap.depositAmount,recipientAddress:r.recipientAddress,refundAddress:r.refundAddress,minReceived:r.minReceived,external:true,statusToken:r.statusToken};
}
