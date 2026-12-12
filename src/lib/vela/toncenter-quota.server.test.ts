// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Re-audit 2026-12-11 M1: Toncenter send headroom. The tier test in #181 ran
 * against MemoryRateStore, exactly where the Redis deny-cache bug could not
 * show, so the tiering tests here run through RedisRateStore itself (its
 * execute seam standing in for the Lua round trip). No network, no keys.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { FakeRateStore, MemoryRateStore, RedisRateStore, setRateStore, type RateStore } from "../rate-store.ts";
import { toncenterBudgetOps } from "../upstream-budget.server.ts";
import { handleTonSend } from "./ton-send.server.ts";
import { clearTonHistoryCache, handleTonHistory } from "./ton-history.server.ts";

const ADDR = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public abandon-phrase vector
const ENV_KEYS = [
  "UPSTREAM_TONCENTER_PER_MIN",
  "UPSTREAM_TONCENTER_PER_DAY",
  "UPSTREAM_TONCENTER_PER_IP_PER_MIN",
  "UPSTREAM_TONCENTER_PER_IP_PER_DAY",
] as const;
const saved = ENV_KEYS.map((k) => process.env[k]);

beforeEach(() => { for (const k of ENV_KEYS) delete process.env[k]; });

afterEach(() => {
  setRateStore(null);
  clearTonHistoryCache();
  ENV_KEYS.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
});

/** RedisRateStore with an in-memory backend behind the execute seam, counting round trips. */
function redisShaped(): { store: RateStore; calls: () => number } {
  const backend = new MemoryRateStore();
  let calls = 0;
  const store = new RedisRateStore({
    execute: async (now, ops, mode) => {
      calls += 1;
      return mode === "consume" ? backend.consume(now, ops) : backend.peek(now, ops);
    },
    failOpen: false,
  });
  return { store, calls: () => calls };
}

describe("Redis deny cache is scoped to the exact op (M1)", () => {
  it("a read/optional denial never blocks send headroom on the same instance", async () => {
    const { store, calls } = redisShaped();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "90", UPSTREAM_TONCENTER_PER_DAY: "9000" };
    assert.equal((await store.consume(1, toncenterBudgetOps("optional", 30, env))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("optional", 1, env))).ok, false);
    // The optional denial is cached, but reads still reach Redis and succeed.
    assert.equal((await store.consume(3, toncenterBudgetOps("read", 30, env))).ok, true);
    assert.equal((await store.consume(4, toncenterBudgetOps("read", 1, env))).ok, false);
    // And the reserved send third is still there, on this very instance.
    assert.equal((await store.consume(5, toncenterBudgetOps("send", 30, env))).ok, true);
    assert.equal((await store.consume(6, toncenterBudgetOps("send", 1, env))).ok, false);
    // The cache still does its job for the exact op that was refused.
    const before = calls();
    assert.equal((await store.consume(7, toncenterBudgetOps("read", 1, env))).ok, false);
    assert.equal(calls(), before, "an exact repeat is answered from the deny cache");
  });

  it("a read-tier DAY denial does not block sends for the rest of the day window", async () => {
    const { store } = redisShaped();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "9000", UPSTREAM_TONCENTER_PER_DAY: "90" };
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 60, env))).ok, true);
    const denied = await store.consume(2, toncenterBudgetOps("read", 1, env));
    assert.equal(denied.ok, false);
    assert.equal(denied.failedKey, "upstream:day:toncenter");
    assert.ok(denied.retryAfterSec > 3_600, "the cached denial really is hours long");
    // Hours later, same instance, the send third of the day is still usable.
    assert.equal((await store.consume(3_600_000, toncenterBudgetOps("send", 30, env))).ok, true);
  });

  it("refused at one cost does not prove a smaller cost is refused", async () => {
    const { store } = redisShaped();
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 119, {}))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("read", 3, {}))).ok, false);
    assert.equal((await store.consume(3, toncenterBudgetOps("read", 1, {}))).ok, true);
  });

  it("a Redis outage denial is bounded and never cached: recovery is immediate", async () => {
    const backend = new MemoryRateStore();
    let down = true;
    const store = new RedisRateStore({
      execute: async (now, ops, mode) => {
        if (down) throw new Error("redis down");
        return mode === "consume" ? backend.consume(now, ops) : backend.peek(now, ops);
      },
      failOpen: false,
    });
    const refused = await store.consume(1, toncenterBudgetOps("send", 3, {}, "203.0.113.7"));
    assert.equal(refused.ok, false, "fail closed, not an open per-instance budget");
    assert.equal(refused.failedKey, "redis-unavailable");
    down = false;
    assert.equal((await store.consume(2, toncenterBudgetOps("send", 3, {}, "203.0.113.7"))).ok, true);
  });
});

