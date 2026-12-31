// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  handleRpcProxy,
  isAllowedOrigin,
  resetRpcRateLimit,
  rpcPreflight,
  RPC_ALLOWED_METHODS,
  RPC_EXPENSIVE_LIMIT,
  RPC_EXPENSIVE_METHODS,
  RPC_GLOBAL_LIMIT,
  RPC_MAX_BATCH,
  RPC_RATE_LIMIT,
  RPC_SEND_LIMIT,
  RPC_UPSTREAM_TIMEOUT_MS,
  paramProblem,
  takeRateBudget,
} from "./rpc-proxy.server.ts";
import { FakeRateStore, setRateStore } from "./rate-store.ts";

const KEY = "test-secret-helius-key";
const URL_ = "https://app.solportalwallet.com/api/rpc";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const originalKey = process.env.HELIUS_API_KEY;
const originalOrigins = process.env.RPC_ALLOWED_ORIGINS;

type Call = { url: string; body: unknown };

function mockFetch(reply: (body: unknown) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(input), body });
    return reply(body);
  }) as typeof fetch;
  return { fn, calls };
}

const echo = (body: unknown) => {
  const one = (c: { id?: unknown; method: string }) => ({ jsonrpc: "2.0", id: c.id ?? null, result: { method: c.method } });
  const out = Array.isArray(body) ? body.map(one) : one(body as { id?: unknown; method: string });
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
};

function req(body: unknown, opts: { origin?: string | null; ip?: string; raw?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? "1.2.3.4" };
  const origin = opts.origin === undefined ? EXT : opts.origin;
  if (origin) headers.origin = origin;
  return new Request(URL_, { method: "POST", headers, body: opts.raw ?? JSON.stringify(body) });
}

const call = (method: string, id: number | string = 1, params: unknown[] = []) => ({ jsonrpc: "2.0", id, method, params });

