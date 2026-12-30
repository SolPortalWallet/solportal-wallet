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

/** Approval-spam caps: one hostile connected site must not stack windows. */
export const MAX_PENDING_APPROVALS = 3;
export const MAX_PENDING_PER_ORIGIN = 1;
export const APPROVAL_TOO_MANY_MESSAGE =
  "Too many pending SolPortal requests. Decide or close the open request first, then ask the site to send it again.";

export type PendingLike = {
  id: string;
  origin: string;
  tabId: number;
  /** Canonical method+params fingerprint, built by the caller. */
  fingerprint: string;
  createdAt: unknown;
  claimed?: boolean;
};

export type PendingAdmission = {
  admit: boolean;
  /** Unclaimed expired pendings to reject/close before deciding. */
  sweepIds: string[];
  reason: "ok" | "duplicate" | "origin-cap" | "total-cap";
};

/**
 * Pure admission rule for a new dApp approval. Expired unclaimed pendings are
 * swept first (freeing their slots); claimed (being decided) pendings are never
 * swept and never count against the caps. Then: identical origin+tab+request
 * already pending is a duplicate, at most 1 unclaimed per origin, at most 3
 * unclaimed total.
 */
export function pendingAdmission(
  pendings: readonly PendingLike[],
  candidate: Pick<PendingLike, "origin" | "tabId" | "fingerprint">,
  now: number = Date.now(),
): PendingAdmission {
  const sweepIds: string[] = [];
  const live: PendingLike[] = [];
  for (const p of pendings) {
    if (!p.claimed && approvalExpired(p.createdAt, now)) sweepIds.push(p.id);
    else if (!p.claimed) live.push(p);
  }
  if (live.some((p) => p.origin === candidate.origin && p.tabId === candidate.tabId && p.fingerprint === candidate.fingerprint))
    return { admit: false, sweepIds, reason: "duplicate" };
  if (live.filter((p) => p.origin === candidate.origin).length >= MAX_PENDING_PER_ORIGIN)
    return { admit: false, sweepIds, reason: "origin-cap" };
  if (live.length >= MAX_PENDING_APPROVALS) return { admit: false, sweepIds, reason: "total-cap" };
  return { admit: true, sweepIds, reason: "ok" };
}

/* ---------------- rejection cooldown (audit L1) ---------------- */

/**
 * Approval-popup spam: after a request from an origin is rejected or expires, that origin
 * waits before it may open another approval window. Repeat rejections inside the window
 * escalate. Records are per origin, kept by the caller (extension session storage); a
 * successful approval clears the origin's record. Pure rules, injected clock.
 */
export type RejectionRecord = { origin: string; count: number; lastAt: number };
export const REJECTION_COOLDOWNS_MS = [15_000, 60_000, 300_000] as const;
/** Rejections older than this no longer escalate. */
export const REJECTION_MEMORY_MS = 10 * 60_000;

export function rejectionCooldownMs(count: number): number {
  return REJECTION_COOLDOWNS_MS[Math.min(Math.max(count, 1), REJECTION_COOLDOWNS_MS.length) - 1]!;
}

/** Milliseconds the origin must still wait, 0 when it may ask again. */
export function cooldownRemainingMs(records: readonly RejectionRecord[], origin: string, now: number = Date.now()): number {
  const r = records.find((x) => x.origin === origin);
  if (!r || !Number.isFinite(r.lastAt) || r.lastAt > now) return 0;
  return Math.max(0, r.lastAt + rejectionCooldownMs(r.count) - now);
}

/** Record one rejection/expiry for an origin; stale records are pruned. */
export function recordRejection(records: readonly RejectionRecord[], origin: string, now: number = Date.now()): RejectionRecord[] {
  const kept = records.filter((r) => r.origin !== origin && now - r.lastAt < REJECTION_MEMORY_MS);
  const prev = records.find((r) => r.origin === origin);
  const count = prev && now - prev.lastAt < REJECTION_MEMORY_MS ? prev.count + 1 : 1;
  return [...kept, { origin, count, lastAt: now }];
}

export function clearRejections(records: readonly RejectionRecord[], origin: string): RejectionRecord[] {
  return records.filter((r) => r.origin !== origin);
}

export function cooldownMessage(remainingMs: number): string {
  const secs = Math.max(1, Math.ceil(remainingMs / 1000));
  return `SolPortal is pausing requests from this site after the last one was rejected or expired. Try again in ${secs} seconds. Nothing was signed.`;
}
