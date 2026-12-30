// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Reverse route (ton.ton -> sol.sol) through /api/xchain/{quote,swap}, with a fake Instaswap. */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, setLedger } from "./xchain.server.ts";
import { clearXchainCaches, handleQuote, handleSwap } from "./xchain-handlers.server.ts";

const ORIGIN = "https://app.solportalwallet.com";
const env = { INSTASWAP_AFFILIATE_ID: "F0S34SJY", INSTASWAP_UPSTREAM_PER_MIN: "1000" };
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const EXPIRY = new Date(NOW + 60 * 60_000).toISOString();
const REFUND = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const DEPOSIT = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const SOL = "11111111111111111111111111111111";
const ROUTE = { direction: "ton_to_sol", from: "ton.ton", to: "sol.sol" };

const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });

type Call = { url: string; body: Record<string, unknown> | null; headers: Record<string, string> };
function upstream(replies: Record<string, { status?: number; json: unknown } | ((body: Record<string, unknown> | null, n: number) => { status?: number; json: unknown })>) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: u, body, headers: { ...(init?.headers as Record<string, string>) } });
    const key = Object.keys(replies).find((k) => u.includes(k));
    const n = key ? (counts.get(key) ?? 0) + 1 : 0;
    if (key) counts.set(key, n);
    const found = key ? replies[key]! : { status: 404, json: { error: "nope" } };
    const r = typeof found === "function" ? found(body, n) : found;
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, f };
}

const QUOTE = {
  estimatedOut: 0.65, estimatedOutUsd: 37.5, depositAmountExact: "50", depositAmountUsd: 38, etaSeconds: 300,
  minMaxInfo: { minimum: 13.5, minimumUsd: 10.2 },
  feeBreakdown: [
    { type: "network", asset: "SOL", amountUsd: 0.05 },
    { type: "instaswap", asset: "TON", amountUsd: 0.1 },
    { type: "affiliate", asset: "TON", amountUsd: 0.1 },
  ],
};
const ORDER = {
  txid: "REVERSE1", ownerToken: "OWNER_TOKEN_R", depositAddress: DEPOSIT, depositMemo: null, memo: null,
  depositTokenSymbol: "TON", depositNetwork: "ton", depositAmountExact: "50", estimatedOut: 0.65,
  etaSeconds: 300, expiresAt: EXPIRY, refundAddress: REFUND,
  depositInfo: [{ depositAddress: DEPOSIT, depositNetwork: "ton", depositToken: "TON", depositMemo: null, memo: null, refundAddress: REFUND, expiresAt: EXPIRY }],
};
const STATUS = {
  state: "awaiting_deposit", expired: false, deposit_address: DEPOSIT, recipient_address: SOL,
  expected_output: 0.65, from_token: "TON", to_token: "SOL",
  assets: { fromToken: "ton", fromNetwork: "ton", toToken: "sol", toNetwork: "sol" },
  expires_at: new Date(NOW + 60 * 60_000 + 4_000).toISOString(),
};
const swapBody = { ...ROUTE, amount: "50", recipientAddress: SOL, refundAddress: REFUND, expectedOut: 0.65 };
const happy = () => upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: ORDER }, "status-lite": { json: STATUS } });

