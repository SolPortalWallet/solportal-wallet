// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit PR2 adversarial regressions (M5-M13, L14/L15/L17/L20/L24/L27-L29/
 * L31/L32/L35). Behavioural where a handler/store seam exists; the Lua
 * scripts themselves are asserted structurally because no Redis runs here
 * (live Lua behaviour stays unproven until deploy).
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import {
  MemoryRateStore,
  RedisRateStore,
  rawClientIp,
  resetRateStoreCache,
  setRateStore,
  trustedClientIp,
  trustedIpOnly,
} from "./rate-store.ts";
import { isAnonRpcOrigin, paramProblem, resetRpcRateLimit, RPC_ANON_LIMIT, takeRateBudget } from "./rpc-proxy.server.ts";
import { verifyTelegramInitData } from "./telegram/verify-init-data.server.ts";
import { readBoundedBodyBytes, readBoundedResponseJson, readBoundedResponseText } from "./vela/bounded-body.server.ts";
import { handleFrameCheck, isPrivateAddress, resetFrameCheck } from "./vela/frame-check.server.ts";
import { MemoryGiveawayStore } from "./vela/giveaway-mainnet.server.ts";
import { GIVEAWAY_INTENT_TTL_MS, type GiveawayMainnetInternal } from "./vela/giveaway-mainnet.ts";
import { clearStakeCaches, handleStakeMarket } from "./vela/stake.server.ts";
import { handleTransakSession, resetTransakToken, transakConfig } from "./vela/transak.server.ts";
import { fallbackCardElement, renderCardPng, resetOgMemo } from "./vela/xray-og.server.ts";
import { handleTelegramWebhook, webhookSecret, WEBHOOK_URL } from "../routes/api/telegram-webhook.ts";

const NOW = 1_800_000_000_000;
const ADDR = "11111111111111111111111111111111";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

afterEach(() => {
  setRateStore(null);
  resetRateStoreCache();
  resetFrameCheck();
  clearStakeCaches();
  resetOgMemo();
  resetTransakToken();
});

describe("audit PR2: rate store + client IP (L14/L15)", () => {
  it("L14: same-millisecond sliding consumes carry distinct Lua member nonces", async () => {
    const calls: Array<{ script: string; keys: string[]; args: Array<string | number> }> = [];
    const store = new RedisRateStore({
      redis: {
        eval: async (script: string, keys: string[], args: Array<string | number>) => {
          calls.push({ script, keys, args });
          return [1, 0, 0, ""];
        },
      } as never,
      env: {},
    });
    const op = [{ key: "k", limit: 5, windowMs: 60_000, algorithm: "sliding" as const }];
    await store.consume(NOW, op);
    await store.consume(NOW, op);
    assert.equal(calls.length, 2);
    assert.match(calls[0]!.script, /now \.\. "-" \.\. nonce/);
    const nonceA = calls[0]!.args[calls[0]!.args.length - 1];
    const nonceB = calls[1]!.args[calls[1]!.args.length - 1];
    assert.ok(typeof nonceA === "string" && nonceA.length >= 32);
    assert.notEqual(nonceA, nonceB, "identical now must not collide on the ZADD member");
  });

  it("L15: deployed env ignores spoofable IP headers; only the trusted edge header counts", () => {
    const spoofed = new Request("https://app.solportalwallet.com/", {
      headers: { "x-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.10" },
    });
    assert.equal(trustedIpOnly({ VERCEL_ENV: "production" }), true);
    assert.equal(trustedIpOnly({ NODE_ENV: "production" }), true);
    assert.equal(rawClientIp(spoofed, { VERCEL_ENV: "production" }), "");
    assert.equal(rawClientIp(spoofed, { NODE_ENV: "production" }), "");
    assert.equal(trustedClientIp(spoofed), null);
    const trusted = new Request("https://app.solportalwallet.com/", {
      headers: { "x-vercel-forwarded-for": "203.0.113.7, 10.0.0.1", "x-forwarded-for": "198.51.100.9" },
    });
    assert.equal(rawClientIp(trusted, { VERCEL_ENV: "production" }), "203.0.113.7");
    assert.equal(trustedClientIp(trusted), "203.0.113.7");
    // Local/dev keeps the fallback (no trusted edge exists there).
    assert.equal(rawClientIp(spoofed, {}), "198.51.100.9");
    const garbage = new Request("https://app.solportalwallet.com/", {
      headers: { "x-vercel-forwarded-for": "not-an-ip" },
    });
    assert.equal(trustedClientIp(garbage), null);
  });
});

