// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Presentation helpers for claim-link surfaces. Pure and secret-free by
 * construction: nothing here accepts a claim fragment, so nothing here can
 * leak one into copy, clipboard text or a headline.
 */

/** Name the browser room the saved copy lives in, so storage partitions stop looking like data loss. */
export function claimBrowserRoom(userAgent: string, hasTelegramWebApp = false): string {
  if (hasTelegramWebApp || /Telegram/i.test(userAgent)) return "Telegram's browser";
  if (/Twitter/i.test(userAgent)) return "X's browser";
  if (/FBAN|FBAV/i.test(userAgent)) return "Facebook's browser";
  if (/Instagram/i.test(userAgent)) return "Instagram's browser";
  if (/CriOS|Chrome/i.test(userAgent)) return "Chrome on this device";
  if (/Safari/i.test(userAgent)) return "Safari on this device";
  return "this browser";
}

/** Return Slip: what a receiver copies back when the envelope is empty. No fragment, no secret, ever. */
export function claimReturnSlipMessage(): string {
  return "That envelope was empty — already claimed, or taken back. Seal me another? app.solportalwallet.com/claim-links";
}

/** Payer headline from an already-validated request. Amount/handle come from the fragment parse, never the query. */
export function claimAskHeadline(handle: string | null, amount: string, token: string): string {
  return `${handle ?? "Someone"} asks for ${amount} ${token}`;
}
