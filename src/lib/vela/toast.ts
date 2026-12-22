// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Toast lifecycle rule (2026-12-22): every shown message is its own
 * instance. Re-showing the identical words — tapping a second coin whose
 * mint or decimals can't be proven — is a new instance with a fresh
 * expiry, never the first tap's leftover timer. Clearing keeps the
 * sequence so a later message can never reuse an earlier instance.
 * The shell owns the timer and the dismiss tap; surfaces that move the
 * user on (Market tab/network/search, a proven coin opening, leaving by
 * the bottom nav) clear the toast instead of overlaying the next list.
 */

/** How long a toast stays before the shell clears it. */
export const TOAST_MS = 2400;

export function toastInstance(seq: number, toast: string | null): { toast: string | null; toastSeq: number } {
  return { toast, toastSeq: toast === null ? seq : seq + 1 };
}
