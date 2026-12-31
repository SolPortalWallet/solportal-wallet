// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import {
  FakeRateStore,
  MemoryRateStore,
  RATE_STORE_PREFIX,
  RATE_STORE_TIMEOUT_MS,
  RedisRateStore,
  createRateStore,
  redisCredentials,
  getRateStore,
  resetRateStoreCache,
  setRateStore,
  type RateConsume,
  type RateResult,
} from "./rate-store.ts";
import { handleRpcProxy, resetRpcRateLimit, takeRateBudget } from "./rpc-proxy.server.ts";
import { handleXrayRequest, resetXrayLimits, takeColdScan, XRAY_PUBLIC_COLD_LIMIT } from "./vela/xray-api.server.ts";
import { handleFrameCheck, resetFrameCheck, FRAME_RATE_LIMIT } from "./vela/frame-check.server.ts";
import { handleSwapBuild, SWAP_BUILD_LIMIT } from "../routes/api/swap-build.ts";
import { handleSupport, SUPPORT_MAX_PER_WINDOW } from "../routes/api/support.ts";
import { handleDevnetFaucet, FAUCET_COOLDOWN_MS } from "../routes/api/devnet-faucet.ts";

const fixed: RateConsume = { key: "ip:1.2.3.4", limit: 2, windowMs: 60_000 };
const other: RateConsume = { key: "ip:5.6.7.8", limit: 2, windowMs: 60_000 };

const KEY = "test-secret-helius-key";
const RPC_URL = "https://app.solportalwallet.com/api/rpc";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const originalKey = process.env.HELIUS_API_KEY;
const originalOrigins = process.env.RPC_ALLOWED_ORIGINS;
const originalUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
const originalUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
const originalKvUrl = process.env.KV_REST_API_URL;
const originalKvToken = process.env.KV_REST_API_TOKEN;
const originalKvReadOnly = process.env.KV_REST_API_READ_ONLY_TOKEN;
const originalKvUrlConn = process.env.KV_URL;
const originalRedisUrl = process.env.REDIS_URL;
const originalSupport = process.env.SUPPORT_EMAIL;
const originalFaucet = process.env.DEVNET_FAUCET_SECRET;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  setRateStore(null);
  resetRateStoreCache();
  resetRpcRateLimit();
  resetXrayLimits();
  resetFrameCheck();
  restoreEnv("HELIUS_API_KEY", originalKey);
  restoreEnv("RPC_ALLOWED_ORIGINS", originalOrigins);
  restoreEnv("UPSTASH_REDIS_REST_URL", originalUpstashUrl);
  restoreEnv("UPSTASH_REDIS_REST_TOKEN", originalUpstashToken);
  restoreEnv("KV_REST_API_URL", originalKvUrl);
  restoreEnv("KV_REST_API_TOKEN", originalKvToken);
  restoreEnv("KV_REST_API_READ_ONLY_TOKEN", originalKvReadOnly);
  restoreEnv("KV_URL", originalKvUrlConn);
  restoreEnv("REDIS_URL", originalRedisUrl);
  restoreEnv("SUPPORT_EMAIL", originalSupport);
  restoreEnv("DEVNET_FAUCET_SECRET", originalFaucet);
});