let ledger: MemoryLedger;
describe("reverse xchain handlers", () => {
  beforeEach(() => {
    setRateStore(new MemoryRateStore());
    ledger = new MemoryLedger();
    setLedger(ledger);
    clearXchainCaches();
  });
  afterEach(() => { setRateStore(null); resetRateStoreCache(); setLedger(null); });

  it("quote: fixed ton.ton -> sol.sol upstream, TON-named fields back", async () => {
    const { calls, f } = happy();
    const res = await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount: "50.0" }), { fetch: f, env, now: NOW });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(calls[0]!.body, { affiliateId: "F0S34SJY", from: "ton.ton", to: "sol.sol", amount: "50", minMaxInfo: true });
    assert.deepEqual([body.direction, body.quote.amountTon, body.quote.estimatedOut, body.quote.minAmountTon], ["ton_to_sol", "50", 0.65, 13.5]);
    assert.ok(!("minAmountSol" in body.quote));
  });

  it("whitelist: no jetton source, no arbitrary reverse, no unknown direction, forward stays sol.sol", async () => {
    const { calls, f } = happy();
    const bad = [
      { direction: "ton_to_sol", from: "ton.usdt", to: "sol.sol", amount: "50" },
      { direction: "ton_to_sol", from: "ton.ton", to: "sol.usdc", amount: "50" },
      { direction: "ton_to_sol", from: "eth.eth", amount: "50" },
      { direction: "reverse", amount: "50" },
      { from: "ton.ton", to: "ton.ton", amount: "0.5" },
    ];
    for (const b of bad) {
      setRateStore(new MemoryRateStore());
      const res = await handleQuote(post("/api/xchain/quote", b), { fetch: f, env, now: NOW });
      assert.equal(res.status, 400, JSON.stringify(b));
      assert.equal((await res.json()).reason, "bad_target");
    }
    const swap = await handleSwap(post("/api/xchain/swap", { ...swapBody, from: "ton.usdt" }), { fetch: f, env, now: NOW });
    assert.equal(swap.status, 400, "USDT reverse is rejected server-side, order and all");
    assert.equal(calls.length, 0, "nothing reached Instaswap");
  });

  it("quote: over the 75 GRAM cap and excess precision never leave the server", async () => {
    const { calls, f } = happy();
    for (const amount of ["75.000000001", "100", "1.0000000001", "0"]) {
      setRateStore(new MemoryRateStore());
      assert.equal((await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount }), { fetch: f, env, now: NOW })).status, 400, amount);
    }
    assert.equal(calls.length, 0);
  });

  it("quote: a too-small amount is a TON minimum, and a busy route is retried", async () => {
    const small = upstream({ "/quote-lite": { json: { estimatedOut: 0, minMaxInfo: { minimum: 13.5, minimumUsd: 10.2 } } } });
    const res = await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount: "1" }), { fetch: small.f, env, now: NOW });
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), {
      error: "That amount is too small for this route. Minimum for this route is about 13.5000 GRAM.",
      reason: "minimum", minAmountTon: 13.5, minAmountUsd: 10.2,
    });
    const busy = upstream({ "/quote-lite": (_b, n) => (n === 1 ? { status: 503, json: { error: "Route is temporarily busy.", reason: "route_busy_upstream" } } : { json: QUOTE }) });
    const ok = await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount: "50" }), { fetch: busy.f, env, now: NOW, sleep: async () => {} });
    assert.equal(ok.status, 200);
    assert.equal(busy.calls.length, 2);
  });

  it("caches never cross directions: 1 SOL forward and 1 GRAM reverse are two quotes", async () => {
    const { calls, f } = upstream({
      "/quote-lite": (b) => ({ json: b?.from === "ton.ton" ? { ...QUOTE, estimatedOut: 0.013 } : { ...QUOTE, estimatedOut: 75.2, minMaxInfo: { minimum: 0.17 } } }),
    });
    const fwd = await (await handleQuote(post("/api/xchain/quote", { amount: "1", to: "ton.ton" }), { fetch: f, env, now: NOW })).json();
    const rev = await (await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount: "1" }), { fetch: f, env, now: NOW })).json();
    assert.equal(fwd.quote.estimatedOut, 75.2);
    assert.equal(rev.quote.estimatedOut, 0.013);
    assert.equal(calls.length, 2);
    await handleQuote(post("/api/xchain/quote", { ...ROUTE, amount: "1" }), { fetch: f, env, now: NOW + 1_000 });
    assert.equal(calls.length, 2, "the reverse cache still works on its own side");
  });

  it("swap: re-quote, strict order, one owner-token status read, token never returned", async () => {
    const { calls, f } = happy();
    const res = await handleSwap(post("/api/xchain/swap", swapBody), { fetch: f, env, now: NOW });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(!JSON.stringify(body).includes("OWNER_TOKEN_R"));
    assert.deepEqual(calls.map((c) => c.url.split(".com")[1]), ["/quote-lite", "/swap-lite", "/swap/REVERSE1/status-lite"]);
    assert.deepEqual(calls[1]!.body, { affiliateId: "F0S34SJY", from: "ton.ton", to: "sol.sol", amount: "50", recipientAddress: SOL, refundAddress: REFUND });
    assert.equal(calls[2]!.headers["X-Swap-Token"], "OWNER_TOKEN_R");
    assert.deepEqual([body.swap.depositAddress, body.swap.depositAmount, body.swap.depositMemo, body.swap.expiresAt, body.minReceived], [DEPOSIT, "50", null, EXPIRY, 0.65 * 0.99]);
    assert.deepEqual([body.direction, body.recipientAddress, body.refundAddress], ["ton_to_sol", SOL, REFUND]);
    const rec = await ledger.get("REVERSE1");
    assert.deepEqual(
      [rec?.direction, rec?.from, rec?.to, rec?.amountSol, rec?.amountTon, rec?.ownerToken, rec?.state],
      ["ton_to_sol", "ton.ton", "sol.sol", 0, 50, "OWNER_TOKEN_R", "awaiting_deposit"],
    );
  });

  it("swap: minimum, moved price and over-cap fees refuse before any order", async () => {
    const cases: [string, unknown, Record<string, unknown>, number][] = [
      ["minimum", QUOTE, { amount: "10" }, 422],
      ["quote_moved", { ...QUOTE, estimatedOut: 0.6 }, {}, 409],
      ["fee_too_high", { ...QUOTE, feeBreakdown: [{ type: "instaswap", asset: "TON", amountUsd: 3 }] }, {}, 422],
      ["fees_unpriced", { ...QUOTE, depositAmountUsd: undefined, estimatedOutUsd: undefined, feeBreakdown: [] }, {}, 422],
    ];
    for (const [reason, quote, extra, status] of cases) {
      setRateStore(new MemoryRateStore());
      clearXchainCaches();
      const { calls, f } = upstream({ "/quote-lite": { json: quote }, "/swap-lite": { json: ORDER } });
      const res = await handleSwap(post("/api/xchain/swap", { ...swapBody, ...extra }), { fetch: f, env, now: NOW });
      assert.equal(res.status, status, reason);
      const body = await res.json();
      assert.equal(body.reason, reason);
      if (reason === "minimum") assert.equal(body.minAmountTon, 13.5);
      if (reason === "fee_too_high") assert.match(body.error, /of your GRAM/);
      assert.ok(!calls.some((c) => c.url.endsWith("/swap-lite")), reason);
    }
  });

  it("swap: bad addresses, no approved estimate and a memo order are all refused", async () => {
    const { calls, f } = happy();
    for (const b of [
      { ...swapBody, recipientAddress: REFUND },
      { ...swapBody, refundAddress: `0:${"a".repeat(64)}` },
      { ...swapBody, expectedOut: undefined },
    ]) {
      setRateStore(new MemoryRateStore());
      assert.equal((await handleSwap(post("/api/xchain/swap", b), { fetch: f, env, now: NOW })).status, 400);
    }
    assert.equal(calls.length, 0);
    const memo = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: { ...ORDER, depositMemo: "991" } }, "status-lite": { json: STATUS } });
    const res = await handleSwap(post("/api/xchain/swap", swapBody), { fetch: memo.f, env, now: NOW });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).reason, "order_refused");
    assert.ok(!memo.calls.some((c) => c.url.includes("status-lite")), "a refused order is not even verified");
    assert.equal(await ledger.get("REVERSE1"), null);
  });

  it("swap: an order the status read cannot prove is never handed out", async () => {
    for (const status of [
      { ...STATUS, recipient_address: "So11111111111111111111111111111111111111112" },
      { ...STATUS, assets: { ...STATUS.assets, fromToken: "usdt" } },
      { ...STATUS, expected_output: 0.6 },
    ]) {
      setRateStore(new MemoryRateStore());
      clearXchainCaches();
      const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: ORDER }, "status-lite": { json: status } });
      const res = await handleSwap(post("/api/xchain/swap", swapBody), { fetch: f, env, now: NOW });
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.reason, "order_unverified");
      assert.ok(!JSON.stringify(body).includes(DEPOSIT), "no deposit address leaks from a refusal");
      assert.equal(calls.filter((c) => c.url.includes("status-lite")).length, 1, "exactly one status read");
      assert.equal(await ledger.get("REVERSE1"), null);
    }
    // The status read itself failing is the same refusal, not a pass.
    setRateStore(new MemoryRateStore());
    clearXchainCaches();
    const down = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: ORDER }, "status-lite": { status: 500, json: {} } });
    assert.equal((await handleSwap(post("/api/xchain/swap", swapBody), { fetch: down.f, env, now: NOW })).status, 502);
  });

  it("swap: a worse created order is refused by the 1% guard", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: { ...ORDER, estimatedOut: 0.64 } }, "status-lite": { json: STATUS } });
    const res = await handleSwap(post("/api/xchain/swap", swapBody), { fetch: f, env, now: NOW });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).reason, "worse_rate");
    assert.ok(!calls.some((c) => c.url.includes("status-lite")));
  });

  it("swap: a ledger write that fails keeps the deposit address back", async () => {
    setLedger({ put: async () => { throw new Error("redis down"); }, get: async () => null, setState: async () => {}, month: async () => [] });
    const { f } = happy();
    const res = await handleSwap(post("/api/xchain/swap", swapBody), { fetch: f, env, now: NOW });
    assert.equal(res.status, 502);
    assert.ok(!JSON.stringify(await res.json()).includes(DEPOSIT));
  });
});
