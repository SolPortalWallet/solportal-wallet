// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit Medium 1 (stale approvals): the rules every pending dApp request follows between the
 * site asking and the wallet signing, kept free of chrome.* so they can be tested on their own.
 *  - a request expires APPROVAL_TTL_MS after it arrived (a bad or missing createdAt counts as expired);
 *  - a request is claimed exactly once before anything is signed, so a double-click, a second
 *    approval window or a replayed message can never sign it twice;
 *  - the preview shown in the window is never trusted at signing time: it is simulated again.
 */
export const APPROVAL_TTL_MS = 60_000;

export const APPROVAL_EXPIRED_MESSAGE = "This request expired after 60 seconds, so nothing was signed. Ask the site to send it again.";
export const APPROVAL_ALREADY_DECIDED_MESSAGE = "This request was already approved or rejected.";

/** True when a request created at `createdAt` may no longer be approved at `now`. */
export function approvalExpired(createdAt: unknown, now: number = Date.now()): boolean {
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return true;
  // A createdAt in the future (clock moved back, tampered state) is not trusted either.
  if (createdAt > now + 5_000) return true;
  return now - createdAt > APPROVAL_TTL_MS;
}

/**
 * In-memory claim set. JavaScript runs one task at a time, so `tryClaim` (no await inside) is
 * atomic within the service worker: of two decide messages racing for one request, exactly one
 * wins. The claim is also written to the stored request (`claimed`) so a woken worker sees it.
 */
export class ApprovalClaims {
  private readonly held = new Set<string>();

  tryClaim(id: string): boolean {
    if (this.held.has(id)) return false;
    this.held.add(id);
    return true;
  }

  release(id: string): void {
    this.held.delete(id);
  }

  has(id: string): boolean {
    return this.held.has(id);
  }
}