describe("MemoryRateStore (first-hit fixed window)", () => {
  it("allows up to the limit, then refuses until the window that started on the first hit expires", async () => {
    const store = new MemoryRateStore();
    const t = 1_000_000;
    assert.equal((await store.consume(t, [{ ...fixed, n: 1 }])).ok, true);
    const second = await store.consume(t + 1_000, [{ ...fixed, n: 1 }]);
    assert.equal(second.ok, true);
    assert.equal(second.remaining, 0);
    const denied = await store.consume(t + 2_000, [{ ...fixed, n: 1 }]);
    assert.equal(denied.ok, false);
    assert.equal(denied.remaining, 0);
    assert.ok(denied.retryAfterSec >= 1);
    // A different key is unaffected.
    assert.equal((await store.consume(t + 2_000, [other])).ok, true);
    // The window is anchored to the first hit, not the clock, so t+60s-1 is still blocked.
    assert.equal((await store.consume(t + 59_999, [{ ...fixed, n: 1 }])).ok, false);
    assert.equal((await store.consume(t + 60_000, [{ ...fixed, n: 1 }])).ok, true);
  });

  it("consume is all-or-nothing: if any op would exceed, none of the counters move", async () => {
    const store = new MemoryRateStore();
    const t = 2_000_000;
    const a: RateConsume = { key: "a", limit: 2, windowMs: 60_000, n: 1 };
    const b: RateConsume = { key: "b", limit: 1, windowMs: 60_000, n: 1 };
    assert.equal((await store.consume(t, [b])).ok, true);
    const denied = await store.consume(t + 10, [a, b]);
    assert.equal(denied.ok, false);
    assert.equal(denied.failedKey, "b");
    // `a` was not charged, so it can still take its full limit.
    assert.equal((await store.consume(t + 20, [{ ...a, n: 2 }])).ok, true);
    assert.equal((await store.consume(t + 20, [a])).ok, false);
  });

  it("peek does not increment, and a later consume still has the full budget", async () => {
    const store = new MemoryRateStore();
    const t = 3_000_000;
    const op: RateConsume = { key: "faucet:addr", limit: 1, windowMs: 60 * 60_000, n: 1 };
    const peeked = await store.peek(t, [op]);
    assert.equal(peeked.ok, true);
    assert.equal((await store.peek(t + 1, [op])).ok, true);
    assert.equal((await store.consume(t + 2, [op])).ok, true);
    assert.equal((await store.peek(t + 3, [op])).ok, false);
  });

  it("sliding windows count timestamps inside the look-back, not a first-hit start", async () => {
    const store = new MemoryRateStore();
    const op: RateConsume = { key: "swap:1.1.1.1", limit: 2, windowMs: 60_000, n: 1, algorithm: "sliding" };
    assert.equal((await store.consume(10_000, [op])).ok, true);
    assert.equal((await store.consume(40_000, [op])).ok, true);
    assert.equal((await store.consume(50_000, [op])).ok, false);
    // The first hit aged out, so a request at 10s+60s is allowed.
    assert.equal((await store.consume(70_001, [op])).ok, true);
  });

  it("reset(prefix) clears only matching keys", async () => {
    const store = new MemoryRateStore();
    const t = 4_000_000;
    assert.equal((await store.consume(t, [{ key: "rpc:1.1.1.1", limit: 1, windowMs: 60_000 }])).ok, true);
    assert.equal((await store.consume(t, [{ key: "xray:1.1.1.1", limit: 1, windowMs: 60_000 }])).ok, true);
    store.reset("rpc:");
    assert.equal((await store.consume(t, [{ key: "rpc:1.1.1.1", limit: 1, windowMs: 60_000 }])).ok, true);
    assert.equal((await store.consume(t, [{ key: "xray:1.1.1.1", limit: 1, windowMs: 60_000 }])).ok, false);
  });
});

describe("FakeRateStore", () => {
  it("records consume and peek calls and can be preloaded from an inner memory store", async () => {
    const fake = new FakeRateStore();
    const op: RateConsume = { key: "k", limit: 1, windowMs: 60_000 };
    assert.equal((await fake.consume(1, [op])).ok, true);
    assert.equal((await fake.peek(2, [op])).ok, false);
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[0]?.method, "consume");
    assert.equal(fake.calls[1]?.method, "peek");
    assert.deepEqual(fake.calls[0]?.ops, [op]);
  });
});

