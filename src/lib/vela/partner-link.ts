// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Client helpers for /partner/link: a private, read-only stats link for a partner who doesn't use Telegram.
 * The link is https://app.solportalwallet.com/partner/link#k=<key>. The key sits in the URL fragment, which
 * browsers never send to the server or put in a Referer, and the page POSTs it to /api/partner/link-stats.
 */

export const PARTNER_KEY_HEADER = "x-partner-key";

/** Keys from scripts/partner-link-key.mjs are 32 random bytes in base64url (43 chars). Allow a little room. */
const KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function isWellFormedPartnerKey(value: unknown): value is string {
  return typeof value === "string" && KEY_RE.test(value);
}

/** The key from a location hash ("#k=<key>"), or null. Query strings are ignored on purpose. */
export function partnerKeyFromHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const k = params.get("k")?.trim() ?? "";
  return isWellFormedPartnerKey(k) ? k : null;
}

/** True for the /partner/link page (server.ts adds no-referrer and noindex headers to it). */
export function isPartnerLinkPath(url: string): boolean {
  try {
    return /^\/partner\/link\/?$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
