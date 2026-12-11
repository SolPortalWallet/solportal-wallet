// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Bounded retries for decoration images. On device in Telegram's WebView a same-origin
 * picture can fail once (a network blip, or the service worker's cache-first fetch
 * rejecting during a deploy) and then load fine on the next screen: the GRAM/TON logo
 * showed initials on TON Home and the real logo in Market a minute later, and the
 * engraved Assets art fell back to a glyph while the same files loaded in More. One
 * error must not be permanent, and a genuinely missing picture must still fail soft
 * quickly: two retries, then the caller's clean fallback. Same-origin retries carry a
 * cache-busting query so a bad service-worker or HTTP cache entry cannot answer again;
 * remote URLs are retried untouched (a query could break a signed logo URL).
 */
export const IMAGE_RETRY_DELAYS_MS = [700, 2_500] as const;

export function imageRetrySrc(src: string, attempt: number): string {
  if (attempt <= 0 || !src.startsWith("/")) return src;
  return `${src}${src.includes("?") ? "&" : "?"}sp-img-retry=${attempt}`;
}

/** Delay before the next attempt after `attempt` failures, or null when retries are spent. */
export function imageRetryDelayMs(attempt: number): number | null {
  return IMAGE_RETRY_DELAYS_MS[attempt] ?? null;
}