describe("audit PR2: bounded bodies (M6/L20)", () => {
  it("chunked oversized request body is cancelled at the cap, exact bytes preserved under it", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600).fill(97));
        controller.enqueue(new Uint8Array(600).fill(98));
        controller.enqueue(new Uint8Array(600).fill(99));
        controller.close();
      },
    });
    const req = new Request("https://app.solportalwallet.com/hook", {
      method: "POST",
      body: stream,
      // @ts-expect-error Node fetch requires duplex for stream bodies.
      duplex: "half",
    });
    assert.deepEqual(await readBoundedBodyBytes(req, 1024), { ok: false, reason: "too-large" });

    const raw = new Uint8Array([0x7b, 0xff, 0x7d]); // non-UTF8 byte: HMAC bytes must survive verbatim
    const okReq = new Request("https://app.solportalwallet.com/hook", { method: "POST", body: raw });
    const ok = await readBoundedBodyBytes(okReq, 1024);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.deepEqual([...ok.bytes], [0x7b, 0xff, 0x7d]);
  });

  it("oversized upstream response text/JSON is refused instead of buffered", async () => {
    assert.equal(await readBoundedResponseText(new Response("x".repeat(2048)), 1024), null);
    await assert.rejects(() => readBoundedResponseJson(new Response(JSON.stringify({ x: "y".repeat(2048) })), 1024));
    assert.deepEqual(await readBoundedResponseJson(new Response('{"ok":true}'), 1024), { ok: true });
  });
});

describe("audit PR2: OG render budget (M5)", () => {
  it("identical card key renders once; query rotation cannot force a re-render", async () => {
    resetOgMemo();
    const [a, b] = await Promise.all([
      renderCardPng(fallbackCardElement(), [], "audit-pr2-test-card"),
      renderCardPng(fallbackCardElement(), [], "audit-pr2-test-card"),
    ]);
    assert.equal(a, b, "same memo promise/bytes");
    assert.ok(a.byteLength > 0);
    const c = await renderCardPng(fallbackCardElement(), [], "audit-pr2-test-card");
    assert.equal(c, a);
  });
});

describe("audit PR2: Transak narrowed gate (M7)", () => {
  const baseEnv = {
    TRANSAK_ENV: "staging",
    TRANSAK_API_KEY: "key",
    TRANSAK_API_SECRET: "secret",
  };

  it("staging keys never mint from a production deploy", () => {
    assert.equal(transakConfig({ ...baseEnv, VERCEL_ENV: "production" }), null);
    assert.equal(transakConfig({ ...baseEnv, NODE_ENV: "production" }), null);
    assert.ok(transakConfig({ ...baseEnv, VERCEL_ENV: "preview" }));
    assert.ok(transakConfig(baseEnv));
  });

  it("global hour budget refuses before any Transak call; spoofed IP is not forwarded", async () => {
    const store = new MemoryRateStore();
    setRateStore(store);
    await store.consume(NOW, [{ key: "transak:global", limit: 60, windowMs: 3_600_000, n: 60 }]);
    let calls = 0;
    const res = await handleTransakSession(
      new Request("https://app.solportalwallet.com/api/transak-session", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.9" },
        body: JSON.stringify({ address: ADDR, usd: 10 }),
      }),
      {
        env: { ...baseEnv, VERCEL_ENV: "preview" },
        now: () => NOW,
        fetch: (async () => {
          calls++;
          return new Response("{}");
        }) as typeof fetch,
      },
    );
    assert.equal(res.status, 429);
    assert.equal(calls, 0);
  });
});

