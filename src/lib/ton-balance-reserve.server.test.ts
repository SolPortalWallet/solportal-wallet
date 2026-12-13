// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** 2026-12-13: "— GRAM" with the graph already gone. Balance gets a reserve
 * inside the same ceilings, and failures finally say why (status only). */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, RedisRateStore, setRateStore } from "./rate-store.ts";
import { TONCENTER_COST, toncenterBudgetOps } from "./upstream-budget.server.ts";
import { clearToncenterDiagnostics, observeToncenterFetch, toncenterBudgetFailure } from "./toncenter-diagnostics.server.ts";
import { clearBalanceCache, handleChainBalance } from "./vela/chain-balance.server.ts";

const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public vector
const IP = "203.0.113.7";
const warnings: string[] = [];
const realWarn = console.warn;
beforeEach(() => { warnings.length = 0; clearToncenterDiagnostics(); clearBalanceCache(); console.warn = (...a: unknown[]) => { warnings.push(a.join(" ")); }; });
afterEach(() => { console.warn = realWarn; setRateStore(null); });

describe("balance reserve inside existing Toncenter ceilings", () => {
  it("defaults: reads 120/40k, balance 150/50k, send still 180/60k; per-IP 54/57/60", () => {
    const lim = (t: "optional" | "read" | "balance" | "send") => toncenterBudgetOps(t, 3, {}, IP).map((o) => o.limit);
    assert.deepEqual(lim("optional"), [60, 20_000, 48, 8_000]);
    assert.deepEqual(lim("read"), [120, 40_000, 54, 9_000]);
    assert.deepEqual(lim("balance"), [150, 50_000, 57, 9_500]);
    assert.deepEqual(lim("send"), [180, 60_000, 60, 10_000]);
  });
  it("history/jettons maxing the shared minute and day cannot starve balance or send", async () => {
    const store = new MemoryRateStore();
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 120, {}))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("read", 1, {}))).ok, false);
    assert.equal((await store.consume(3, toncenterBudgetOps("balance", 30, {}))).ok, true);
    assert.equal((await store.consume(4, toncenterBudgetOps("balance", 1, {}))).ok, false);
    assert.equal((await store.consume(5, toncenterBudgetOps("send", 30, {}))).ok, true);
    assert.equal((await store.consume(6, toncenterBudgetOps("send", 1, {}))).ok, false, "ceiling never raised");
    const day = new MemoryRateStore();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "1000000" };
    assert.equal((await day.consume(1, toncenterBudgetOps("read", 40_000, env))).ok, true);
    assert.equal((await day.consume(2, toncenterBudgetOps("balance", 10_000, env))).ok, true);
    assert.equal((await day.consume(3, toncenterBudgetOps("send", 10_000, env))).ok, true);
    assert.equal((await day.consume(4, toncenterBudgetOps("send", 1, env))).ok, false);
  });
  it("one read-maxed IP still gets exactly one balance, then send keeps the last 3", async () => {
    const store = new MemoryRateStore();
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 54, {}, IP))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("read", 1, {}, IP))).ok, false);
    assert.equal((await store.consume(3, toncenterBudgetOps("balance", TONCENTER_COST.chainBalance, {}, IP))).ok, true);
    assert.equal((await store.consume(4, toncenterBudgetOps("balance", 1, {}, IP))).ok, false);
    assert.equal((await store.consume(5, toncenterBudgetOps("send", 3, {}, IP))).ok, true);
  });
  it("normal minute still fits in real order: Home + X-ray/NFTs + prepare + execute + retry", async () => {
    const store = new MemoryRateStore(); const c = TONCENTER_COST; let t = 0;
    const spend = async (tier: "optional" | "read" | "balance" | "send", n: number) =>
      assert.equal((await store.consume(++t, toncenterBudgetOps(tier, n, {}, IP))).ok, true, `${tier} ${n}`);
    await spend("balance", c.chainBalance); await spend("read", c.history); await spend("send", c.jettonWallet);
    await spend("read", c.jettonsBase + 3); await spend("read", c.tonXrayCore + c.tonXrayActivity + c.nfts);
    await spend("send", c.state + c.jettonWallet); await spend("optional", c.dedustQuoteCold);
    await spend("send", c.state + c.jettonWallet); await spend("optional", c.dedustQuoteWarm + c.retry);
    await spend("send", c.fee + c.broadcast);
  });
  it("Redis deny cache: a read denial does not block the balance reserve", async () => {
    const backend = new MemoryRateStore();
    const store = new RedisRateStore({ execute: async (now, ops, mode) => mode === "consume" ? backend.consume(now, ops) : backend.peek(now, ops), failOpen: false });
    assert.equal((await store.consume(1, toncenterBudgetOps("read", 120, {}))).ok, true);
    assert.equal((await store.consume(2, toncenterBudgetOps("read", 3, {}))).ok, false);
    assert.equal((await store.consume(3, toncenterBudgetOps("balance", 3, {}))).ok, true);
  });
});