describe("rpc-proxy.server", () => {
  beforeEach(() => {
    resetRpcRateLimit();
    process.env.HELIUS_API_KEY = KEY;
    // The extension is allowed only because it is listed explicitly (as in production config).
    process.env.RPC_ALLOWED_ORIGINS = EXT;
  });
  afterEach(() => {
    setRateStore(null);
    if (originalOrigins === undefined) delete process.env.RPC_ALLOWED_ORIGINS;
    else process.env.RPC_ALLOWED_ORIGINS = originalOrigins;
    if (originalKey === undefined) delete process.env.HELIUS_API_KEY;
    else process.env.HELIUS_API_KEY = originalKey;
  });

  it("allowlist covers every RPC method the extension uses", () => {
    // Connection methods in extension/src -> JSON-RPC methods
    for (const m of [
      "getBalance",
      "getLatestBlockhash",
      "getFeeForMessage",
      "getMultipleAccounts",
      "getAccountInfo",
      "getSignatureStatuses",
      "getBlockHeight",
      "simulateTransaction",
      "sendTransaction",
    ]) {
      assert.ok(RPC_ALLOWED_METHODS.has(m), m);
    }
    for (const m of ["getProgramAccounts", "requestAirdrop", "getBlock", "getLargestAccounts"]) {
      assert.ok(!RPC_ALLOWED_METHODS.has(m), m);
    }
  });

  it("forwards an allowed call to Helius mainnet and returns its result without the key", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("getBalance", 7, ["11111111111111111111111111111111"])), { fetch: m.fn });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), { jsonrpc: "2.0", id: 7, result: { method: "getBalance" } });
    assert.ok(!text.includes(KEY));
    assert.equal(m.calls.length, 1);
    assert.ok(m.calls[0].url.startsWith("https://mainnet.helius-rpc.com/?api-key="));
    assert.deepEqual(m.calls[0].body, call("getBalance", 7, ["11111111111111111111111111111111"]));
    assert.equal(res.headers.get("access-control-allow-origin"), EXT);
  });

  it("retries an upstream 429 with a short backoff instead of failing the call", async () => {
    const noSleep = async (_ms: number) => {};
    let attempts = 0;
    const flaky = mockFetch((body) => {
      attempts += 1;
      return attempts < 3 ? new Response("Too many requests", { status: 429 }) : echo(body);
    });
    const res = await handleRpcProxy(req(call("getBalance", 7, ["11111111111111111111111111111111"])), { fetch: flaky.fn, sleep: noSleep });
    assert.equal(res.status, 200);
    assert.equal(flaky.calls.length, 3, "two 429s, then the retry that succeeded");
    assert.deepEqual(JSON.parse(await res.text()), { jsonrpc: "2.0", id: 7, result: { method: "getBalance" } });

    const always = mockFetch(() => new Response("Too many requests", { status: 429 }));
    const limited = await handleRpcProxy(req(call("getBlockHeight")), { fetch: always.fn, sleep: noSleep });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error.code, -32005);
    assert.equal(always.calls.length, 3, "gives up after three upstream attempts");
  });

  it("upstream timeout: a hung Helius answers generic 502 once, never resends, never leaks", async () => {
    assert.equal(RPC_UPSTREAM_TIMEOUT_MS, 8_000);
    let calls = 0;
    let seen: AbortSignal | undefined;
    // Real fetch contract: pending until the signal aborts, then it rejects.
    const hung = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      seen = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }) as typeof fetch;
    const res = await handleRpcProxy(req(call("sendTransaction", 1, ["A".repeat(200), { encoding: "base64" }])), { fetch: hung, timeoutMs: 20, sleep: async () => {} });
    assert.equal(res.status, 502);
    const text = await res.text();
    assert.equal(JSON.parse(text).error.message, "Upstream RPC unavailable");
    assert.ok(!text.includes(KEY));
    assert.equal(calls, 1, "a timeout throws, so the 429 retry never resends an ambiguous send");
    assert.ok(seen instanceof AbortSignal && seen.aborted);
  });

  it("upstream timeout covers a slow body and is one deadline across 429 retries", async () => {
    // Headers arrive, body never does: the signal aborts the read, and that
    // is a 502, not an unhandled throw out of the route.
    const slowBody = (async (_input: string | URL | Request, init?: RequestInit) => ({
      status: 200,
      ok: true,
      text: () => new Promise<string>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }),
    })) as unknown as typeof fetch;
    const res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: slowBody, timeoutMs: 20 });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.message, "Upstream RPC unavailable");

    const signals: Array<AbortSignal | undefined> = [];
    let attempts = 0;
    const flaky = (async (_input: string | URL | Request, init?: RequestInit) => {
      attempts += 1;
      signals.push(init?.signal ?? undefined);
      return attempts < 3 ? new Response("Too many requests", { status: 429 }) : echo(JSON.parse(String(init?.body)));
    }) as typeof fetch;
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: flaky, sleep: async () => {} })).status, 200);
    assert.equal(attempts, 3);
    assert.ok(signals[0] instanceof AbortSignal);
    assert.ok(signals.every((x) => x === signals[0]), "one whole-exchange deadline, not 8s per attempt");
  });

  it("rejects a method not on the allowlist with a JSON-RPC error and never calls upstream", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("getProgramAccounts", 3)), { fetch: m.fn });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.id, 3);
    assert.equal(body.error.code, -32601);
    assert.equal(m.calls.length, 0);
  });

  it("rejects malformed JSON and non JSON-RPC bodies", async () => {
    const m = mockFetch(echo);
    let res = await handleRpcProxy(req(null, { raw: "{not json" }), { fetch: m.fn });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, -32700);
    res = await handleRpcProxy(req({ method: "getBalance" }), { fetch: m.fn });
    assert.equal((await res.json()).error.code, -32600);
    assert.equal(m.calls.length, 0);
  });

  it("supports batches up to RPC_MAX_BATCH, forwarding allowed calls and erroring the rest", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req([call("getBlockHeight", 1), call("getProgramAccounts", 2), call("getLatestBlockhash", 3)]), {
      fetch: m.fn,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Array<{ id: number; result?: unknown; error?: { code: number } }>;
    assert.equal(body.length, 3);
    assert.deepEqual((m.calls[0].body as Array<{ method: string }>).map((c) => c.method), ["getBlockHeight", "getLatestBlockhash"]);
    assert.equal(body.find((r) => r.id === 2)?.error?.code, -32601);
    assert.ok(body.find((r) => r.id === 1)?.result);

    assert.equal(RPC_MAX_BATCH, 5);
    const max = Array.from({ length: RPC_MAX_BATCH }, (_, i) => call("getBlockHeight", i));
    assert.equal((await handleRpcProxy(req(max), { fetch: m.fn })).status, 200);

    const over = Array.from({ length: RPC_MAX_BATCH + 1 }, (_, i) => call("getBlockHeight", i));
    const big = await handleRpcProxy(req(over), { fetch: m.fn });
    assert.equal(big.status, 400);
    assert.match((await big.json()).error.message, /Batch too large/);
    assert.equal(m.calls.length, 2);
  });

  it("rejects bodies over 32 KB with 413", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("sendTransaction", 1, ["A".repeat(33 * 1024)])), { fetch: m.fn });
    assert.equal(res.status, 413);
    assert.equal(m.calls.length, 0);
  });

  it("rate-limits per IP (RPC_RATE_LIMIT calls a minute) with -32005 and HTTP 429", async () => {
    const m = mockFetch(echo);
    let t = 1_000_000;
    const now = () => t;
    for (let i = 0; i < RPC_RATE_LIMIT; i++) {
      assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 200);
    }
    const limited = await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error.code, -32005);
    assert.equal(limited.headers.get("access-control-allow-origin"), EXT);
    // another IP is unaffected, and the window resets after a minute
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { ip: "5.6.7.8" }), { fetch: m.fn, now })).status, 200);
    t += 60_001;
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 200);
  });

  it("rate store unavailable: reads fall back per-instance, sends stay 503", async () => {
    // Live 2026-12-20: shared Redis denied every consume, holdings 503'd
    // for everyone. Reads degrade to same limits in memory; a send must
    // never ride the fallback.
    const unavailable = {
      backend: "redis" as const,
      consume: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
      peek: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
      reset: () => {},
    };
    const m = mockFetch(echo);
    setRateStore(unavailable as never);
    const read = await handleRpcProxy(req(call("getBalance", 1, ["11111111111111111111111111111111"])), { fetch: m.fn });
    assert.equal(read.status, 200, "holdings read survives a store outage");
    assert.equal(m.calls.length, 1);

    const send = await handleRpcProxy(req(call("sendTransaction", 1, ["AAAA"])), { fetch: m.fn });
    assert.equal(send.status, 503);
    assert.match((await send.json()).error.message, /unavailable/i);
    assert.equal(m.calls.length, 1, "send never reaches Helius on fallback");

    // Second consume (upstream budget) down, first allowed: read still 200.
    let consumes = 0;
    setRateStore({
      backend: "redis" as const,
      consume: async () =>
        ++consumes === 1
          ? { ok: true, remaining: 1, retryAfterSec: 0 }
          : { ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" },
      peek: async () => ({ ok: true, remaining: 1, retryAfterSec: 0 }),
      reset: () => {},
    } as never);
    const res2 = await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn });
    assert.equal(res2.status, 200);
  });

  it("CORS: allows the app origin and explicitly listed origins only, refuses others", async () => {
    assert.ok(isAllowedOrigin(EXT, URL_));
    // Firefox install origins are random per install, so any well-formed moz-extension UUID is allowed.
    assert.ok(isAllowedOrigin("moz-extension://3f2a1b4c-1111-2222-3333-444455556666", URL_));
    assert.ok(!isAllowedOrigin("moz-extension://not-a-uuid", URL_));
    assert.ok(!isAllowedOrigin("moz-extension://3f2a1b4c-1111-2222-3333-444455556666.evil", URL_));
    // Chrome extensions that are not listed in RPC_ALLOWED_ORIGINS are refused (H4).
    assert.ok(!isAllowedOrigin("chrome-extension://otherextensionidotherextensionid", URL_));
    assert.ok(isAllowedOrigin("https://app.solportalwallet.com", URL_));
    assert.ok(isAllowedOrigin("https://solportalwallet.com", URL_));
    assert.ok(isAllowedOrigin("https://www.solportalwallet.com", URL_));
    assert.ok(isAllowedOrigin("https://solportal-wallet.vercel.app", URL_));
    assert.ok(isAllowedOrigin("https://solportalwallet.com", "https://solportal-wallet.vercel.app/api/rpc"));
    assert.ok(isAllowedOrigin("https://solportal-wallet.vercel.app", "https://solportalwallet.com/api/rpc"));
    assert.ok(isAllowedOrigin("https://app.solportalwallet.com", "https://solportalwallet.com/api/rpc"));
    assert.ok(isAllowedOrigin("https://solportalwallet.com", "https://app.solportalwallet.com/api/rpc"));
    assert.ok(isAllowedOrigin("http://localhost:4173", "http://localhost:4173/api/rpc"));
    assert.ok(!isAllowedOrigin("https://evil.example", URL_));
    assert.ok(!isAllowedOrigin("chrome-extension://", URL_));

    const m = mockFetch(echo);
    const bad = await handleRpcProxy(req(call("getBlockHeight"), { origin: "https://evil.example" }), { fetch: m.fn });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
    assert.equal(m.calls.length, 0);

    // No Origin (curl, scripts, servers) is refused (H4).
    const noOrigin = await handleRpcProxy(req(call("getBlockHeight"), { origin: null }), { fetch: m.fn });
    assert.equal(noOrigin.status, 403);
    assert.equal((await noOrigin.json()).error.message, "Origin required");
    assert.equal(m.calls.length, 0);

    const pre = rpcPreflight(
      new Request(URL_, { method: "OPTIONS", headers: { origin: EXT, "access-control-request-method": "POST" } }),
    );
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), EXT);
    assert.match(pre.headers.get("access-control-allow-methods") ?? "", /POST/);
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /content-type/);

    const preBad = rpcPreflight(new Request(URL_, { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    assert.equal(preBad.status, 403);
    assert.equal(preBad.headers.get("access-control-allow-origin"), null);
  });

  it("returns 503 'RPC not configured' when HELIUS_API_KEY is missing", async () => {
    delete process.env.HELIUS_API_KEY;
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error.message, "RPC not configured");
    assert.equal(m.calls.length, 0);
  });

  it("never leaks the key: upstream throw, upstream error body, upstream 429", async () => {
    const thrower = (async () => {
      throw new Error(`connect ECONNREFUSED https://mainnet.helius-rpc.com/?api-key=${KEY}`);
    }) as typeof fetch;
    let res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: thrower });
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes(KEY));

    const leaky = mockFetch(() => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: `bad ${KEY}` } })));
    res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: leaky.fn });
    const text = await res.text();
    assert.ok(!text.includes(KEY));
    assert.match(text, /\[redacted\]/);

    const limited = mockFetch(() => new Response("Too many requests", { status: 429 }));
    res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: limited.fn, sleep: async () => {} });
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error.code, -32005);

    const down = mockFetch(() => new Response(`oops ${KEY}`, { status: 500 }));
    res = await handleRpcProxy(req(call("getBlockHeight")), { fetch: down.fn });
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes(KEY));
  });

  it("H4: a missing or unlisted extension origin never reaches Helius", async () => {
    delete process.env.RPC_ALLOWED_ORIGINS;
    const m = mockFetch(echo);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn })).status, 403); // EXT no longer listed
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { origin: null }), { fetch: m.fn })).status, 403);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { origin: "null" }), { fetch: m.fn })).status, 403);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { origin: "https://solportal-wallet.vercel.app" }), { fetch: m.fn })).status, 200);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { origin: "https://solportalwallet.com" }), { fetch: m.fn })).status, 200);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight"), { origin: "https://app.solportalwallet.com" }), { fetch: m.fn })).status, 200);
    assert.equal(m.calls.length, 3);
  });

  it("H4: every call in a batch counts against the per-IP limit", async () => {
    const m = mockFetch(echo);
    const now = () => 5_000_000;
    const batch = Array.from({ length: 5 }, (_, i) => call("getBlockHeight", i));
    for (let i = 0; i < RPC_RATE_LIMIT / 5; i++) {
      assert.equal((await handleRpcProxy(req(batch), { fetch: m.fn, now })).status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 429);
  });

  it("H4: expensive methods have a tighter per-IP budget", async () => {
    const m = mockFetch(echo);
    const now = () => 9_000_000;
    for (let i = 0; i < RPC_EXPENSIVE_LIMIT; i++) {
      const r = await handleRpcProxy(req(call("getSignaturesForAddress", i, ["11111111111111111111111111111111", { limit: 10 }])), { fetch: m.fn, now });
      assert.equal(r.status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("getTokenAccountsByOwner", 99, ["11111111111111111111111111111111", { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed" }])), { fetch: m.fn, now })).status, 429);
    // cheap reads still work for that IP
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 200);
  });

  it("H4 r2: the allowlist is only what the app and extension call (history/scan methods removed)", () => {
    for (const m of ["getSlot", "getEpochInfo", "getHealth", "isBlockhashValid", "getTokenAccountBalance"]) {
      assert.ok(!RPC_ALLOWED_METHODS.has(m), m);
    }
    for (const m of ["getTokenAccountsByOwner", "getSignaturesForAddress", "getMinimumBalanceForRentExemption", "getRecentPrioritizationFees"]) {
      assert.ok(RPC_ALLOWED_METHODS.has(m), m);
    }
    // getTransaction is called by claim proof, the external signAndSend gates and
    // recentTxs; refusing it broke every claimed dispatch proof (2026-12-18).
    // It rides the expensive budget with strict param caps (below).
    assert.ok(RPC_ALLOWED_METHODS.has("getTransaction"));
    assert.ok(RPC_EXPENSIVE_METHODS.has("getTransaction"));
  });

  it("getTransaction: exact app shapes pass, everything else is refused before upstream", async () => {
    const SIG = "5".repeat(88); // base58-shaped signature
    // Shapes the app actually sends: claim proof / signAndSend gates (json default)
    // and getParsedTransactions (jsonParsed), plus a bare signature.
    assert.equal(paramProblem("getTransaction", [SIG, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]), null);
    assert.equal(paramProblem("getTransaction", [SIG, { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "jsonParsed" }]), null);
    assert.equal(paramProblem("getTransaction", [SIG, { encoding: "json" }]), null);
    assert.equal(paramProblem("getTransaction", [SIG]), null);
    // Adversarial: bad signature shapes, oversize, config tricks, unknown encoding/keys.
    for (const bad of [
      [],
      ["short"],
      ["0".repeat(88)], // 0 is not base58
      ["O".repeat(88)], // O is not base58
      ["5".repeat(97)], // oversize
      [123],
      [SIG, "confirmed"],
      [SIG, { commitment: "root" }],
      [SIG, { maxSupportedTransactionVersion: 1 }],
      [SIG, { maxSupportedTransactionVersion: "0" }],
      [SIG, { encoding: "base64" }],
      [SIG, { encoding: "jsonParsed", commitment: "confirmed", extra: true }],
      [SIG, JSON.parse('{"__proto__":{"polluted":true}}')], // as it arrives over the wire
      [SIG, { commitment: "confirmed" }, "third"],
    ]) {
      assert.ok(paramProblem("getTransaction", bad), JSON.stringify(bad));
    }

    const m = mockFetch(echo);
    const ok = await handleRpcProxy(req(call("getTransaction", 3, [SIG, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }])), { fetch: m.fn });
    assert.equal(ok.status, 200);
    assert.equal(m.calls.length, 1);
    const refused = await handleRpcProxy(req(call("getTransaction", 4, [SIG, { encoding: "base64" }])), { fetch: m.fn });
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error.code, -32602);
    assert.equal(m.calls.length, 1, "refused params never reach upstream");
  });

  it("getTransaction counts against the expensive per-IP budget", async () => {
    const SIG = "5".repeat(88);
    const m = mockFetch(echo);
    const now = () => 19_000_000;
    for (let i = 0; i < RPC_EXPENSIVE_LIMIT; i++) {
      assert.equal((await handleRpcProxy(req(call("getTransaction", i, [SIG])), { fetch: m.fn, now })).status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("getTransaction", 99, [SIG])), { fetch: m.fn, now })).status, 429);
    // cheap reads still work for that IP
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 200);
  });

  it("H4 r2: per-method parameter caps", async () => {
    const A = "11111111111111111111111111111111";
    assert.match(paramProblem("getSignaturesForAddress", [A]) ?? "", /limit/); // default 1000 is refused
    assert.match(paramProblem("getSignaturesForAddress", [A, { limit: 1000 }]) ?? "", /limit/);
    assert.equal(paramProblem("getSignaturesForAddress", [A, { limit: 10 }]), null);
    assert.equal(paramProblem("getMultipleAccounts", [Array(100).fill(A)]), null);
    assert.ok(paramProblem("getMultipleAccounts", [Array(101).fill(A)]));
    assert.ok(paramProblem("getSignatureStatuses", [Array(257).fill("s")]));
    assert.equal(paramProblem("getRecentPrioritizationFees", []), null);
    assert.ok(paramProblem("getRecentPrioritizationFees", [Array(129).fill(A)]));
    assert.equal(paramProblem("sendTransaction", ["A".repeat(1644), { encoding: "base64" }]), null);
    assert.ok(paramProblem("sendTransaction", ["A".repeat(1701)]));
    assert.ok(paramProblem("simulateTransaction", ["AAAA", { accounts: { addresses: Array(65).fill(A) } }]));
    assert.ok(paramProblem("getBalance", { not: "an array" }));
    assert.equal(paramProblem("getBlockHeight", undefined), null);

    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("getSignaturesForAddress", 4, [A, { limit: 1000 }])), { fetch: m.fn });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.id, 4);
    assert.equal(body.error.code, -32602);
    assert.equal(m.calls.length, 0);
  });

  it("H4 r2: sendTransaction has its own per-IP budget that fits a landing loop", async () => {
    const m = mockFetch(echo);
    const now = () => 11_000_000;
    const tx = ["A".repeat(200), { encoding: "base64", skipPreflight: true }];
    for (let i = 0; i < RPC_SEND_LIMIT; i++) {
      assert.equal((await handleRpcProxy(req(call("sendTransaction", i, tx)), { fetch: m.fn, now })).status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("sendTransaction", 99, tx)), { fetch: m.fn, now })).status, 429);
    assert.equal((await handleRpcProxy(req(call("getBlockHeight")), { fetch: m.fn, now })).status, 200);
  });

  it("H4 r2: a one-minute landing loop (30 sends + 15 status batches) stays inside the limits", async () => {
    const t = 13_000_000;
    for (let i = 0; i < 30; i++) assert.equal((await takeRateBudget("9.9.9.9", 1, 0, t + i * 2000, 1)).ok, true);
    for (let i = 0; i < 15; i++) assert.equal((await takeRateBudget("9.9.9.9", 2, 0, t + i * 4000)).ok, true);
    // and leaves room for the screen around it
    assert.ok(RPC_RATE_LIMIT - 60 >= 20);
  });

  it("Redis burn fix: read batches never touch the shared store, send batches do", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    resetRpcRateLimit();
    const t = 21_000_000;
    for (let i = 0; i < 10; i++) assert.equal((await takeRateBudget("7.7.7.7", 5, 1, t + i * 1000)).ok, true);
    assert.equal(fake.calls.filter((c) => c.method === "consume").length, 0, "reads spend zero Redis commands");
    assert.equal((await takeRateBudget("7.7.7.7", 1, 0, t, 1)).ok, true);
    assert.equal(fake.calls.filter((c) => c.method === "consume").length, 1, "send batch consumes shared Redis");
  });

  it("H4 r2: the global per-instance ceiling applies across IPs", async () => {
    const t = 17_000_000;
    let ok = 0;
    for (let i = 0; i < RPC_GLOBAL_LIMIT / 5 + 5; i++) if ((await takeRateBudget(`10.0.${i >> 8}.${i & 255}`, 5, 0, t)).ok) ok++;
    assert.equal(ok * 5, RPC_GLOBAL_LIMIT);
  });
});