describe("audit PR2: RPC proxy budgets + param allowlists (M8)", () => {
  it("anon origin classification: app/listed known, extension/preview anon", () => {
    assert.equal(isAnonRpcOrigin("https://app.solportalwallet.com"), false);
    assert.equal(isAnonRpcOrigin("moz-extension://12345678-1234-1234-1234-123456789abc"), true);
    assert.equal(isAnonRpcOrigin("https://solportal-git-x.vercel.app"), true);
  });

  it("exhausted anon bucket does not consume known-origin capacity", async () => {
    // Redis burn fix 2026-12-31: read budgets count per instance, so
    // exhaust the anon bucket through takeRateBudget itself (75/IP x 4).
    setRateStore(new MemoryRateStore());
    resetRpcRateLimit();
    for (let i = 0; i < RPC_ANON_LIMIT / 75; i++) {
      assert.equal((await takeRateBudget(`203.0.113.${10 + i}`, 75, 0, NOW, 0, true)).ok, true);
    }
    const anon = await takeRateBudget("203.0.113.1", 1, 0, NOW, 0, true);
    assert.equal(anon.ok, false);
    const known = await takeRateBudget("203.0.113.2", 1, 0, NOW, 0, false);
    assert.equal(known.ok, true);
  });

  it("param allowlists refuse prototype keys, widened filters and oversized configs", () => {
    assert.ok(paramProblem("getTransaction", ["5".repeat(88), JSON.parse('{"__proto__":{"polluted":true}}')]));
    assert.ok(paramProblem("getTokenAccountsByOwner", [ADDR, { programId: TOKEN_PROGRAM, mint: ADDR }]));
    assert.ok(paramProblem("getTokenAccountsByOwner", [ADDR, {}]));
    assert.equal(paramProblem("getTokenAccountsByOwner", [ADDR, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]), null);
    assert.ok(paramProblem("simulateTransaction", ["AAAA", { accounts: { addresses: Array(65).fill(ADDR) } }]));
    assert.equal(
      paramProblem("simulateTransaction", ["AAAA", { replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: [ADDR] } }]),
      null,
    );
    assert.ok(paramProblem("sendTransaction", ["AAAA", { maxRetries: 11 }]));
    assert.ok(paramProblem("getAccountInfo", [ADDR, { encoding: "base64", dataSlice: { offset: 0, length: 1 } }]));
    assert.ok(paramProblem("requestAirdrop", [ADDR, 5_000_000_001]));
    assert.equal(paramProblem("getBalance", [ADDR, { commitment: "confirmed" }]), null);
  });
});

describe("audit PR2: frame-check budget + SSRF residuals (M9/L32)", () => {
  const frameReq = (target: string, firstParty = true) =>
    new Request(`https://app.solportalwallet.com/api/frame-check?url=${encodeURIComponent(target)}`, {
      headers: firstParty ? { "sec-fetch-site": "same-origin", "x-vercel-forwarded-for": "203.0.113.8" } : {},
    });

  it("non-first-party callers get 403 and no upstream fetch", async () => {
    setRateStore(new MemoryRateStore());
    let calls = 0;
    const res = await handleFrameCheck(frameReq("https://example.com/", false), {
      fetch: (async () => {
        calls++;
        return new Response(null, { status: 200 });
      }) as typeof fetch,
      resolve: async () => ["93.184.215.14"],
      now: () => NOW,
    });
    assert.equal(res.status, 403);
    assert.equal(calls, 0);
  });

  it("cache is query-aware and the global budget binds", async () => {
    const store = new MemoryRateStore();
    setRateStore(store);
    resetFrameCheck();
    let calls = 0;
    const deps = {
      fetch: (async () => {
        calls++;
        return new Response(null, { status: 200, headers: { "x-frame-options": "DENY" } });
      }) as typeof fetch,
      resolve: async () => ["93.184.215.14"],
      now: () => NOW,
    };
    assert.equal((await handleFrameCheck(frameReq("https://example.com/a?x=1"), deps)).status, 200);
    assert.equal((await handleFrameCheck(frameReq("https://example.com/a?x=1"), deps)).status, 200);
    assert.equal(calls, 1, "same query served from cache");
    assert.equal((await handleFrameCheck(frameReq("https://example.com/a?x=2"), deps)).status, 200);
    assert.equal(calls, 2, "different query is a different cache entry");
    await store.consume(NOW, [{ key: "frame:global", limit: 300, windowMs: 60_000, n: 298 }]); // +2 earlier calls = 300
    assert.equal((await handleFrameCheck(frameReq("https://example.com/a?x=3"), deps)).status, 429);
  });

  it("expanded/reserved IPv6 forms are private; ordinary public IPv6 is not", () => {
    for (const addr of [
      "0:0:0:0:0:0:0:1",
      "0:0:0:0:0:0:0:0",
      "::ffff:7f00:1",
      "64:ff9b::7f00:1",
      "64:ff9b:1::1",
      "100::1",
      "2001:db8::1",
      "2001:0db8:0:0:0:0:0:1",
      "2002:7f00:1::1",
      "3fff::1",
      "5f00::1",
      "fd00::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
    ]) {
      assert.equal(isPrivateAddress(addr), true, addr);
    }
    assert.equal(isPrivateAddress("2606:4700:4700::1111"), false);
    assert.equal(isPrivateAddress("93.184.215.14"), false);
  });
});