describe("one IP cannot spend the Toncenter budget (M1)", () => {
  it("the per-IP counter is shared across tiers: a third of the minute, a twentieth of the day", async () => {
    const store = new MemoryRateStore();
    // Switching tiers buys nothing: 30 read + 30 send is this IP's 60.
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 30, {}, "203.0.113.7"))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("send", 30, {}, "203.0.113.7"))).ok, true);
    const denied = await store.consume(3, toncenterBudgetOps("send", 1, {}, "203.0.113.7"));
    assert.equal(denied.ok, false);
    assert.equal(denied.failedKey, "upstream:toncenter:ip:203.0.113.7");
    // The rest of the shared minute is still there for everyone else.
    assert.equal((await store.consume(4, toncenterBudgetOps("send", 60, {}, "203.0.113.8"))).ok, true);

    const day = new MemoryRateStore();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "10000", UPSTREAM_TONCENTER_PER_DAY: "1000" };
    assert.equal((await day.consume(1, toncenterBudgetOps("send", 50, env, "203.0.113.7"))).ok, true);
    const dayDenied = await day.consume(2, toncenterBudgetOps("send", 1, env, "203.0.113.7"));
    assert.equal(dayDenied.ok, false);
    assert.equal(dayDenied.failedKey, "upstream:day:toncenter:ip:203.0.113.7");
    assert.equal((await day.consume(3, toncenterBudgetOps("send", 50, env, "203.0.113.8"))).ok, true);
  });

  it("no IP in the key means no per-IP ops, and shared defaults are unchanged", () => {
    const ops = toncenterBudgetOps("send", 3, {});
    assert.deepEqual(ops.map((o) => [o.key, o.limit]), [
      ["upstream:toncenter", 180],
      ["upstream:day:toncenter", 60_000],
    ]);
    assert.deepEqual(toncenterBudgetOps("send", 3, {}, "203.0.113.7").map((o) => o.limit), [180, 60_000, 60, 3_000]);
  });
});

function sendRequest(body: unknown, ip = "203.0.113.7"): Request {
  return new Request("https://app.solportalwallet.com/api/ton-send", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Toncenter answers for an uninitialized wallet; counts upstream calls. */
function toncenterFetch(): { fetch: typeof fetch; calls: () => number } {
  let calls = 0;
  const fetchMock = (async (url: string) => {
    calls += 1;
    const body = url.includes("getTransactions")
      ? { ok: true, result: [] }
      : url.includes("sendBoc")
        ? { ok: true, result: {} }
        : { ok: true, result: { state: "uninitialized", balance: "0", last_transaction_id: { lt: "0" }, sync_utime: 1 } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetchMock, calls: () => calls };
}

describe("send route validates before charging (M1)", () => {
  it("junk actions, addresses and bodies spend no quota and never reach Toncenter", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    const upstream = toncenterFetch();
    const junk: unknown[] = [
      "null",
      "[]",
      { action: "nope", address: ADDR },
      { action: "state", address: "not-an-address" },
      { action: "state", address: ADDR, destination: "not-an-address" },
      { action: "fee", address: ADDR, body: "!!!not-base64!!!" },
      { action: "fee", address: ADDR, body: "AAAA" }, // base64, but not an unsigned wallet body
      { action: "broadcast", boc: "!!!not-base64!!!" },
      { action: "broadcast" },
      { action: "confirm", address: ADDR, baselineLt: "1e9" },
      { action: "usdt" },
    ];
    for (const body of junk) {
      assert.equal((await handleTonSend(sendRequest(body), { fetch: upstream.fetch, now: 1_000_000 })).status, 400, JSON.stringify(body));
    }
    assert.equal(fake.calls.length, 0, "no budget was charged for junk");
    assert.equal(upstream.calls(), 0);
  });

  it("a valid request is charged its real cost plus the shared per-IP counter", async () => {
    const fake = new FakeRateStore();
    setRateStore(fake);
    const upstream = toncenterFetch();
    const res = await handleTonSend(sendRequest({ action: "broadcast", boc: "AAAA" }), { fetch: upstream.fetch, now: 1_000_000 });
    assert.equal(res.status, 200);
    const ops = fake.calls.find((c) => c.method === "consume")?.ops ?? [];
    const byKey = new Map(ops.map((o) => [o.key, o]));
    assert.equal(byKey.get("upstream:toncenter")?.n, 1);
    assert.equal(byKey.get("upstream:toncenter:ip:203.0.113.7")?.limit, 60);
    assert.equal(byKey.get("upstream:day:toncenter:ip:203.0.113.7")?.limit, 3_000);
  });

  it("one IP hammering confirm stops at a third of the minute, across routes; others still send", async () => {
    setRateStore(new MemoryRateStore());
    const upstream = toncenterFetch();
    const now = 2_000_000;
    // Confirm costs 3, so 20 polls is this IP's 60 — well under the route's
    // own 60 req/min, which used to allow the whole 180.
    for (let i = 0; i < 20; i++) {
      assert.equal((await handleTonSend(sendRequest({ action: "confirm", address: ADDR, baselineLt: "0" }), { fetch: upstream.fetch, now })).status, 200, `poll ${i}`);
    }
    assert.equal((await handleTonSend(sendRequest({ action: "confirm", address: ADDR, baselineLt: "0" }), { fetch: upstream.fetch, now })).status, 429);
    // Same IP, different route and tier: the counter follows it, no upstream call.
    const before = upstream.calls();
    const history = await handleTonHistory(
      new Request(`https://app.solportalwallet.com/api/ton-history?address=${ADDR}`, {
        headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" },
      }),
      { fetch: upstream.fetch, now },
    );
    assert.deepEqual(((await history.json()) as { txs: unknown }).txs, null);
    assert.equal(upstream.calls(), before);
    // A different IP still has the rest of the shared minute.
    assert.equal(
      (await handleTonSend(sendRequest({ action: "confirm", address: ADDR, baselineLt: "0" }, "203.0.113.8"), { fetch: upstream.fetch, now })).status,
      200,
    );
  });
});
