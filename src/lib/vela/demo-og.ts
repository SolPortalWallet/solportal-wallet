// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Share card for the Practice demo link: app.solportalwallet.com/?demo=1&v=2
 *
 * v=2 exists for X: X cached the generic app card for plain ?demo=1 from
 * its fetch before this card shipped (#427), and the demo head then
 * canonicalised to the root while og:url pointed at ?demo=1, so the share
 * object collapsed toward the cached generic card. The v2 URL is a fresh
 * object whose canonical, og:url and og:image all agree (see index.tsx).
 * Same approved art bytes — the endpoint ignores the query. A future card
 * change bumps v again and shares the new URL; plain ?demo=1 may stay
 * cached generic on X.
 *
 * Pure rules only. The root route's head switches to this card only for the
 * exact demo link (#425: exactly one demo param, exact value "1"); every
 * other root visit keeps today's head, so the platform injector still serves
 * the generic app card. The card itself is generic — nothing about the
 * visitor, their wallet or their device can be personalised into it.
 */

export const DEMO_OG_IMAGE = "https://app.solportalwallet.com/api/demo/og?v=2";
export const DEMO_OG_URL = "https://app.solportalwallet.com/?demo=1&v=2";
export const DEMO_OG_TITLE = "SolPortal Demo · Try the Solana Wallet Free, No Sign-Up";
export const DEMO_OG_DESCRIPTION =
  "Try the SolPortal Solana wallet with practice money. No sign-up, no recovery phrase and no real funds at risk — let us prove it to you before you deposit.";
export const DEMO_OG_ALT =
  "Solomon the SolPortal dragon beside the words Try us out. Free demo, no real money, no recovery phrase. No sign up — let us prove it to you.";

/**
 * True only for the exact demo link as the router parsed it. `?demo=1`
 * arrives as the number 1; `?demo=01` and `?demo="1"` stay strings and a
 * repeated demo param is not a scalar, so all of those keep the generic
 * card — the same exactness isDemoLink (demo-link.ts) applies to entering
 * Practice. Other params (ref, network) neither widen nor block it.
 */
export function isDemoShareSearch(search: Record<string, unknown>): boolean {
  return search.demo === 1;
}

/** Full OG/Twitter meta for the demo share; the route adds title/description. */
export function demoShareMeta() {
  return [
    // Tells the platform head injector to keep this card instead of the app-wide one.
    { name: "share-card", content: "route" },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: "SolPortal" },
    { property: "og:title", content: DEMO_OG_TITLE },
    { property: "og:description", content: DEMO_OG_DESCRIPTION },
    { property: "og:url", content: DEMO_OG_URL },
    { property: "og:image", content: DEMO_OG_IMAGE },
    { property: "og:image:secure_url", content: DEMO_OG_IMAGE },
    { property: "og:image:type", content: "image/jpeg" },
    { property: "og:image:alt", content: DEMO_OG_ALT },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: DEMO_OG_TITLE },
    { name: "twitter:description", content: DEMO_OG_DESCRIPTION },
    { name: "twitter:image", content: DEMO_OG_IMAGE },
    { name: "twitter:image:alt", content: DEMO_OG_ALT },
  ];
}
