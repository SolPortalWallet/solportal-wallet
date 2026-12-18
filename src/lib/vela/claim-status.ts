// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "My claim links" row status. Pure logic (no React, no RPC of its own): the page passes a
 * `read` that returns the one-time account's holdings, and this decides what the row says.
 *
 * - Reads that fail are retried a few times (phones drop the odd request) before the row shows
 *   the real error with a Retry tap.
 * - A link is saved BEFORE its funding transaction lands, so a fresh link reads empty for a few
 *   seconds. Inside FUNDING_GRACE_MS an empty read means "funding not confirmed yet", never "Claimed".
 * - Only the one-time account's PUBLIC address is ever read. Nothing here sees the link secret.
 */
import { claimDust, claimStatus, type ClaimHoldings } from "@/lib/vela/claim-link";

export type ClaimRowStatus =
  | { kind: "checking" }
  | { kind: "blocked" }
  | { kind: "funding" }
  | { kind: "unclaimed" }
  | { kind: "dust" }
  | { kind: "funding-not-found" }
  | { kind: "empty" }
  | { kind: "error"; message: string };

/** A link younger than this that reads empty is still waiting for its funding to confirm. */
export const FUNDING_GRACE_MS = 90_000;
/** Waits between attempts: 4 reads in total, about 10 s, before giving up. */
export const STATUS_RETRY_DELAYS_MS = [1_500, 3_000, 6_000] as const;
/** While a row says "funding", the page checks it again this often. */
export const FUNDING_RECHECK_MS = 5_000;

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Errors that won't change on a retry (a refused method, the devnet-only gate). */
function permanent(message: string): boolean {
  return /\b403\b|method not allowed|devnet-only/i.test(message);
}

/** Short, plain reason for a failed status read, for the row. Never includes anything secret. */
export function statusErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/devnet-only/i.test(raw)) return "devnet-only for now";
  if (/\b403\b|method not allowed|forbidden/i.test(raw)) return "the network refused the request";
  if (/\b429\b|too many requests/i.test(raw)) return "network busy";
  if (/failed to fetch|load failed|networkerror|network error|timed? ?out|abort|unreachable|\b50[234]\b/i.test(raw)) return "network error";
  const oneLine = raw.replace(/\s+/g, " ").trim();
  return oneLine ? oneLine.slice(0, 80) : "unknown error";
}

export type CheckInput = {
  read: () => Promise<ClaimHoldings>;
  createdAt: number;
  takenBack: boolean;
  /** New records only; absent on legacy records (see claim-store.ts). */
  funding?: "pending" | "confirmed";
  charity?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  delays?: readonly number[];
};

/** Reads a link's holdings with retries and returns what its row should say. Never throws. */
export async function checkClaimLinkStatus(input: CheckInput): Promise<ClaimRowStatus> {
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? sleepMs;
  const delays = input.delays ?? STATUS_RETRY_DELAYS_MS;
  const fresh = () => !input.takenBack && now() - input.createdAt < FUNDING_GRACE_MS;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    const more = attempt < delays.length;
    try {
      const holdings = await input.read();
      if (claimDust(holdings, input.charity === true)) return { kind: "dust" };
      if (claimStatus(holdings) === "unclaimed") return { kind: "unclaimed" };
      // Past the grace an empty PENDING record means its funding was never found, never "Claimed":
      // a send error stays pending because landing can be ambiguous. Confirmed and legacy records
      // keep the old reading.
      if (!fresh()) return input.funding === "pending" && !input.takenBack ? { kind: "funding-not-found" } : { kind: "empty" };
      lastError = null;
      if (!more) return { kind: "funding" };
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (!more || permanent(msg)) return { kind: "error", message: statusErrorText(error) };
    }
    await sleep(delays[attempt]!);
  }
  return lastError ? { kind: "error", message: statusErrorText(lastError) } : { kind: "funding" };
}

/** The row's status text. */
export function claimRowLabel(status: ClaimRowStatus | undefined, takenBack: boolean): string {
  switch (status?.kind) {
    case undefined:
    case "checking":
      return "Checking…";
    case "blocked":
      return "Devnet-only for now";
    case "funding":
      return "Confirming funding…";
    case "unclaimed":
      return "Waiting to be claimed";
    case "dust":
      return "Too little to pay its network fee";
    case "funding-not-found":
      return "Funding not found";
    case "empty":
      return takenBack ? "Taken back" : "Claimed";
    case "error":
      return `Can't check: ${status.message}`;
  }
}

/** Copy link and Take back stay available unless the link is known to be empty or blocked. */
export function claimRowActions(status: ClaimRowStatus | undefined): { copy: boolean; takeBack: boolean; retry: boolean } {
  const k = status?.kind;
  return {
    copy: k === "unclaimed" || k === "funding" || k === "error" || k === "funding-not-found",
    takeBack: k === "unclaimed" || k === "error",
    retry: k === "error" || k === "dust" || k === "funding-not-found",
  };
}
