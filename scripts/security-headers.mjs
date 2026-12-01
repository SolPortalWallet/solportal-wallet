/**
 * H2: security headers for every response (pages, assets, API), applied at Vercel's edge through
 * the Nitro Vercel preset's `vercel.config.routes` (see vite.config.ts). Not routeRules: this Nitro
 * version emits header-only routeRules without `continue: true`, which would stop Vercel's routing
 * before the server function and break every page.
 *
 * Tuned for what the app actually loads:
 *  - scripts: our bundles, the SSR/TanStack inline bootstrap scripts ('unsafe-inline'; no eval needed),
 *    Vercel Analytics (/_vercel/insights, same origin) and the Grok app-builder extensions script.
 *  - connect: same-origin /api/* (Helius and Jupiter are only called server-side, but are listed so a
 *    future direct call doesn't silently break), devnet public RPC, the Grok app-builder deployer.
 *  - images: token logos come from many https hosts, plus data:/blob: previews.
 *  - frames: the in-app dApp browser embeds arbitrary https dApps (they're sandboxed in the iframe).
 *  - frame-ancestors 'none' + X-Frame-Options DENY: nobody can frame the wallet (clickjacking).
 */

/** @type {Record<string, string[]>} */
export const CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-inline'", "https://grok.com"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:", "https:"],
  "font-src": ["'self'", "data:"],
  "connect-src": [
    "'self'",
    "https://*.helius-rpc.com",
    "wss://*.helius-rpc.com",
    "https://*.jup.ag",
    "https://api.devnet.solana.com",
    "wss://api.devnet.solana.com",
    "https://grok.com",
    "https://app-builder-deployer.grok.com",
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

/** Vercel Build Output routes, placed before Nitro's own: headers on every path, then keep routing. */
export function securityVercelRoutes() {
  return [{ src: "/(.*)", headers: { ...SECURITY_HEADERS }, continue: true }];
}
