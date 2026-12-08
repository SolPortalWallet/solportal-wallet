// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Browser side of Swap to other chains (SOL -> TON / Ethereum / BNB Chain / Bitcoin / Base coins): same-origin calls
 * to /api/xchain/* and the on-device swap list. The swap list (including the recipient address) lives only in this
 * device's localStorage.
 */
import type { XchainQuote, XchainState, XchainStatus, XchainSwap } from "@/lib/vela/xchain";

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
  constructor(message: string, status: number, reason: string | null) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", ...init });
  } catch {
    throw new XchainError("Network error. Check your connection.", 0, null);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string }) | null;
  if (!res.ok || !body) throw new XchainError(body?.error ?? `Request failed (${res.status})`, res.status, body?.reason ?? null);
  return body;
}

export function fetchXchainQuote(amount: string, ref: string | null, signal?: AbortSignal, to?: string): Promise<{ quote: XchainQuote; at: number }> {
  return call("/api/xchain/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount, ref, ...(to ? { to } : {}) }), signal });
}

export function createXchainSwap(input: { amount: string; recipientAddress: string; refundAddress: string; ref: string | null; to?: string }): Promise<{ swap: XchainSwap; quote: XchainQuote; ref: string | null }> {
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
