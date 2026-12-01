import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  handleRpcProxy,
  isAllowedOrigin,
  resetRpcRateLimit,
  rpcPreflight,
  RPC_ALLOWED_METHODS,
  RPC_EXPENSIVE_LIMIT,
  RPC_RATE_LIMIT,
} from "./rpc-proxy.server.ts";

const KEY = "test-secret-helius-key";
const URL_ = "https://solportal-wallet.vercel.app/api/rpc";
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

  it("supports batches up to 10, forwarding allowed calls and erroring the rest", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req([call("getSlot", 1), call("getProgramAccounts", 2), call("getLatestBlockhash", 3)]), {
      fetch: m.fn,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Array<{ id: number; result?: unknown; error?: { code: number } }>;
    assert.equal(body.length, 3);
    assert.deepEqual((m.calls[0].body as Array<{ method: string }>).map((c) => c.method), ["getSlot", "getLatestBlockhash"]);
    assert.equal(body.find((r) => r.id === 2)?.error?.code, -32601);
    assert.ok(body.find((r) => r.id === 1)?.result);

    const ten = Array.from({ length: 10 }, (_, i) => call("getSlot", i));
    assert.equal((await handleRpcProxy(req(ten), { fetch: m.fn })).status, 200);

    const eleven = Array.from({ length: 11 }, (_, i) => call("getSlot", i));
    const big = await handleRpcProxy(req(eleven), { fetch: m.fn });
    assert.equal(big.status, 400);
    assert.match((await big.json()).error.message, /Batch too large/);
    assert.equal(m.calls.length, 2);
  });

  it("rejects bodies over ~100 KB with 413", async () => {
    const m = mockFetch(echo);
    const res = await handleRpcProxy(req(call("sendTransaction", 1, ["A".repeat(110 * 1024)])), { fetch: m.fn });
    assert.equal(res.status, 413);
    assert.equal(m.calls.length, 0);
  });

  it("rate-limits per IP (RPC_RATE_LIMIT calls a minute) with -32005 and HTTP 429", async () => {
    const m = mockFetch(echo);
    let t = 1_000_000;
    const now = () => t;
    for (let i = 0; i < RPC_RATE_LIMIT; i++) {
      assert.equal((await handleRpcProxy(req(call("getSlot")), { fetch: m.fn, now })).status, 200);
    }
    const limited = await handleRpcProxy(req(call("getSlot")), { fetch: m.fn, now });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error.code, -32005);
    assert.equal(limited.headers.get("access-control-allow-origin"), EXT);
    // another IP is unaffected, and the window resets after a minute
    assert.equal((await handleRpcProxy(req(call("getSlot"), { ip: "5.6.7.8" }), { fetch: m.fn, now })).status, 200);
    t += 60_001;
    assert.equal((await handleRpcProxy(req(call("getSlot")), { fetch: m.fn, now })).status, 200);
  });

  it("CORS: allows the app origin and explicitly listed origins only, refuses others", async () => {
    assert.ok(isAllowedOrigin(EXT, URL_));
    // Extensions that are not listed in RPC_ALLOWED_ORIGINS are refused (H4).
    assert.ok(!isAllowedOrigin("moz-extension://3f2a1b4c-1111-2222-3333-444455556666", URL_));
    assert.ok(!isAllowedOrigin("chrome-extension://otherextensionidotherextensionid", URL_));
    assert.ok(isAllowedOrigin("https://solportal-wallet.vercel.app", URL_));
    assert.ok(isAllowedOrigin("http://localhost:4173", "http://localhost:4173/api/rpc"));
    assert.ok(!isAllowedOrigin("https://evil.example", URL_));
    assert.ok(!isAllowedOrigin("chrome-extension://", URL_));

    const m = mockFetch(echo);
    const bad = await handleRpcProxy(req(call("getSlot"), { origin: "https://evil.example" }), { fetch: m.fn });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
    assert.equal(m.calls.length, 0);

    // No Origin (curl, scripts, servers) is refused (H4).
    const noOrigin = await handleRpcProxy(req(call("getSlot"), { origin: null }), { fetch: m.fn });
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
    const res = await handleRpcProxy(req(call("getSlot")), { fetch: m.fn });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error.message, "RPC not configured");
    assert.equal(m.calls.length, 0);
  });

  it("never leaks the key: upstream throw, upstream error body, upstream 429", async () => {
    const thrower = (async () => {
      throw new Error(`connect ECONNREFUSED https://mainnet.helius-rpc.com/?api-key=${KEY}`);
    }) as typeof fetch;
    let res = await handleRpcProxy(req(call("getSlot")), { fetch: thrower });
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes(KEY));

    const leaky = mockFetch(() => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: `bad ${KEY}` } })));
    res = await handleRpcProxy(req(call("getSlot")), { fetch: leaky.fn });
    const text = await res.text();
    assert.ok(!text.includes(KEY));
    assert.match(text, /\[redacted\]/);

    const limited = mockFetch(() => new Response("Too many requests", { status: 429 }));
    res = await handleRpcProxy(req(call("getSlot")), { fetch: limited.fn });
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error.code, -32005);

    const down = mockFetch(() => new Response(`oops ${KEY}`, { status: 500 }));
    res = await handleRpcProxy(req(call("getSlot")), { fetch: down.fn });
    assert.equal(res.status, 502);
    assert.ok(!(await res.text()).includes(KEY));
  });

  it("H4: a missing or unlisted extension origin never reaches Helius", async () => {
    delete process.env.RPC_ALLOWED_ORIGINS;
    const m = mockFetch(echo);
    assert.equal((await handleRpcProxy(req(call("getSlot")), { fetch: m.fn })).status, 403); // EXT no longer listed
    assert.equal((await handleRpcProxy(req(call("getSlot"), { origin: null }), { fetch: m.fn })).status, 403);
    assert.equal((await handleRpcProxy(req(call("getSlot"), { origin: "null" }), { fetch: m.fn })).status, 403);
    assert.equal((await handleRpcProxy(req(call("getSlot"), { origin: "https://solportal-wallet.vercel.app" }), { fetch: m.fn })).status, 200);
    assert.equal(m.calls.length, 1);
  });

  it("H4: every call in a batch counts against the per-IP limit", async () => {
    const m = mockFetch(echo);
    const now = () => 5_000_000;
    const batch = Array.from({ length: 10 }, (_, i) => call("getSlot", i));
    for (let i = 0; i < RPC_RATE_LIMIT / 10; i++) {
      assert.equal((await handleRpcProxy(req(batch), { fetch: m.fn, now })).status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("getSlot")), { fetch: m.fn, now })).status, 429);
  });

  it("H4: expensive methods have a tighter per-IP budget", async () => {
    const m = mockFetch(echo);
    const now = () => 9_000_000;
    for (let i = 0; i < RPC_EXPENSIVE_LIMIT; i++) {
      assert.equal((await handleRpcProxy(req(call("getSignaturesForAddress", i)), { fetch: m.fn, now })).status, 200);
    }
    assert.equal((await handleRpcProxy(req(call("getTransaction")), { fetch: m.fn, now })).status, 429);
    // cheap reads still work for that IP
    assert.equal((await handleRpcProxy(req(call("getSlot")), { fetch: m.fn, now })).status, 200);
  });
});
