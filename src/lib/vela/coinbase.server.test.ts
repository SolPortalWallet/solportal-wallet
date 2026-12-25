// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ed25519 } from "@noble/curves/ed25519.js";
import { PublicKey } from "@solana/web3.js";
import { MemoryRateStore } from "@/lib/rate-store";
import { coinbaseAmountUsd, coinbaseAuthMessage, coinbaseGate } from "@/lib/vela/coinbase";
import { startCoinbaseBuy } from "@/lib/vela/coinbase-client";
import { COINBASE_SESSION_URL, coinbaseConfig, handleCoinbase, handleCoinbaseStatus, coinbaseStatusLogger, trustedCoinbaseClientIp, type CoinbaseDeps, type CoinbaseStatusReason } from "@/lib/vela/coinbase.server";
import { checkMessageToSign } from "../../../extension/src/shared/tx-risk.ts";

const HOST = "solportal-wallet-git-coinbase.example.vercel.app";
const ORIGIN = `https://${HOST}`;
const seed = (n: number) => new Uint8Array(32).fill(n);
const addressOf = (n: number) => new PublicKey(ed25519.getPublicKey(seed(n))).toBase58();
const ME = addressOf(7);
const cdpSeed = seed(9);
const cdpSecret = Buffer.concat([Buffer.from(cdpSeed), Buffer.from(ed25519.getPublicKey(cdpSeed))]).toString("base64");

function env(over: Record<string, string | undefined> = {}) {
  return {
    COINBASE_ONRAMP_STAGING: "1",
    VERCEL_ENV: "preview",
    CDP_API_KEY_ID: "test-key-id",
    CDP_API_KEY_SECRET: cdpSecret,
    COINBASE_ONRAMP_ALLOWLIST: ME,
    ...over,
  };
}

class FakeRedis {
  map = new Map<string, string>();
  down = false;
  async set(key: string, value: string, opts?: { nx?: boolean }) {
    if (this.down) throw new Error("down");
    if (opts?.nx && this.map.has(key)) return null;
    this.map.set(key, value);
    return "OK" as const;
  }
  async getdel(key: string) {
    if (this.down) throw new Error("down");
    const value = this.map.get(key) ?? null;
    this.map.delete(key);
    return value;
  }
}

function harness(over: Partial<CoinbaseDeps> = {}, upstream?: () => Promise<Response>) {
  const redis = new FakeRedis();
  const store = new MemoryRateStore();
  const calls: { url: string; init: RequestInit }[] = [];
  let now = 1_800_000_000_000;
  let counter = 0;
  const deps: CoinbaseDeps = {
    env: env(),
    redis: redis as never,
    rateStore: store,
    logFailureReason: () => {},
    now: () => now,
    randomBytes: (n) => new Uint8Array(n).fill(++counter),
    fetch: (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return upstream ? upstream() : Response.json({ session: { onrampUrl: "https://pay.coinbase.com/buy?sessionToken=one-use" } });
    }) as typeof fetch,
    ...over,
  };
  return { deps, redis, store, calls, advance: (ms: number) => (now += ms), now: () => now };
}

