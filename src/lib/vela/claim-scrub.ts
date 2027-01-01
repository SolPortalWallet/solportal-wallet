// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim-link secret hygiene, shared by the browser and the server (no imports, safe anywhere).
 *
 * A claim link's secret lives in the URL fragment (#...). Browsers never send a fragment in a
 * request, but it can still leak through code that reads location.href: error reports, analytics,
 * logs. Everything that reports a URL or an error text passes it through scrubSecrets first.
 */

/**
 * Claim fragment payloads: Solana "c1" + network letter + base58 seed, Telegram GRAM
 * "t1" + network letter + 43-char base64url seed (ton-claim-link.ts), Ethereum
 * "e1m" + 43-char base64url key (eth-claim-link.ts), BNB Chain "b1m" +
 * 43-char base64url key (bnb-claim-link.ts), and Bitcoin "x1m" +
 * 43-char base64url key (btc-claim-link.ts).
 */
export const CLAIM_SECRET_PATTERN = /\b(?:c1[md][1-9A-HJ-NP-Za-km-z]{30,50}|t1[mt][A-Za-z0-9_-]{43}|e1m[A-Za-z0-9_-]{43}|b1m[A-Za-z0-9_-]{43}|x1m[A-Za-z0-9_-]{43})\b/g;

/** Drops any #fragment from a URL string. */
export function stripUrlFragment(url: string): string {
  const i = url.indexOf("#");
  return i < 0 ? url : url.slice(0, i);
}

/**
 * Removes anything that could be a claim secret from free text (error messages, stacks, URLs):
 * - every URL fragment ("https://x/claim#abc" -> "https://x/claim#[redacted]", "/claim#abc" too);
 * - any bare claim payload ("c1m<base58>", "t1t<base64url>", "e1m<base64url>", "b1m<base64url>", "x1m<base64url>").
 */
export function scrubSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/(#)[^\s"'<>)\]]+/g, "$1[redacted]")
    .replace(CLAIM_SECRET_PATTERN, "[redacted]");
}

/**
 * Inline script that runs in <head> before any other script (analytics, crash reporter, the app).
 * On /claim, /claim-ton, /claim-eth, /claim-bnb and /claim-btc it moves the fragment into a non-enumerable window property the claim
 * page reads once, then removes it from the address bar with history.replaceState. Nothing is
 * stored. Telegram Mini App launch params (#tgWebApp…) are not a claim secret and are left alone.
 * It also tells Vercel Web Analytics to drop fragments from every URL it reports.
 */
export const CLAIM_FRAGMENT_GUARD_JS =
  "(function(){try{var l=window.location;" +
  "if(/^\\/(?:claim|claim-ton|claim-eth|claim-bnb|claim-btc)\\/?$/.test(l.pathname)&&l.hash.length>1&&l.hash.indexOf('#tgWebApp')!==0){" +
  "Object.defineProperty(window,'__spClaim',{value:l.hash.slice(1),configurable:true,writable:true,enumerable:false});" +
  "history.replaceState(history.state,'',l.pathname+l.search);}" +
  "}catch(e){}" +
  "window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};" +
  "window.va('beforeSend',function(ev){try{if(ev&&typeof ev.url==='string'){var i=ev.url.indexOf('#');if(i>=0)ev.url=ev.url.slice(0,i);}}catch(e){}return ev;});" +
  "})();";

/** Reads the claim fragment the head guard stashed (or the live hash as a fallback), once, and forgets it. */
export function takeClaimFragment(w: { location: { pathname: string; search: string; hash: string }; history: { replaceState: (s: unknown, t: string, u: string) => void; state: unknown } } & Record<string, unknown>): string | null {
  let value: string | null = null;
  const stashed = w.__spClaim;
  if (typeof stashed === "string" && stashed) value = stashed;
  try {
    delete w.__spClaim;
  } catch {
    w.__spClaim = undefined;
  }
  if (!value && w.location.hash.length > 1) value = w.location.hash.slice(1);
  if (w.location.hash) {
    try {
      w.history.replaceState(w.history.state, "", w.location.pathname + w.location.search);
    } catch {
      /* the page still works; the fragment stays in the address bar */
    }
  }
  return value;
}