describe("createRateStore / getRateStore", () => {
  it("uses an in-memory store when neither Marketplace credential pair is set", () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    resetRateStoreCache();
    const store = createRateStore(process.env);
    assert.equal(store.backend, "memory");
    assert.ok(store instanceof MemoryRateStore);
    assert.equal(getRateStore().backend, "memory");
  });

  it("uses Redis when KV_REST_API_URL and KV_REST_API_TOKEN are set", () => {
    process.env.KV_REST_API_URL = "https://example-kv.upstash.io";
    process.env.KV_REST_API_TOKEN = "kv-write-token";
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRateStoreCache();
    const store = createRateStore(process.env);
    assert.equal(store.backend, "redis");
    assert.ok(store instanceof RedisRateStore);
    assert.equal(RATE_STORE_PREFIX, "rl:");
    assert.equal(RATE_STORE_TIMEOUT_MS, 300);
    assert.deepEqual(redisCredentials(process.env), {
      url: "https://example-kv.upstash.io",
      token: "kv-write-token",
    });
  });

  it("falls back to UPSTASH_REDIS_REST_URL and TOKEN when the KV pair is unset", () => {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    process.env.UPSTASH_REDIS_REST_URL = "https://example-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "example-token";
    resetRateStoreCache();
    const store = createRateStore(process.env);
    assert.equal(store.backend, "redis");
    assert.ok(store instanceof RedisRateStore);
    assert.deepEqual(redisCredentials(process.env), {
      url: "https://example-redis.upstash.io",
      token: "example-token",
    });
  });

  it("selects the KV write token over the Upstash pair and never uses the read-only token", () => {
    process.env.KV_REST_API_URL = "https://example-kv.upstash.io";
    process.env.KV_REST_API_TOKEN = "kv-write-token";
    process.env.KV_REST_API_READ_ONLY_TOKEN = "kv-readonly-token";
    process.env.KV_URL = "rediss://readonly-should-be-ignored";
    process.env.REDIS_URL = "rediss://also-ignored";
    process.env.UPSTASH_REDIS_REST_URL = "https://example-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "upstash-token";
    assert.deepEqual(redisCredentials(process.env), {
      url: "https://example-kv.upstash.io",
      token: "kv-write-token",
    });
    assert.ok(createRateStore(process.env) instanceof RedisRateStore);

    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    // Read-only token, KV_URL and REDIS_URL alone must not enable the Redis store.
    assert.equal(redisCredentials(process.env), null);
    assert.ok(createRateStore(process.env) instanceof MemoryRateStore);
  });
});

describe("RedisRateStore fallback and blocked-key cache", () => {
  it("fails closed (denies) when Redis throws and failOpen is off", async () => {
    const store = new RedisRateStore({ execute: async () => { throw new Error("down"); }, failOpen: false });
    const r = await store.consume(1, [{ key: "rpc:global", limit: 100, windowMs: 60_000 }]);
    assert.equal(r.ok, false);
    assert.equal(r.failedKey, "redis-unavailable");
  });
  it("falls back to memory when Redis throws, and memory keeps counting", async () => {
    const fallback = new MemoryRateStore();
    const store = new RedisRateStore({
      execute: async () => {
        throw new Error("redis down");
      },
      fallback,
      failOpen: true,
      timeoutMs: 300,
    });
    const op: RateConsume = { key: "ip:9.9.9.9", limit: 1, windowMs: 60_000 };
    assert.equal((await store.consume(1, [op])).ok, true);
    assert.equal((await store.consume(2, [op])).ok, false, "fallback memory must remember the first hit");
  });

  it("falls back to memory when Redis exceeds the 300ms timeout", async () => {
    const fallback = new MemoryRateStore();
    const store = new RedisRateStore({
      execute: () => new Promise<RateResult>(() => {}),
      fallback,
      failOpen: true,
      timeoutMs: RATE_STORE_TIMEOUT_MS,
    });
    const op: RateConsume = { key: "ip:8.8.8.8", limit: 1, windowMs: 60_000 };
    const started = Date.now();
    assert.equal((await store.consume(1, [op])).ok, true);
    assert.ok(Date.now() - started < 800, "timeout must not wait the SDK's 5s default");
    assert.equal((await store.consume(2, [op])).ok, false);
  });

  it("caches already-blocked keys in memory so a denied identifier does not call Redis again before reset", async () => {
    let calls = 0;
    const store = new RedisRateStore({
      execute: async () => {
        calls += 1;
        return { ok: false, remaining: 0, retryAfterSec: 30, failedKey: "ip:7.7.7.7" };
      },
      timeoutMs: 300,
    });
    const op: RateConsume = { key: "ip:7.7.7.7", limit: 1, windowMs: 60_000 };
    const first = await store.consume(10_000, [op]);
    assert.equal(first.ok, false);
    assert.equal(calls, 1);
    const second = await store.consume(10_500, [op]);
    assert.equal(second.ok, false);
    assert.equal(calls, 1, "blocked key must be answered from the in-memory cache");
    await store.consume(10_000 + 30_000, [op]);
    assert.equal(calls, 2, "cache expires at the retry time Redis returned");
  });
});