describe("status-only diagnostics", () => {
  it("classifies budget keys and drops the IP", () => {
    assert.equal(toncenterBudgetFailure("upstream:toncenter"), "budget-shared-minute");
    assert.equal(toncenterBudgetFailure("upstream:day:toncenter"), "budget-shared-day");
    assert.equal(toncenterBudgetFailure(`upstream:toncenter:ip:${IP}`), "budget-ip-minute");
    assert.equal(toncenterBudgetFailure(`upstream:day:toncenter:ip:${IP}`), "budget-ip-day");
    assert.equal(toncenterBudgetFailure("redis-unavailable"), "rate-store-unavailable");
    assert.equal(toncenterBudgetFailure("chainbal:global"), "budget-route-global");
    assert.equal(toncenterBudgetFailure(`chainbal:${IP}`), "budget-route-ip");
  });
  it("observer: 401/403/429/5xx/timeout/network/parse, bad status survives later 200s", async () => {
    const see = async (f: typeof fetch) => { const o = observeToncenterFetch(f); await o.fetch("https://toncenter.com/x").catch(() => {}); return o.failure(); };
    for (const [status, want] of [[401, "upstream-401"], [403, "upstream-403"], [429, "upstream-429"], [400, "upstream-4xx"], [502, "upstream-5xx"], [200, "upstream-parse"]] as const)
      assert.equal(await see((async () => new Response("{}", { status })) as typeof fetch), want);
    const timeout = new Error("t"); timeout.name = "TimeoutError";
    assert.equal(await see((async () => { throw timeout; }) as typeof fetch), "upstream-timeout");
    assert.equal(await see((async () => { throw new Error("down"); }) as typeof fetch), "upstream-network");
    let n = 0; const o = observeToncenterFetch((async () => new Response("{}", { status: ++n === 1 ? 429 : 200 })) as typeof fetch);
    await o.fetch("https://toncenter.com/a"); await o.fetch("https://toncenter.com/b");
    assert.equal(o.failure(), "upstream-429", "jettons: wallets 429, transfers 200");
  });
  it("route logs one throttled line, no address/IP/key, and still answers null not 0", async () => {
    setRateStore(new MemoryRateStore());
    const req = () => new Request(`https://app.solportalwallet.com/api/chain-balance?chain=ton&address=${TON}`, { headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": IP } });
    const f = (async () => new Response("{}", { status: 403 })) as typeof fetch;
    for (let i = 0; i < 2; i++) {
      const body = await (await handleChainBalance(req(), { fetch: f, env: { TONCENTER_API_KEY: "test-key-value" }, now: 1_000_000 + i, sleep: async () => {} })).json();
      assert.equal(body.balance, null);
    }
    assert.deepEqual(warnings, ["[solportal] toncenter route=chain-balance failure=upstream-403"]);
    assert.ok(!warnings.join(" ").includes(TON) && !warnings.join(" ").includes(IP) && !warnings.join(" ").includes("test-key"));
  });
  it("shared-day denial is named, and balance reserve answers after reads are spent", async () => {
    const store = new MemoryRateStore(); setRateStore(store);
    const now = 2_000_000;
    assert.equal((await store.consume(now, toncenterBudgetOps("read", 120, {}))).ok, true);
    const req = new Request(`https://app.solportalwallet.com/api/chain-balance?chain=ton&address=${TON}`, { headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": IP } });
    const ok = (async () => new Response(JSON.stringify({ ok: true, result: "0" }))) as typeof fetch;
    assert.equal((await (await handleChainBalance(req, { fetch: ok, env: {}, now, sleep: async () => {} })).json()).balance, "0", "proven 0, not faked");
    assert.deepEqual(warnings, []);
  });
});

describe("per-IP daily lockout fix (2026-12-13 budget-ip-day)", () => {
  const c = TONCENTER_COST;
  const home = async (store: MemoryRateStore, t: number, ip = IP) => {
    for (const [tier, n] of [["balance", c.chainBalance], ["read", c.history], ["send", c.jettonWallet], ["read", c.jettonsBase + 3]] as const)
      assert.equal((await store.consume(t, toncenterBudgetOps(tier, n, {}, ip))).ok, true, `${tier} at ${t}`);
  };
  it("heavy day fits: 500 uncached cold Homes plus quotes/checks, one IP", async () => {
    const store = new MemoryRateStore();
    // 13 units a Home, one a minute so the minute bound is not the subject.
    for (let i = 0; i < 500; i++) await home(store, 1_000 + i * 61_000);
    // 6,500 spent; optional stops at 8,000, so quotes still fit after.
    assert.equal((await store.consume(500 * 61_000, toncenterBudgetOps("optional", c.dedustQuoteCold, {}, IP))).ok, true);
    assert.equal((await store.consume(501 * 61_000, toncenterBudgetOps("read", c.jettonCheck + c.tonXrayCore + c.nfts, {}, IP))).ok, true);
  });
  it("a counter already spent to the old 3,000 cap is unblocked on deploy", async () => {
    const store = new MemoryRateStore();
    const old = { UPSTREAM_TONCENTER_PER_MIN: "1000000", UPSTREAM_TONCENTER_PER_IP_PER_MIN: "1000000", UPSTREAM_TONCENTER_PER_IP_PER_DAY: "3000" };
    assert.equal((await store.consume(1_000, toncenterBudgetOps("send", 3_000, old, IP))).ok, true);
    assert.equal((await store.consume(2_000, toncenterBudgetOps("balance", 3, old, IP))).ok, false, "old lockout");
    await home(store, 122_000); // new defaults, next minute: balance/history/jettons all answer
  });
  it("one IP still cannot take the shared day; boundary and unknown bucket", async () => {
    const store = new MemoryRateStore();
    const env = { UPSTREAM_TONCENTER_PER_MIN: "1000000", UPSTREAM_TONCENTER_PER_IP_PER_MIN: "1000000" };
    assert.equal((await store.consume(1, toncenterBudgetOps("send", 10_000, env, IP))).ok, true, "exact boundary");
    const denied = await store.consume(2, toncenterBudgetOps("send", 1, env, IP));
    assert.equal(denied.ok, false); assert.equal(denied.failedKey, `upstream:day:toncenter:ip:${IP}`);
    assert.equal((await store.consume(3, toncenterBudgetOps("send", 10_000, env, "203.0.113.8"))).ok, true, "five sixths left for others");
    assert.deepEqual(toncenterBudgetOps("send", 3, {}, "unknown").map((o) => o.limit), [180, 60_000, 60, 10_000]);
    // Reads from many IPs still cannot eat the shared balance/send reserve.
    const shared = new MemoryRateStore();
    for (let i = 0; i < 5; i++) await shared.consume(i + 1, toncenterBudgetOps("read", 9_000, env, `203.0.113.${10 + i}`));
    assert.equal((await shared.consume(9, toncenterBudgetOps("balance", 3, env, "203.0.113.99"))).ok, true);
    assert.equal((await shared.consume(10, toncenterBudgetOps("send", 3, env, "203.0.113.99"))).ok, true);
  });
});
