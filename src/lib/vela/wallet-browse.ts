// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Helps a phone user with no wallet in their browser: detection plus the wallets' official
 * "browse" deep links. No key-handling imports (the /burn page loads this at startup).
 */

/** True on iPhone / iPad Safari-style browsers (no extension wallets there). */
export function isIosBrowser(ua: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  // iPadOS reports a Mac user agent with touch.
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

export function isMobileBrowser(ua: string, maxTouchPoints = 0): boolean {
  return isIosBrowser(ua, maxTouchPoints) || /Android/i.test(ua);
}

/**
 * Official "browse" deep links that open a page inside the wallet's in-app browser.
 * Phantom: https://docs.phantom.com/phantom-deeplinks/other-methods/browse
 * Solflare: https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
 */
export function walletBrowseLinks(
  pageUrl: string,
  ref: string,
): { phantom: string; solflare: string } {
  const url = encodeURIComponent(pageUrl);
  const r = encodeURIComponent(ref);
  return {
    phantom: `https://phantom.com/ul/browse/${url}?ref=${r}`,
    solflare: `https://solflare.com/ul/v1/browse/${url}?ref=${r}`,
  };
}
