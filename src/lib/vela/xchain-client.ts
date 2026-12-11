// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Browser side of Swap to other chains (SOL -> TON / Ethereum / BNB Chain / Bitcoin / Base coins): same-origin calls
 * to /api/xchain/* and the on-device swap list. The swap list (including the recipient address) lives only in this
 * device's localStorage.
 */
import { isRetryableQuoteError, type XchainQuote, type XchainState, type XchainStatus, type XchainSwap } from "@/lib/vela/xchain";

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
  /** Signature of the SOL deposit, once sent. */
  sig: string | null;
  state: XchainState;
  /** Target coin id ("eth.pepe"). Swaps saved before other targets existed have none: GRAM. */
  to?: string;
};

export class XchainError extends Error {
  readonly status: number;
  readonly reason: string | null;
  /** Route minimum in SOL, when the server's refusal carried one (an amount under the minimum). */
  readonly minAmountSol: number | null;
  constructor(message: string, status: number, reason: string | null, minAmountSol: number | null = null) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.minAmountSol = minAmountSol;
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
  const body = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string; minAmountSol?: unknown }) | null;
  if (!res.ok || !body) {
    const min = typeof body?.minAmountSol === "number" && Number.isFinite(body.minAmountSol) && body.minAmountSol > 0 ? body.minAmountSol : null;
    throw new XchainError(body?.error ?? `Request failed (${res.status})`, res.status, body?.reason ?? null, min);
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
export async function fetchXchainQuoteRetrying(
  amount: string,
  ref: string | null,
  opts: { signal?: AbortSignal; to?: string; onRetry?: (attempt: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; fetchQuote?: typeof fetchXchainQuote } = {},
): Promise<{ quote: XchainQuote; at: number }> {
  const get = opts.fetchQuote ?? fetchXchainQuote;
  const sleep = opts.sleep ?? abortableSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await get(amount, ref, opts.signal, opts.to);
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
}): Promise<{ swap: XchainSwap; quote: XchainQuote; ref: string | null; to?: string; recipientAddress?: string; minReceived?: number }> {
  return call("/api/xchain/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
}

export function fetchXchainStatus(id: string): Promise<{ status: XchainStatus }> {
  return call(`/api/xchain/status?id=${encodeURIComponent(id)}`);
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
