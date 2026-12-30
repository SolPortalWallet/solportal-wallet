// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CSP_DIRECTIVES,
  contentSecurityPolicy,
  documentContentSecurityPolicy,
  generateCspNonce,
  isValidCspNonce,
  SECURITY_HEADERS,
  securityVercelRoutes,
} from "./security-headers.mjs";

const csp = contentSecurityPolicy();
const directiveOf = (policy, name) => policy.split("; ").find((d) => d.startsWith(`${name} `))?.slice(name.length + 1).split(" ") ?? null;
const directive = (name) => directiveOf(csp, name);

test("H2: anti-framing, nosniff, referrer and permissions headers are set", () => {
  assert.equal(SECURITY_HEADERS["X-Frame-Options"], "DENY");
  assert.equal(SECURITY_HEADERS["X-Content-Type-Options"], "nosniff");
  assert.equal(SECURITY_HEADERS["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(SECURITY_HEADERS["Permissions-Policy"], /camera=\(\)/);
  assert.match(SECURITY_HEADERS["Permissions-Policy"], /geolocation=\(\)/);
  assert.deepEqual(directive("frame-ancestors"), ["'none'"]);
});

test("H2: CSP locks down scripts and plugins, keeps what the app loads", () => {
  assert.deepEqual(directive("default-src"), ["'self'"]);
  assert.deepEqual(directive("object-src"), ["'none'"]);
  assert.deepEqual(directive("base-uri"), ["'self'"]);
  const script = directive("script-src");
  assert.deepEqual(script, ["'self'", "'unsafe-inline'"], "edge policy: own origin, plus inline for static public/*.html");
  assert.ok(!script.includes("'unsafe-eval'"), "no eval");
  assert.ok(!script.includes("https:") && !script.includes("*"), "no wildcard script hosts");
  assert.deepEqual(directive("img-src"), ["'self'", "data:", "blob:"], "remote art only through the same-origin privacy proxy");
  assert.ok(directive("frame-src").includes("https:"), "in-app dApp browser");
  const connect = directive("connect-src");
  for (const host of ["'self'", "https://*.jup.ag", "https://*.helius-rpc.com", "https://connect.ton.org"]) assert.ok(connect.includes(host), host);
  assert.ok(!connect.includes("https:") && !connect.includes("*"), "TON Connect adds its bridge host only, never wildcard https");
  assert.doesNotMatch(csp, /grok\.com/, "no grok.com script or connect source");
  assert.match(csp, /upgrade-insecure-requests/);
});

test("H2: the headers are wired into the Vercel output for every path, and routing continues", () => {
  const [route, ...rest] = securityVercelRoutes();
  // Plus no-store for the service worker and static HTML only: a WebView holding
  // either across a deploy asks for hashed chunks that no longer exist.
  assert.deepEqual(rest.map((r) => r.src), ["/sw\\.js", "/(.*\\.html)"]);
  for (const r of rest) {
    assert.equal(r.continue, true);
    assert.deepEqual(r.headers, { "Cache-Control": "no-store" });
  }
  assert.equal(route.src, "/(.*)");
  assert.equal(route.continue, true, "without continue Vercel would stop before the server function");
  assert.equal(route.headers["Content-Security-Policy"], csp);
  const vite = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(vite, /routes:\s*securityVercelRoutes\(\)/);
  assert.doesNotMatch(vite, /routeRules:/, "header-only routeRules stop Vercel routing in this Nitro version");
});

test("CSP nonce: 128 random bits, base64, fresh every call", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const nonce = generateCspNonce();
    assert.ok(isValidCspNonce(nonce), nonce);
    assert.equal(Buffer.from(nonce, "base64").length, 16);
    seen.add(nonce);
  }
  assert.equal(seen.size, 200, "no repeats");
  for (const bad of [undefined, null, "", "abc", "x".repeat(22) + "'", "AAAAAAAAAAAAAAAAAAAAAA==; script-src *", 42]) assert.equal(isValidCspNonce(bad), false, String(bad));
});

