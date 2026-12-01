import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contentSecurityPolicy, SECURITY_HEADERS, securityVercelRoutes } from "./security-headers.mjs";

const csp = contentSecurityPolicy();
const directive = (name) => csp.split("; ").find((d) => d.startsWith(`${name} `))?.slice(name.length + 1).split(" ") ?? null;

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
  assert.ok(script.includes("'self'") && script.includes("https://grok.com"));
  assert.ok(!script.includes("'unsafe-eval'"), "no eval");
  assert.ok(!script.includes("https:") && !script.includes("*"), "no wildcard script hosts");
  assert.ok(directive("img-src").includes("https:"), "token logos from any https host");
  assert.ok(directive("frame-src").includes("https:"), "in-app dApp browser");
  const connect = directive("connect-src");
  for (const host of ["'self'", "https://*.jup.ag", "https://*.helius-rpc.com", "https://app-builder-deployer.grok.com"]) assert.ok(connect.includes(host), host);
  assert.match(csp, /upgrade-insecure-requests/);
});

test("H2: the headers are wired into the Vercel output for every path, and routing continues", () => {
  const [route, ...rest] = securityVercelRoutes();
  assert.equal(rest.length, 0);
  assert.equal(route.src, "/(.*)");
  assert.equal(route.continue, true, "without continue Vercel would stop before the server function");
  assert.equal(route.headers["Content-Security-Policy"], csp);
  const vite = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(vite, /routes:\s*securityVercelRoutes\(\)/);
  assert.doesNotMatch(vite, /routeRules:/, "header-only routeRules stop Vercel routing in this Nitro version");
});