function req(body: unknown, origin = ORIGIN, ip = "203.0.113.9") {
  return new Request(`${ORIGIN}/api/coinbase-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-vercel-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

async function challenge(h: ReturnType<typeof harness>, address = ME, ip?: string, amountUsd = 50) {
  const res = await handleCoinbase(req({ action: "challenge", address, amountUsd }, ORIGIN, ip), h.deps);
  return { res, body: (await res.json()) as { nonce: string; expiresAt: number } };
}

function signedBody(nonce: string, expiresAt: number, over: { address?: string; key?: number; host?: string; expiry?: number; amountUsd?: number; signAmountUsd?: number } = {}) {
  const address = over.address ?? ME;
  const amountUsd = over.amountUsd ?? 50;
  const message = coinbaseAuthMessage({ host: over.host ?? HOST, address, nonce, expiresAt: over.expiry ?? expiresAt, amountUsd: over.signAmountUsd ?? amountUsd });
  const signature = Buffer.from(ed25519.sign(new TextEncoder().encode(message), seed(over.key ?? 7))).toString("base64");
  return { action: "session", address, nonce, signature, amountUsd };
}

test("config: staging Preview only, allowlist required, Ed25519 key only", () => {
  assert.ok(coinbaseConfig(env()));
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING: undefined })), null);
  assert.equal(coinbaseConfig(env({ VERCEL_ENV: "production" })), null, "production refuses even fully set");
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_ALLOWLIST: "" })), null, "missing allowlist never means open");
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_ALLOWLIST: "not-an-address" })), null);
  assert.equal(coinbaseConfig(env({ CDP_API_KEY_SECRET: Buffer.alloc(64, 1).toString("base64") })), null, "public half must match the seed");
  assert.equal(coinbaseConfig(env({ CDP_API_KEY_ID: "" })), null);
  assert.equal(coinbaseConfig(env({ RATE_STORE_FAIL_OPEN: "1" })), null, "fail-open memory fallback disables Coinbase");
});


test("production: exact flag + Vercel production only, both modes refuse, allowlist/open ignored", async () => {
  const prod = (over: Record<string, string | undefined> = {}) => env({ COINBASE_ONRAMP_STAGING: undefined, COINBASE_ONRAMP_PRODUCTION: "1", VERCEL_ENV: "production", COINBASE_ONRAMP_ALLOWLIST: "", ...over });
  assert.equal(coinbaseConfig(prod())?.mode, "production");
  assert.equal(coinbaseConfig(prod({ COINBASE_ONRAMP_ALLOWLIST: "not-an-address", COINBASE_ONRAMP_STAGING_OPEN: "1" }))?.mode, "production");
  assert.equal(coinbaseConfig(prod({ VERCEL_ENV: "preview" })), null, "preview cannot borrow production");
  assert.equal(coinbaseConfig(prod({ VERCEL_ENV: undefined })), null, "local cannot borrow production");
  assert.equal(coinbaseConfig(prod({ COINBASE_ONRAMP_STAGING: "1" })), null, "both flags ambiguous");
  assert.equal(coinbaseConfig(prod({ COINBASE_ONRAMP_PRODUCTION: "true" })), null, "exact 1 only");
  assert.equal(coinbaseConfig(prod({ CDP_API_KEY_SECRET: "" })), null);
  assert.equal(coinbaseConfig(prod({ RATE_STORE_FAIL_OPEN: "1" })), null);
  const h = harness({ env: prod() });
  assert.deepEqual(await handleCoinbaseStatus(h.deps).json(), { enabled: true, mode: "production" });
  const c = await challenge(h, addressOf(8));
  const out = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt, { address: addressOf(8), key: 8 })), h.deps);
  assert.equal(out.status, 200, "any signed wallet can mint in production");
  const bad = harness({ env: prod() });
  const bc = await challenge(bad, addressOf(8));
  assert.equal((await handleCoinbase(req(signedBody(bc.body.nonce, bc.body.expiresAt, { address: addressOf(8), key: 7 })), bad.deps)).status, 401, "wrong key still refuses");
  assert.equal(bad.calls.length, 0);
});

test("staging open: Preview exact 1 only, production/local/garbage never open", () => {
  assert.equal(coinbaseConfig(env())?.stagingOpen, false);
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1" }))?.stagingOpen, true);
  assert.ok(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1", COINBASE_ONRAMP_ALLOWLIST: "" })), "open needs no allowlist");
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1", VERCEL_ENV: "production" })), null, "production+open refuses");
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1", VERCEL_ENV: undefined, NODE_ENV: "production" })), null);
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1", VERCEL_ENV: undefined }))?.stagingOpen, false, "local dev never opens");
  for (const v of ["0", "true", "yes", "*", "all", ""]) {
    assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: v }))?.stagingOpen, false, v);
    assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: v, COINBASE_ONRAMP_ALLOWLIST: "" })), null, `${v} keeps allowlist`);
  }
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING_OPEN: "1", COINBASE_ONRAMP_ALLOWLIST: "not-an-address" })), null, "garbage allowlist still refuses");
  assert.equal(coinbaseConfig(env({ COINBASE_ONRAMP_STAGING: undefined, COINBASE_ONRAMP_STAGING_OPEN: "1" })), null, "open without staging refuses");
});

test("staging open: any signed wallet mints, unsigned and rate limits still refuse", async () => {
  const open = () => harness({ env: env({ COINBASE_ONRAMP_STAGING_OPEN: "1", COINBASE_ONRAMP_ALLOWLIST: "" }) });
  const h = open();
  const c = await challenge(h, addressOf(8));
  const out = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt, { address: addressOf(8), key: 8 })), h.deps);
  assert.equal(out.status, 200, "reviewer wallet not on any list works in open Preview");
  assert.equal(h.calls.length, 1);
  assert.equal(JSON.parse(String(h.calls[0]!.init.body)).destinationAddress, addressOf(8));

  const bad = open();
  const bc = await challenge(bad, addressOf(8));
  const refused = await handleCoinbase(req(signedBody(bc.body.nonce, bc.body.expiresAt, { address: addressOf(8), key: 7 })), bad.deps);
  assert.equal(refused.status, 401, "wrong key still refuses when open");
  assert.deepEqual(await refused.json(), { error: "coinbase-refused" });
  assert.equal(bad.calls.length, 0);

  const limited = open();
  await limited.store.consume(limited.now(), [{ key: "coinbase:se:global", limit: 20, windowMs: 24 * 60 * 60_000, n: 20 }]);
  const lc = await challenge(limited, addressOf(8));
  assert.equal((await handleCoinbase(req(signedBody(lc.body.nonce, lc.body.expiresAt, { address: addressOf(8), key: 8 })), limited.deps)).status, 429, "global breaker still trips when open");
  assert.equal(limited.calls.length, 0);
});

test("status says disabled without env or Redis", async () => {
  assert.deepEqual(await handleCoinbaseStatus({ env: {}, redis: null }).json(), { enabled: false, mode: "staging" });
  const h = harness();
  assert.deepEqual(await handleCoinbaseStatus({ ...h.deps, redis: null }).json(), { enabled: false, mode: "staging" });
  assert.deepEqual(await handleCoinbaseStatus(h.deps).json(), { enabled: true, mode: "staging" });
});

test("status log names one coarse gate privately, public body never changes", async () => {
  const canary = "canary-not-a-real-key";
  const cases: { reason: CoinbaseStatusReason; deps: Partial<CoinbaseDeps> }[] = [
    { reason: "staging-off", deps: { env: env({ COINBASE_ONRAMP_STAGING: undefined }) } },
    { reason: "fail-open", deps: { env: env({ RATE_STORE_FAIL_OPEN: "1" }) } },
    { reason: "env-not-preview", deps: { env: env({ VERCEL_ENV: "production" }) } },
    { reason: "env-not-preview", deps: { env: env({ VERCEL_ENV: undefined, NODE_ENV: "production" }) } },
    { reason: "id-missing", deps: { env: env({ CDP_API_KEY_ID: "  " }) } },
    { reason: "secret-missing", deps: { env: env({ CDP_API_KEY_SECRET: "" }) } },
    { reason: "secret-shape", deps: { env: env({ CDP_API_KEY_SECRET: canary }) } },
    { reason: "allowlist", deps: { env: env({ COINBASE_ONRAMP_ALLOWLIST: "not-an-address" }) } },
    { reason: "redis-missing", deps: { redis: null } },
    { reason: "rate-store-missing", deps: { rateStore: null } },
    { reason: "ok", deps: {} },
  ];
  for (const { reason, deps } of cases) {
    const h = harness();
    const lines: string[] = [];
    const res = handleCoinbaseStatus({ ...h.deps, ...deps, logStatusReason: coinbaseStatusLogger((line) => lines.push(line)) });
    const body = await res.text();
    assert.equal(body, JSON.stringify({ enabled: reason === "ok", mode: "staging" }), reason);
    assert.deepEqual(lines, [`[coinbase] status reason=${reason}`], reason);
    for (const leaked of [canary, "test-key-id", cdpSecret, ME]) {
      assert.ok(!body.includes(leaked) && !lines.join("").includes(leaked), `${reason} leaks nothing`);
    }
  }
});

test("status log dedupes per reason without hiding the first read or a changed gate", async () => {
  const h = harness();
  const lines: string[] = [];
  const logStatusReason = coinbaseStatusLogger((line) => lines.push(line));
  for (let i = 0; i < 5; i++) handleCoinbaseStatus({ ...h.deps, redis: null, logStatusReason });
  assert.deepEqual(lines, ["[coinbase] status reason=redis-missing"], "first read logs, a loop cannot flood");
  handleCoinbaseStatus({ ...h.deps, logStatusReason });
  assert.deepEqual(lines, ["[coinbase] status reason=redis-missing", "[coinbase] status reason=ok"], "a changed gate logs again");
});

test("exact origin only: other sites, extensions and bare scripts are refused", async () => {
  const h = harness();
  for (const origin of ["https://evil.example", "chrome-extension://abc", "https://app.solportalwallet.com"]) {
    assert.equal((await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: 50 }, origin), h.deps)).status, 403, origin);
  }
  const bare = new Request(`${ORIGIN}/api/coinbase-session`, { method: "POST", body: JSON.stringify({ action: "challenge", address: ME, amountUsd: 50 }) });
  assert.equal((await handleCoinbase(bare, h.deps)).status, 403);
});

test("bad addresses and extra fields are refused, not ignored", async () => {
  const h = harness();
  for (const address of ["", "short", "0x1234567890abcdef1234567890abcdef12345678", "EQDz7AtdWnyX2hi9FO3svybgVji2IYp-OQYeVlBPRpA1s2Dz", ` ${ME}`, 42]) {
    assert.equal((await handleCoinbase(req({ action: "challenge", address, amountUsd: 50 }), h.deps)).status, 400, String(address));
  }
  for (const extra of [{ asset: "ETH" }, { destinationNetwork: "base" }, { partnerUserRef: "x" }, { paymentAmount: "1000" }, { clientIp: "203.0.113.9" }]) {
    assert.equal((await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: 50, ...extra }), h.deps)).status, 400, JSON.stringify(extra));
  }
});

test("happy path: real signature, exact Coinbase body and JWT, pinned redirect host", async () => {
  const h = harness();
  const { res, body } = await challenge(h);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(body).sort(), ["expiresAt", "nonce"], "nonce and expiry only, never text to sign");
  assert.ok(![...h.redis.map.keys()].some((k) => k.includes(body.nonce)), "nonce stored hashed");
  const out = await handleCoinbase(req(signedBody(body.nonce, body.expiresAt)), h.deps);
  assert.equal(out.status, 200);
  assert.deepEqual(await out.json(), { url: "https://pay.coinbase.com/buy?sessionToken=one-use" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]!.url, COINBASE_SESSION_URL);
  assert.equal(h.calls[0]!.init.redirect, "error", "JWT never follows a redirect");
  assert.deepEqual(JSON.parse(String(h.calls[0]!.init.body)), {
    destinationAddress: ME,
    purchaseCurrency: "SOL",
    destinationNetwork: "solana",
    paymentAmount: "50.00",
    paymentCurrency: "USD",
    clientIp: "203.0.113.9",
    redirectUrl: `${ORIGIN}/`,
  });
  const jwt = String((h.calls[0]!.init.headers as Record<string, string>).authorization).replace("Bearer ", "");
  const [head, claims, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head!, "base64url").toString()), {
    alg: "EdDSA",
    kid: "test-key-id",
    typ: "JWT",
    nonce: JSON.parse(Buffer.from(head!, "base64url").toString()).nonce,
  });
  assert.match(JSON.parse(Buffer.from(head!, "base64url").toString()).nonce, /^[0-9a-f]{32}$/);
  const c = JSON.parse(Buffer.from(claims!, "base64url").toString());
  assert.equal(c.sub, "test-key-id");
  assert.equal(c.iss, "cdp");
  assert.deepEqual(c.uris, ["POST api.cdp.coinbase.com/platform/v2/onramp/sessions"]);
  assert.equal(c.exp - c.iat, 120);
  assert.ok(ed25519.verify(new Uint8Array(Buffer.from(signature!, "base64url")), new TextEncoder().encode(`${head}.${claims}`), ed25519.getPublicKey(cdpSeed)));
});

test("amount: presets/custom range exact, tamper between challenge, signature and session refuses", async () => {
  for (const ok of [5, 10, 25, 50, 100, 250, 2_500]) assert.equal(coinbaseAmountUsd(ok), ok);
  for (const bad of [0, 4, 2_501, 50.5, Number.NaN, Number.POSITIVE_INFINITY, "50", null, undefined, true, {}]) {
    assert.equal(coinbaseAmountUsd(bad), null, String(bad));
    const h = harness();
    assert.equal((await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: bad }), h.deps)).status, 400, String(bad));
    assert.equal(h.calls.length, 0);
  }
  // Custom amount reaches Coinbase exactly, fee-inclusive paymentAmount form.
  const h = harness();
  const c = await challenge(h, ME, undefined, 75);
  assert.equal((await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt, { amountUsd: 75 })), h.deps)).status, 200);
  const sent = JSON.parse(String(h.calls[0]!.init.body));
  assert.equal(sent.paymentAmount, "75.00");
  assert.equal(sent.paymentCurrency, "USD");
  // Session amount swapped after challenge: binding refuses even with a signature for the swapped amount.
  const swapped = harness();
  const sc = await challenge(swapped, ME, undefined, 50);
  assert.equal((await handleCoinbase(req(signedBody(sc.body.nonce, sc.body.expiresAt, { amountUsd: 250 })), swapped.deps)).status, 401);
  assert.equal(swapped.calls.length, 0);
  // Signature for another amount than the session/challenge amount refuses.
  const forged = harness();
  const fc = await challenge(forged, ME, undefined, 50);
  assert.equal((await handleCoinbase(req(signedBody(fc.body.nonce, fc.body.expiresAt, { amountUsd: 50, signAmountUsd: 250 })), forged.deps)).status, 401);
  assert.equal(forged.calls.length, 0);
  // Missing/extra amount fields refuse, never default.
  const missing = harness();
  assert.equal((await handleCoinbase(req({ action: "challenge", address: ME }), missing.deps)).status, 400);
  const mc = await challenge(missing);
  const noAmount: Record<string, unknown> = { ...signedBody(mc.body.nonce, mc.body.expiresAt) };
  delete noAmount.amountUsd;
  assert.equal((await handleCoinbase(req(noAmount), missing.deps)).status, 400);
  assert.equal(missing.calls.length, 0);
});

test("nonce is one use: replay and parallel double-spend die", async () => {
  const h = harness();
  const a = await challenge(h);
  const body = signedBody(a.body.nonce, a.body.expiresAt);
  const [one, two] = await Promise.all([handleCoinbase(req(body), h.deps), handleCoinbase(req(body), h.deps)]);
  assert.deepEqual([one.status, two.status].sort(), [200, 401]);
  assert.equal((await handleCoinbase(req(body), h.deps)).status, 401, "replay");
  assert.equal(h.calls.length, 1);
});

test("expired, wrong address, wrong host, tampered field, wrong key, malformed signature", async () => {
  const expired = harness();
  const a = await challenge(expired);
  expired.advance(4 * 60_000);
  assert.equal((await handleCoinbase(req(signedBody(a.body.nonce, a.body.expiresAt)), expired.deps)).status, 401);

  for (const make of [
    (n: string, e: number) => signedBody(n, e, { address: addressOf(8), key: 8 }),
    (n: string, e: number) => signedBody(n, e, { host: "evil.example" }),
    (n: string, e: number) => signedBody(n, e, { expiry: e + 1000 }),
    (n: string, e: number) => signedBody(n, e, { key: 8 }),
  ]) {
    const h = harness();
    const c = await challenge(h);
    const res = await handleCoinbase(req(make(c.body.nonce, c.body.expiresAt)), h.deps);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: "coinbase-refused" }, "no allowlist oracle before the signature verifies");
    assert.equal(h.calls.length, 0);
  }
  const h = harness();
  const c = await challenge(h);
  const bad = { ...signedBody(c.body.nonce, c.body.expiresAt), signature: Buffer.alloc(63).toString("base64") };
  assert.equal((await handleCoinbase(req(bad), h.deps)).status, 400);
});

test("a challenge for another host cannot be spent here", async () => {
  const h = harness();
  const other = "https://other.example.vercel.app";
  const res = await handleCoinbase(
    new Request(`${other}/api/coinbase-session`, { method: "POST", headers: { origin: other }, body: JSON.stringify({ action: "challenge", address: ME, amountUsd: 50 }) }),
    h.deps,
  );
  const body = (await res.json()) as { nonce: string; expiresAt: number };
  assert.equal((await handleCoinbase(req(signedBody(body.nonce, body.expiresAt)), h.deps)).status, 401);
});

test("Redis missing or down refuses; valid non-allowlisted signature refuses", async () => {
  const h = harness();
  assert.equal((await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: 50 }), { ...h.deps, redis: null })).status, 503);
  h.redis.down = true;
  assert.equal((await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: 50 }), h.deps)).status, 503);

  const reasons: string[] = [];
  const g = harness({ logFailureReason: (r) => reasons.push(r) });
  const c = await challenge(g, addressOf(8));
  const refusedRes = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt, { address: addressOf(8), key: 8 })), g.deps);
  assert.equal(refusedRes.status, 401);
  // After a verified signature the signer may learn its own wallet is not on the
  // staging test list; that is the CDP reviewer case, not an outage.
  assert.deepEqual(await refusedRes.json(), { error: "coinbase-not-allowlisted" });
  assert.deepEqual(reasons, ["session-not-allowlisted"]);
  assert.equal(g.calls.length, 0, "Coinbase is never called for a non-allowlisted wallet");
});

test("challenge, session and global limits trip", async () => {
  const h = harness();
  for (let i = 0; i < 5; i++) assert.equal((await challenge(h)).res.status, 200);
  assert.equal((await challenge(h)).res.status, 429, "5 challenges per IP+address per 10 minutes");

  const s = harness();
  await s.store.consume(s.now(), [{ key: "coinbase:se:global", limit: 20, windowMs: 24 * 60 * 60_000, n: 20 }]);
  const c = await challenge(s);
  assert.equal((await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt)), s.deps)).status, 429, "global breaker");
  assert.equal(s.calls.length, 0);
});

test("rate store unavailable is a 503 outage, never a fake too-many-tries", async () => {
  // RedisRateStore denies with this failedKey on error/timeout (300ms shared
  // default). One cold first click must not read as a spent rate limit.
  const unavailable = {
    backend: "redis" as const,
    consume: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
    peek: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
    reset: () => {},
  };

  const challengeReasons: string[] = [];
  const ch = harness({ rateStore: unavailable as never, logFailureReason: (r) => challengeReasons.push(r) });
  const challengeRes = await handleCoinbase(req({ action: "challenge", address: ME, amountUsd: 50 }), ch.deps);
  assert.equal(challengeRes.status, 503);
  assert.deepEqual(await challengeRes.json(), { error: "coinbase-unavailable" });
  assert.deepEqual(challengeReasons, ["challenge-rate-store"]);
  assert.equal(ch.calls.length, 0);

  const sessionReasons: string[] = [];
  const se = harness({ logFailureReason: (r) => sessionReasons.push(r) });
  const c = await challenge(se);
  assert.equal(c.res.status, 200);
  se.deps.rateStore = unavailable as never;
  const sessionRes = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt)), se.deps);
  assert.equal(sessionRes.status, 503);
  assert.deepEqual(await sessionRes.json(), { error: "coinbase-unavailable" });
  assert.deepEqual(sessionReasons, ["session-rate-store"]);
  assert.equal(se.calls.length, 0, "Coinbase is never called when the rate store is down");
});

test("session limit: five an hour per address", async () => {
  const h = harness();
  // Pre-spend the address session budget the way the handler keys it, then a real signed try.
  const { createHash } = await import("node:crypto");
  const key = `coinbase:se:addr:${createHash("sha256").update(ME).digest("hex")}`;
  await h.store.consume(h.now(), [{ key, limit: 5, windowMs: 60 * 60_000, n: 5 }]);
  const c = await challenge(h);
  assert.equal((await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt)), h.deps)).status, 429);
});

test("upstream 4xx/429/5xx/timeout and wrong host are one generic error", async () => {
  for (const upstream of [
    async () => new Response("secret detail", { status: 400 }),
    async () => new Response("", { status: 429 }),
    async () => new Response("", { status: 500 }),
    async () => { throw new Error("timeout"); },
    async () => Response.json({ session: { onrampUrl: "https://pay.coinbase.com.evil.example/buy" } }),
    async () => Response.json({ session: { onrampUrl: "http://pay.coinbase.com/buy" } }),
    async () => Response.json({ session: { onrampUrl: "https://pay.coinbase.com:8443/buy" } }),
    async () => new Response(JSON.stringify({ session: { onrampUrl: "https://pay.coinbase.com/buy" }, pad: "x".repeat(20_000) })),
  ]) {
    const h = harness({}, upstream);
    const c = await challenge(h);
    const res = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt)), h.deps);
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: "coinbase-error" });
  }
});

test("only logging anywhere is the one coarse status-reason line", () => {
  const server = readFileSync("src/lib/vela/coinbase.server.ts", "utf8");
  assert.equal(server.match(/console\./g)?.length, 1, "exactly one console call in the server");
  assert.ok(server.includes("console.warn(line)"), "and it is the deduped reason logger");
  for (const file of ["src/lib/vela/coinbase-client.ts", "src/components/vela/coinbase-buy.tsx"]) {
    assert.ok(!/console\./.test(readFileSync(file, "utf8")), file);
  }
});

test("canonical message is readable, bound, and not transaction-shaped", () => {
  const message = coinbaseAuthMessage({ host: HOST, address: ME, nonce: "a".repeat(64), expiresAt: 1_800_000_000_000, amountUsd: 50 });
  assert.match(message, /not a transaction and cannot move funds/);
  assert.ok(message.includes(HOST) && message.includes(ME) && message.includes("Solana mainnet") && message.includes("SOL") && message.includes("Amount: 50 USD"));
  const check = checkMessageToSign(new TextEncoder().encode(message));
  assert.equal(check.ok, true);
});

test("client builds its own message and refuses a server message that differs", async () => {
  const nonce = "b".repeat(64);
  const expiresAt = 1_800_000_060_000;
  let signed: Uint8Array | null = null;
  const fake = (extra: Record<string, unknown>) =>
    (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return body.action === "challenge"
        ? Response.json({ nonce, expiresAt, ...extra })
        : Response.json({ url: "https://pay.coinbase.com/buy?x=1" });
    }) as typeof fetch;
  const deps = { now: () => 1_800_000_000_000, sign: (m: Uint8Array) => ((signed = m), ed25519.sign(m, seed(7))) };
  assert.equal(await startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, { ...deps, fetch: fake({}) }), "https://pay.coinbase.com/buy?x=1");
  assert.equal(new TextDecoder().decode(signed!), coinbaseAuthMessage({ host: HOST, address: ME, nonce, expiresAt, amountUsd: 50 }));
  await assert.rejects(startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, { ...deps, fetch: fake({ message: "sign this instead" }) }));
});

test("client single-flight: concurrent starts share one challenge, signature and session", async () => {
  const expiresAt = 1_800_000_060_000;
  let challenges = 0;
  let sessions = 0;
  let signs = 0;
  let nonceSeq = 0;
  const fake = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    await new Promise((r) => setTimeout(r, 5));
    if (body.action === "challenge") {
      challenges++;
      return Response.json({ nonce: String(++nonceSeq).padStart(64, "c"), expiresAt });
    }
    sessions++;
    return Response.json({ url: "https://pay.coinbase.com/buy?x=1" });
  }) as typeof fetch;
  const deps = { now: () => 1_800_000_000_000, fetch: fake, sign: (m: Uint8Array) => (signs++, ed25519.sign(m, seed(7))) };
  const [a, b] = await Promise.all([startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, deps), startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, deps)]);
  assert.equal(a, "https://pay.coinbase.com/buy?x=1");
  assert.equal(b, a);
  assert.deepEqual([challenges, signs, sessions], [1, 1, 1], "duplicate never reaches the single-use nonce");
  // Sequential retry after settle is a fresh run with a fresh nonce.
  assert.equal(await startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, deps), a);
  assert.deepEqual([challenges, signs, sessions], [2, 2, 2]);
});

test("client single-flight: failure clears the flight so retry works", async () => {
  const expiresAt = 1_800_000_060_000;
  let fail = true;
  const fake = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.action === "challenge") return Response.json({ nonce: "d".repeat(64), expiresAt });
    return fail ? Response.json({}, { status: 401 }) : Response.json({ url: "https://pay.coinbase.com/buy?x=2" });
  }) as typeof fetch;
  const deps = { now: () => 1_800_000_000_000, fetch: fake, sign: (m: Uint8Array) => ed25519.sign(m, seed(7)) };
  await assert.rejects(startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, deps));
  fail = false;
  assert.equal(await startCoinbaseBuy({ address: ME, host: HOST, amountUsd: 50 }, deps), "https://pay.coinbase.com/buy?x=2");
});

test("gate: web Mainnet only, no Telegram, practice or watch-only", () => {
  const ok = { network: "mainnet" as const, telegram: false, address: ME, unlocked: true, watchOnly: false };
  assert.equal(coinbaseGate(ok), "ok");
  assert.equal(coinbaseGate({ ...ok, unlocked: false }), "locked");
  assert.equal(coinbaseGate({ ...ok, telegram: true }), "hidden");
  assert.equal(coinbaseGate({ ...ok, network: "sandbox" }), "hidden");
  assert.equal(coinbaseGate({ ...ok, watchOnly: true }), "hidden");
  assert.equal(coinbaseGate({ ...ok, address: null }), "hidden");
});

test("challenge griefing: one caller cannot exhaust a wallet for another IP", async () => {
  const h = harness();
  for (let i = 0; i < 5; i++) assert.equal((await challenge(h, ME, "198.51.100.1")).res.status, 200);
  assert.equal((await challenge(h, ME, "198.51.100.1")).res.status, 429);
  assert.equal((await challenge(h, ME, "203.0.113.9")).res.status, 200, "the wallet owner elsewhere still gets a challenge");
});

test("oversized request body is refused before parsing, declared or streamed", async () => {
  const h = harness();
  const huge = req({ action: "challenge", address: ME, amountUsd: 50, pad: "x".repeat(8_000) });
  assert.equal((await handleCoinbase(huge, h.deps)).status, 400);
  const declared = new Request(`${ORIGIN}/api/coinbase-session`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-length": "999999" },
    body: JSON.stringify({ action: "challenge", address: ME, amountUsd: 50 }),
  });
  assert.equal((await handleCoinbase(declared, h.deps)).status, 400);
  assert.equal(h.redis.map.size, 0);
});

/** Session request with caller-controlled headers, for clientIp spoofing cases. */
function sessionReq(body: unknown, headers: Record<string, string> | [string, string][]) {
  const list: [string, string][] = Array.isArray(headers) ? headers : Object.entries(headers);
  return new Request(`${ORIGIN}/api/coinbase-session`, {
    method: "POST",
    headers: [["content-type", "application/json"], ["origin", ORIGIN], ...list],
    body: JSON.stringify(body),
  });
}

test("clientIp: trusted Vercel header only, caller spoof headers never reach Coinbase", async () => {
  const h = harness();
  const c = await challenge(h);
  const res = await handleCoinbase(
    sessionReq(signedBody(c.body.nonce, c.body.expiresAt), {
      "x-vercel-forwarded-for": "203.0.113.9",
      "x-forwarded-for": "198.51.100.66",
      "x-real-ip": "192.0.2.66",
    }),
    h.deps,
  );
  assert.equal(res.status, 200);
  const sent = JSON.parse(String(h.calls[0]!.init.body)) as Record<string, unknown>;
  assert.equal(sent.clientIp, "203.0.113.9", "the trusted header wins; spoofed caller headers are ignored");
  assert.ok(!(await res.clone().text()).includes("203.0.113.9"), "the IP is never returned to the browser");
});

test("clientIp: absent trusted header fails closed even with caller headers, nonce not burned", async () => {
  const h = harness();
  const c = await challenge(h);
  const body = signedBody(c.body.nonce, c.body.expiresAt);
  const spoofOnly: Record<string, string>[] = [
    { "x-forwarded-for": "198.51.100.66" },
    { "x-real-ip": "192.0.2.66" },
    { "x-forwarded-for": "198.51.100.66", "x-real-ip": "192.0.2.66" },
    {},
  ];
  for (const headers of spoofOnly) {
    const res = await handleCoinbase(sessionReq(body, headers), h.deps);
    assert.equal(res.status, 503, JSON.stringify(headers));
    assert.deepEqual(await res.json(), { error: "coinbase-unavailable" });
  }
  assert.equal(h.calls.length, 0, "Coinbase is never called without a trusted IP");
  // The same signed challenge still spends once a well-formed request arrives.
  assert.equal((await handleCoinbase(req(body), h.deps)).status, 200);
  assert.equal(h.calls.length, 1);
});

test("clientIp: multiple, malformed and non-client trusted values fail closed, no Coinbase call", async () => {
  const bad = [
    "203.0.113.9, 198.51.100.2", // list: refused, never first-picked
    "203.0.113.9,203.0.113.9",
    "not-an-ip",
    "unknown",
    "203.0.113.256",
    "203.0.113",
    "010.203.0.1", // leading-zero IPv4
    "2130706433", // integer IPv4
    "0xcb007109", // hex IPv4
    "203.0.113.9:443", // port attached
    "[2001:db8::1]", // bracketed
    "2001:db8::1::2",
    "fe80::1%eth0", // zone id
    "203.0.113. 9", // internal whitespace
    "::",
    "0.0.0.0",
    "127.0.0.1",
    "::1",
    "10.0.0.5",
    "172.16.0.5",
    "172.31.255.1",
    "192.168.1.5",
    "169.254.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "fd00::1",
    "fe80::1",
    "febf::1",
    "ff02::1",
    "::ffff:127.0.0.1", // mapped loopback, dotted form
    "::ffff:7f00:1", // mapped loopback, hex form
    "::ffff:192.168.1.5", // mapped private
    "::203.0.113.9", // deprecated IPv4-compatible form
    "0:0:0:0:0:0:0:2",
    "fec0::1", // deprecated site-local
  ];
  for (const ip of bad) {
    const h = harness();
    const c = await challenge(h);
    const res = await handleCoinbase(
      sessionReq(signedBody(c.body.nonce, c.body.expiresAt), { "x-vercel-forwarded-for": ip }),
      h.deps,
    );
    assert.equal(res.status, 503, ip);
    assert.equal(h.calls.length, 0, ip);
  }
  // A duplicated header joins into a list on read, so it is refused the same way.
  const h = harness();
  const c = await challenge(h);
  const dup = await handleCoinbase(
    sessionReq(signedBody(c.body.nonce, c.body.expiresAt), [
      ["x-vercel-forwarded-for", "203.0.113.9"],
      ["x-vercel-forwarded-for", "198.51.100.2"],
    ]),
    h.deps,
  );
  assert.equal(dup.status, 503, "duplicate trusted header");
  assert.equal(h.calls.length, 0);
});

test("clientIp: IPv6 canonicalized, IPv4-mapped sent as IPv4, caller JSON clientIp refused", async () => {
  const cases: [string, string][] = [
    ["2001:0DB8:0000:0000:0000:ff00:0042:8329", "2001:db8::ff00:42:8329"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2:3:4:5:6"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["::ffff:cb00:7109", "203.0.113.9"],
    ["100.64.1.2", "100.64.1.2"], // CGNAT egress is left for Coinbase to judge
    ["172.32.0.5", "172.32.0.5"], // just outside RFC1918 172.16/12
  ];
  for (const [header, sent] of cases) {
    const h = harness();
    const c = await challenge(h);
    const res = await handleCoinbase(
      sessionReq(signedBody(c.body.nonce, c.body.expiresAt), { "x-vercel-forwarded-for": header }),
      h.deps,
    );
    assert.equal(res.status, 200, header);
    assert.equal((JSON.parse(String(h.calls[0]!.init.body)) as Record<string, unknown>).clientIp, sent, header);
  }
  // The caller cannot supply the compliance field in JSON either.
  const h = harness();
  const c = await challenge(h);
  const forged = { ...signedBody(c.body.nonce, c.body.expiresAt), clientIp: "198.51.100.66" };
  assert.equal((await handleCoinbase(req(forged), h.deps)).status, 400);
  assert.equal(h.calls.length, 0);
});

test("trustedCoinbaseClientIp: strict shape, whitespace and spoof headers refused", () => {
  const stub = (headers: Record<string, string>) =>
    ({ headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } }) as never;
  assert.equal(trustedCoinbaseClientIp(stub({ "x-vercel-forwarded-for": "203.0.113.9" })), "203.0.113.9");
  assert.equal(trustedCoinbaseClientIp(stub({ "x-forwarded-for": "203.0.113.9" })), null);
  assert.equal(trustedCoinbaseClientIp(stub({ "x-real-ip": "203.0.113.9" })), null);
  assert.equal(trustedCoinbaseClientIp(stub({})), null);
  for (const raw of [" 203.0.113.9", "203.0.113.9 ", "203.0.113.9\t", "", " ", "203.0.113.9\n198.51.100.2"]) {
    assert.equal(trustedCoinbaseClientIp(stub({ "x-vercel-forwarded-for": raw })), null, JSON.stringify(raw));
  }
});

test("failure reasons: upstream class logged coarse, response stays generic", async () => {
  for (const [status, reason] of [[400, "session-upstream-4xx"], [429, "session-upstream-429"], [500, "session-upstream-5xx"]] as const) {
    const reasons: string[] = [];
    const h = harness({ logFailureReason: (r) => reasons.push(r) }, async () => new Response("upstream detail", { status }));
    const c = await challenge(h);
    const res = await handleCoinbase(req(signedBody(c.body.nonce, c.body.expiresAt)), h.deps);
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: "coinbase-error" }, "upstream detail never reaches the browser");
    assert.deepEqual(reasons, [reason]);
  }
  const reasons: string[] = [];
  const h = harness({ logFailureReason: (r) => reasons.push(r) });
  const c = await challenge(h);
  const noIp = new Request(`${ORIGIN}/api/coinbase-session`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(signedBody(c.body.nonce, c.body.expiresAt)),
  });
  assert.equal((await handleCoinbase(noIp, h.deps)).status, 503);
  assert.deepEqual(reasons, ["session-client-ip"], "missing trusted IP names itself in the log");
  assert.equal(h.calls.length, 0);
});

test("client names the staging test list instead of a fake outage", async () => {
  const expiresAt = 1_800_000_060_000;
  const fake = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    return body.action === "challenge"
      ? Response.json({ nonce: "e".repeat(64), expiresAt })
      : Response.json({ error: "coinbase-not-allowlisted" }, { status: 401 });
  }) as typeof fetch;
  const deps = { now: () => 1_800_000_000_000, fetch: fake, sign: (m: Uint8Array) => ed25519.sign(m, seed(8)) };
  await assert.rejects(startCoinbaseBuy({ address: addressOf(8), host: HOST, amountUsd: 50 }, deps), /not on the Coinbase staging test list/);
});