test("document CSP: nonce instead of 'unsafe-inline', every other directive identical to the edge policy", () => {
  const nonce = generateCspNonce();
  const doc = documentContentSecurityPolicy(nonce);
  assert.deepEqual(directiveOf(doc, "script-src"), ["'self'", `'nonce-${nonce}'`]);
  assert.doesNotMatch(doc, /script-src[^;]*'unsafe-inline'/);
  assert.doesNotMatch(doc, /'unsafe-eval'|'strict-dynamic'|grok\.com/);
  for (const name of Object.keys(CSP_DIRECTIVES)) {
    if (name === "script-src") continue;
    assert.deepEqual(directiveOf(doc, name), directive(name), name);
  }
  assert.match(doc, /upgrade-insecure-requests$/);
  assert.equal(doc.split("; ").length, csp.split("; ").length);
  assert.notEqual(documentContentSecurityPolicy(generateCspNonce()), doc, "per-request header");
  assert.throws(() => documentContentSecurityPolicy("bad'nonce"), /invalid CSP nonce/);
});

test("edge policy stays a superset of the document policy, so the two can never intersect into a broken page", () => {
  // Vercel lets the function's CSP override the route header; if both ever reached a browser, an inline
  // script must pass both. The edge one allows inline, the document one allows the nonce: same result as
  // the document policy alone. An edge script-src without inline would block TanStack's bootstrap scripts.
  const edgeScript = directive("script-src");
  assert.ok(edgeScript.includes("'unsafe-inline'"));
  const docScript = directiveOf(documentContentSecurityPolicy(generateCspNonce()), "script-src");
  for (const src of docScript) if (!src.startsWith("'nonce-")) assert.ok(edgeScript.includes(src), src);
});

test("the server sends the document CSP with the nonce the router rendered", () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  const router = read("src/router.tsx");
  assert.match(router, /createRequestCspNonce\(\)/);
  assert.match(router, /ssr:\s*\{\s*nonce\s*\}/);
  const nonceModule = read("src/lib/csp-nonce.ts");
  assert.match(nonceModule, /\.server\(\(\)[^=]*=>\s*generateCspNonce\(\)\)/);
  const server = read("src/server.ts");
  assert.match(server, /ctx\.router\.options\.ssr\?\.nonce/);
  assert.match(server, /responseHeaders\.set\("Content-Security-Policy", documentContentSecurityPolicy\(nonce, \{ turnstile \}\)\)/);
  assert.match(server, /createStartHandler\(handler\)/);
});

test("document CSP: Turnstile allowance only when explicitly requested for the fake-counter test", () => {
  const nonce = generateCspNonce();
  const plain = documentContentSecurityPolicy(nonce);
  assert.doesNotMatch(plain, /challenges\.cloudflare\.com/);
  const turnstile = documentContentSecurityPolicy(nonce, { turnstile: true });
  assert.deepEqual(directiveOf(turnstile, "script-src"), ["'self'", `'nonce-${nonce}'`, "https://challenges.cloudflare.com"]);
  assert.ok(directiveOf(turnstile, "connect-src").includes("https://challenges.cloudflare.com"));
  assert.ok(directiveOf(turnstile, "frame-src").includes("https://challenges.cloudflare.com"));
  for (const name of Object.keys(CSP_DIRECTIVES)) {
    if (["script-src", "connect-src", "frame-src"].includes(name)) continue;
    assert.deepEqual(directiveOf(turnstile, name), directive(name), name);
  }
  const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(server, /drop-test/);
  assert.match(server, /dropTestMode\(process\.env, url\.hostname\)/);
  assert.doesNotMatch(server, /VERCEL_ENV === "preview"/, "CSP uses shared dropTestMode predicate, not a partial env copy");
  assert.match(server, /url\.hostname === GIVEAWAY_HOST/, "giveaway Turnstile leg is host-checked");
  assert.doesNotMatch(server, /hostname === "app\.solportalwallet\.com"/, "Turnstile never arms on wallet origin");
});