describe("audit PR2: stake market gate (M13)", () => {
  it("first-party only, then per-IP budget with retry-after", async () => {
    const store = new MemoryRateStore();
    setRateStore(store);
    clearStakeCaches();
    const bare = await handleStakeMarket(new Request("https://app.solportalwallet.com/api/stake"), NOW);
    assert.equal(bare.status, 403);
    await store.consume(NOW, [{ key: "stake-market:203.0.113.9", limit: 30, windowMs: 60_000, n: 30 }]);
    const limited = await handleStakeMarket(
      new Request("https://app.solportalwallet.com/api/stake", {
        headers: { "sec-fetch-site": "same-origin", "x-vercel-forwarded-for": "203.0.113.9" },
      }),
      NOW,
    );
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  });
});

describe("audit PR2: giveaway intent reserve (M10)", () => {
  it("one live unfunded reserve per IP, other IPs unaffected, expiry sweeps, TTL is 10m", async () => {
    assert.equal(GIVEAWAY_INTENT_TTL_MS, 600_000);
    const store = new MemoryGiveawayStore();
    const record = (id: string) => ({ id, state: "awaiting-funding" }) as GiveawayMainnetInternal;
    await store.create(record("drop-a"));
    await store.create(record("drop-b"));
    await store.create(record("drop-c"));
    const intent = (ipHash: string, now = NOW) => ({ ipHash, now, intentExpiresAt: now + GIVEAWAY_INTENT_TTL_MS });
    assert.equal(await store.reserve("drop-a", 1_000_000, intent("ip-1")), "reserved");
    assert.equal(await store.reserve("drop-b", 1_000_000, intent("ip-1")), "intent-ip-limit");
    assert.equal(await store.reserve("drop-b", 1_000_000, intent("ip-2")), "reserved");
    assert.equal(await store.reserve("drop-c", 1_000_000, intent("ip-3")), "too-many-drops");
    // After drop-a's intent expires, ip-1 may reserve again (sweep), once a slot frees.
    await store.release("drop-b");
    const later = NOW + GIVEAWAY_INTENT_TTL_MS + 1;
    assert.equal(await store.reserve("drop-c", 1_000_000, intent("ip-1", later)), "reserved");
  });
});

describe("audit PR2: Telegram dedupe + initData id (L24/L31)", () => {
  it("same update_id processes once; Redis down answers 503 for Telegram retry", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST-token";
    setRateStore(new MemoryRateStore());
    let calls = 0;
    const f = (async () => {
      calls++;
      return new Response('{"ok":true}');
    }) as unknown as typeof fetch;
    const body = { update_id: 987_654_321, message: { message_id: 1, chat: { id: 42, type: "private" }, text: "/start" } };
    const make = () =>
      new Request(WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": webhookSecret("123456:TEST-token") },
        body: JSON.stringify(body),
      });
    assert.equal((await handleTelegramWebhook(make(), { fetch: f, now: NOW })).status, 200);
    const dup = await handleTelegramWebhook(make(), { fetch: f, now: NOW });
    assert.equal(dup.status, 200);
    assert.equal(((await dup.json()) as { duplicate?: boolean }).duplicate, true);
    assert.equal(calls, 1, "duplicate update must not re-run side effects");

    setRateStore({
      backend: "redis",
      consume: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
      peek: async () => ({ ok: false, remaining: 0, retryAfterSec: 5, failedKey: "redis-unavailable" }),
      reset: () => {},
    } as never);
    const down = await handleTelegramWebhook(
      new Request(WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": webhookSecret("123456:TEST-token") },
        body: JSON.stringify({ ...body, update_id: 987_654_322 }),
      }),
      { fetch: f, now: NOW },
    );
    assert.equal(down.status, 503);
    assert.equal(calls, 1);
  });

  it("initData user.id must be a positive safe integer even with a valid HMAC", () => {
    const token = "123456:TEST-token";
    const nowSec = Math.floor(NOW / 1000);
    const signed = (id: unknown) => {
      const params = new URLSearchParams({
        auth_date: String(nowSec),
        user: JSON.stringify({ id, first_name: "T" }),
      });
      const dataCheck = [...params.entries()].sort().map(([k, v]) => `${k}=${v}`).join("\n");
      const secret = createHmac("sha256", "WebAppData").update(token).digest();
      const hash = createHmac("sha256", secret).update(dataCheck).digest("hex");
      params.set("hash", hash);
      return params.toString();
    };
    assert.equal(verifyTelegramInitData(signed(42), token, nowSec)?.id, 42);
    for (const bad of [42.5, -1, 0, "42", 2 ** 53, Number.MAX_SAFE_INTEGER + 2]) {
      assert.equal(verifyTelegramInitData(signed(bad), token, nowSec), null, String(bad));
    }
  });
});