describe("routes use the shared store", () => {
  beforeEach(() => {
    process.env.HELIUS_API_KEY = KEY;
    process.env.RPC_ALLOWED_ORIGINS = EXT;
  });

  it("takeRateBudget and the X-ray cold budget go through the injected store", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    assert.equal((await takeRateBudget("1.2.3.4", 2, 1, 5_000_000, 1)).ok, true);
    const consume = fake.calls.filter((c) => c.method === "consume");
    assert.ok(consume.length >= 1);
    const keys = (consume[0]?.ops ?? []).map((op) => op.key).join(" ");
    assert.match(keys, /rpc:/);
    assert.match(keys, /1\.2\.3\.4/);

    fake.calls.length = 0;
    assert.equal(await takeColdScan(6_000_000), true);
    const cold = fake.calls.find((c) => c.method === "consume");
    assert.ok(cold, "takeColdScan should consume from the shared store");
    assert.match((cold?.ops ?? []).map((op) => op.key).join(" "), /xray:.*cold|cold/);
    assert.equal(cold?.ops?.[0]?.limit, XRAY_PUBLIC_COLD_LIMIT);
  });

  it("handleRpcProxy, handleXrayRequest and handleFrameCheck consume from the injected store", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);

    const rpcFetch = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const rpcReq = new Request(RPC_URL, {
      method: "POST",
      headers: { origin: EXT, "content-type": "application/json", "x-forwarded-for": "2.2.2.2" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBlockHeight" }),
    });
    assert.equal((await handleRpcProxy(rpcReq, { fetch: rpcFetch, now: () => 8_000_000 })).status, 200);
    // Redis burn fix 2026-12-31: a read batch counts its per-IP/global ops
    // per instance; only the shared upstream budget touches the store.
    assert.ok(fake.calls.some((c) => c.method === "consume" && (c.ops ?? []).some((op) => op.key.startsWith("upstream:"))));
    assert.equal(fake.calls.some((c) => (c.ops ?? []).some((op) => op.key.includes("2.2.2.2"))), false);

    fake.calls.length = 0;
    const wallet = Keypair.generate().publicKey.toBase58();
    const xrayReq = new Request(`https://app.solportalwallet.com/api/xray?address=${wallet}`, {
      headers: { "x-forwarded-for": "3.3.3.3" },
    });
    // Address validation precedes the limiter; the scan itself can fail — we only assert the store was used.
    await handleXrayRequest(xrayReq);
    assert.ok(fake.calls.some((c) => c.method === "consume" && (c.ops ?? []).some((op) => /xray/.test(op.key) && op.key.includes("3.3.3.3"))));

    fake.calls.length = 0;
    const frameReq = new Request("https://app.solportalwallet.com/api/frame-check?url=https://example.com/", {
      headers: { "x-forwarded-for": "4.4.4.4", "sec-fetch-site": "same-origin" },
    });
    await handleFrameCheck(frameReq, {
      fetch: (async () => new Response(null, { status: 204 })) as typeof fetch,
      resolve: async () => ["93.184.215.14"],
      now: () => 9_000_000,
    });
    assert.ok(fake.calls.some((c) => c.method === "consume" && (c.ops ?? []).some((op) => op.key.includes("4.4.4.4") && op.limit === FRAME_RATE_LIMIT)));
  });

  it("swap-build, support and the faucet consume or peek through the injected store", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);

    const swapReq = new Request("https://app.solportalwallet.com/api/swap-build", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "5.5.5.5" },
      body: "{}",
    });
    await handleSwapBuild(swapReq);
    const swapCall = fake.calls.find((c) => c.method === "consume" && (c.ops ?? []).some((op) => op.key.includes("5.5.5.5")));
    assert.ok(swapCall, "swap-build should consume from the shared store");
    assert.equal(swapCall?.ops?.[0]?.limit, SWAP_BUILD_LIMIT);
    assert.equal(swapCall?.ops?.[0]?.algorithm, "sliding");

    fake.calls.length = 0;
    process.env.SUPPORT_EMAIL = "owner@example.com";
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as typeof fetch;
    const supportReq = new Request("https://app.solportalwallet.com/api/support", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "6.6.6.6" },
      body: JSON.stringify({ question: "How do I back up my wallet phrase safely?" }),
    });
    try {
      await handleSupport(supportReq);
    } finally {
      globalThis.fetch = previousFetch;
    }
    const supportCall = fake.calls.find((c) => c.method === "consume" && (c.ops ?? []).some((op) => op.key.includes("6.6.6.6")));
    assert.ok(supportCall, "support should consume from the shared store");
    assert.equal(supportCall?.ops?.[0]?.limit, SUPPORT_MAX_PER_WINDOW);
    assert.equal(supportCall?.ops?.[0]?.algorithm, "sliding");

    fake.calls.length = 0;
    // A real keypair so faucetKey() accepts it; send() is stubbed and never broadcasts.
    process.env.DEVNET_FAUCET_SECRET = JSON.stringify(Array.from(Keypair.generate().secretKey));
    const faucetReq = new Request("https://app.solportalwallet.com/api/devnet-faucet", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ address: "11111111111111111111111111111111" }),
    });
    await handleDevnetFaucet(faucetReq, {
      now: () => 10_000_000,
      send: async () => {
        throw new Error("do not send");
      },
    });
    const peeked = fake.calls.find((c) => c.method === "peek");
    assert.ok(peeked, "faucet should peek the cooldown before sending");
    assert.ok((peeked?.ops ?? []).some((op) => op.key.includes("7.7.7.7")));
    assert.ok((peeked?.ops ?? []).some((op) => op.windowMs === FAUCET_COOLDOWN_MS));
    const consumedKeys = fake.calls
      .filter((c) => c.method === "consume")
      .flatMap((c) => (c.ops ?? []).map((op) => op.key));
    assert.ok(
      consumedKeys.some((key) => key.startsWith("faucet:attempt:")) &&
        consumedKeys.some((key) => key.startsWith("faucet:reserve:")),
      "a faucet attempt should consume its attempt and reservation limits",
    );
    assert.equal(
      consumedKeys.some((key) => key.startsWith("faucet:addr:") || key.startsWith("faucet:ip:")),
      false,
      "a failed faucet send must not start the cooldown",
    );
  });
});

