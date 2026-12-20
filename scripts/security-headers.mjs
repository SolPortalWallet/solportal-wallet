// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * H2: security headers for every response (pages, assets, API), applied at Vercel's edge through
 * the Nitro Vercel preset's `vercel.config.routes` (see vite.config.ts). Not routeRules: this Nitro
 * version emits header-only routeRules without `continue: true`, which would stop Vercel's routing
 * before the server function and break every page.
 *
 * Two policies, identical except for script-src:
 *  - The edge policy (CSP_DIRECTIVES) covers every response, including the static HTML in public/
 *    (privacy, terms, bridge-test) and the ?install=1 page, which carry their own inline scripts, so it
 *    keeps 'unsafe-inline'.
 *  - Server-rendered HTML documents also get documentContentSecurityPolicy(nonce) from the server
 *    function (src/lib/csp-nonce.ts): script-src 'self' 'nonce-<per-request>', no 'unsafe-inline'.
 *    TanStack puts the nonce on every inline script it renders (router option ssr.nonce). Vercel lets a
 *    function's header override the same header from routes; if both ever reached the browser the two
 *    policies intersect, and since the edge policy is a superset of the document policy the result is
 *    still exactly the document policy. Never drop 'unsafe-inline' from the edge policy without also
 *    taking it off HTML documents: a stricter edge header with no inline allowance would break pages.
 *
 * Tuned for what the app actually loads:
 *  - scripts: our bundles, the SSR/TanStack inline bootstrap scripts (nonce on documents; no eval needed)
 *    and Vercel Analytics (/_vercel/insights, same origin). No third-party script hosts: the Grok
 *    app-builder extensions.js is no longer injected on deploys (server/middleware/grok-pwa.ts).
 *  - connect: same-origin /api/* (Helius and Jupiter are only called server-side, but are listed so a
 *    future direct call doesn't silently break), devnet public RPC, and the official TON Connect
 *    bridge (connect.ton.org only: ciphertext and client ids; dApp manifests go through the guarded
 *    /api/ton-connect-manifest route, never a wildcard https:).
 *  - images: remote token/NFT/news art goes through same-origin /api/image, plus data:/blob: previews.
 *  - frames: the in-app dApp browser embeds arbitrary https dApps (they're sandboxed in the iframe).
 *  - frame-ancestors 'none' + X-Frame-Options DENY: nobody can frame the wallet (clickjacking).
 */

/** @type {Record<string, string[]>} */
export const CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-inline'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:"],
  "font-src": ["'self'", "data:"],
  "connect-src": [
    "'self'",
    "https://*.helius-rpc.com",
    "wss://*.helius-rpc.com",
    "https://*.jup.ag",
    "https://api.devnet.solana.com",
    "wss://api.devnet.solana.com",
    "https://connect.ton.org",
  ],
  "frame-src": ["https:"],
  "worker-src": ["'self'", "blob:"],
  "manifest-src": ["'self'"],
  "media-src": ["'self'", "data:", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};

export function contentSecurityPolicy(directives = CSP_DIRECTIVES) {
  return [...Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`), "upgrade-insecure-requests"].join("; ");
}

/** A CSP nonce: 128 random bits, base64. Only these characters may ever reach the header or the HTML. */
const NONCE_RE = /^[A-Za-z0-9+/]{22}={0,2}$/;

export function isValidCspNonce(nonce) {
  return typeof nonce === "string" && NONCE_RE.test(nonce);
}

/** A fresh nonce per server-rendered document, from the platform CSPRNG. */
export function generateCspNonce() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The edge directives with script-src narrowed to our own origin plus this document's nonce. */
export function documentCspDirectives(nonce, options = {}) {
  if (!isValidCspNonce(nonce)) throw new Error("invalid CSP nonce");
  const directives = { ...CSP_DIRECTIVES, "script-src": ["'self'", `'nonce-${nonce}'`] };
  if (options.turnstile) {
    // Closed Public Drop fake-counter test only (src/server.ts gates this to
    // the flag-on Preview/local /drop-test document). Turnstile's script,
    // iframe and verification calls all live on challenges.cloudflare.com;
    // no other document gets the allowance.
    directives["script-src"] = [...directives["script-src"], "https://challenges.cloudflare.com"];
    directives["connect-src"] = [...CSP_DIRECTIVES["connect-src"], "https://challenges.cloudflare.com"];
    directives["frame-src"] = [...CSP_DIRECTIVES["frame-src"], "https://challenges.cloudflare.com"];
  }
  return directives;
}

/** The Content-Security-Policy for one server-rendered HTML document. */
export function documentContentSecurityPolicy(nonce, options = {}) {
  return contentSecurityPolicy(documentCspDirectives(nonce, options));
}

export const PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "serial=()",
  "hid=()",
  "bluetooth=()",
  "interest-cohort=()",
  "publickey-credentials-get=(self)",
  "publickey-credentials-create=(self)",
].join(", ");

/** @type {Record<string, string>} */
export const SECURITY_HEADERS = {
  "Content-Security-Policy": contentSecurityPolicy(),
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": PERMISSIONS_POLICY,
};

/** Vercel Build Output routes, placed before Nitro's own: headers on every path, then keep routing.
 *  The service worker and static HTML also get no-store: either one held in a WebView cache
 *  across a deploy can keep asking for hashed chunks that no longer exist. Hashed /assets/
 *  and API caching are deliberately untouched. */
export function securityVercelRoutes() {
  return [
    { src: "/(.*)", headers: { ...SECURITY_HEADERS }, continue: true },
    { src: "/sw\\.js", headers: { "Cache-Control": "no-store" }, continue: true },
    { src: "/(.*\\.html)", headers: { "Cache-Control": "no-store" }, continue: true },
  ];
}