describe("createRateStore production Redis-missing fail-loud", () => {
  it("attack: production with no pair denies consume/peek, backend unavailable", async () => {
    const store = createRateStore({ VERCEL_ENV: "production" });
    assert.equal(store.backend, "unavailable");
    const op: RateConsume = { key: "k", limit: 100, windowMs: 60_000 };
    assert.equal((await store.consume(1, [op])).ok, false);
    assert.equal((await store.consume(1, [op])).failedKey, "redis-unavailable");
    assert.equal((await store.peek(1, [op])).ok, false);
  });

  it("attack: production with a half pair denies too", async () => {
    const store = createRateStore({ NODE_ENV: "production", KV_REST_API_URL: "https://example-kv.upstash.io" });
    assert.equal(store.backend, "unavailable");
    assert.equal((await store.consume(1, [{ key: "k", limit: 1, windowMs: 60_000 }])).ok, false);
  });

  it("normal: preview and dev keep the memory fallback", async () => {
    for (const env of [{ VERCEL_ENV: "preview", NODE_ENV: "production" }, { NODE_ENV: "development" }, {}]) {
      const store = createRateStore(env);
      assert.equal(store.backend, "memory");
      assert.equal((await store.consume(1, [{ key: "k", limit: 1, windowMs: 60_000 }])).ok, true);
    }
  });

  it("normal: production with a full pair uses Redis", () => {
    const store = createRateStore({ VERCEL_ENV: "production", KV_REST_API_URL: "https://example-kv.upstash.io", KV_REST_API_TOKEN: "test-token" });
    assert.equal(store.backend, "redis");
  });
});

describe("createRateStore malformed Redis URL", () => {
  it("attack: rediss:// in the REST URL name denies in production instead of throwing", async () => {
    const store = createRateStore({ VERCEL_ENV: "production", KV_REST_API_URL: "rediss://example.invalid:6379", KV_REST_API_TOKEN: "test-token" });
    assert.equal(store.backend, "unavailable");
    assert.equal((await store.consume(1, [{ key: "k", limit: 1, windowMs: 60_000 }])).ok, false);
  });
  it("normal: malformed URL outside production keeps memory fallback", () => {
    const store = createRateStore({ VERCEL_ENV: "preview", KV_REST_API_URL: "rediss://example.invalid:6379", KV_REST_API_TOKEN: "test-token" });
    assert.equal(store.backend, "memory");
  });
});
