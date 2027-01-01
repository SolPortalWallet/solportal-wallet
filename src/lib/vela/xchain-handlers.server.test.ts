// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, RedisLedger, setLedger, adminAuthorized, parseSubAffiliates, verifyWebhookSignature } from "./xchain.server.ts";
import { clearXchainCaches, handleAdmin, handleQuote, handleStatus, handleSwap, handleWebhook } from "./xchain-handlers.server.ts";

const ORIGIN = "https://app.solportalwallet.com";
const AFF = "F0S34SJY";
const HOOK = "test-hook-secret";
const ADMIN = "a".repeat(32);
const env = { INSTASWAP_AFFILIATE_ID: AFF, XCHAIN_ADMIN_TOKEN: ADMIN, INSTASWAP_WEBHOOK_SECRET: HOOK, INSTASWAP_SUB_AFFILIATES: "gamea=SUBTOKEN_A", INSTASWAP_UPSTREAM_PER_MIN: "1000" };
const TON = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const SOL_SELF = "11111111111111111111111111111111";
const DEPOSIT = "So11111111111111111111111111111111111111112";

// The app always sends expectedOut (the approved estimate) on a forward swap, and the server
// now requires it; the harness supplies the QUOTE figure unless a test says otherwise (null = missing).
const post = (path: string, body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : body;
  const withQuote = path === "/api/xchain/swap" && b && typeof b === "object" && !("expectedOut" in b) && !("direction" in b) ? { ...b, expectedOut: 52.5 } : b;
  return new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(withQuote) });
};
const get = (path: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => new Request(`${ORIGIN}${path}`, { headers });

type Call = { url: string; body: Record<string, unknown> | null; headers: Record<string, string> };
function upstream(replies: Record<string, { status?: number; json: unknown; retryAfter?: string }>, opts: { verify?: { status?: number; json: unknown } } = {}) {
  const calls: Call[] = [];
  let verified = false;
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : null, headers: { ...(init?.headers as Record<string, string>) } });
    // The first status-lite read after a creation is the owner-token proof. By default the mock
    // proves the order that was just asked for (recipient/route from the swap-lite call, deposit
    // and figures from its reply), mirroring the reverse route's verified live shape; a test can
    // hand in its own proof reply, and later status polls use `replies` as before.
    if (u.includes("/status-lite") && !verified && calls.some((c) => c.url.endsWith("/swap-lite"))) {
      verified = true;
      if (opts.verify) return new Response(JSON.stringify(opts.verify.json), { status: opts.verify.status ?? 200, headers: { "content-type": "application/json" } });
      const asked = calls.find((c) => c.url.endsWith("/swap-lite"))!.body!;
      const order = (replies["/swap-lite"]?.json ?? SWAP) as Record<string, unknown>;
      const [toNetwork, toToken] = String(asked.to).split(".");
      const proof = {
        state: "awaiting_deposit", expired: false, depositSeen: false,
        deposit_address: order.depositAddress, recipient_address: asked.recipientAddress,
        expected_output: Number(order.estimatedOut), from_token: "SOL", to_token: String(toToken).toUpperCase(),
        assets: { fromToken: "sol", fromNetwork: "sol", toToken, toNetwork },
        expires_at: order.expiresAt,
      };
      return new Response(JSON.stringify(proof), { status: 200, headers: { "content-type": "application/json" } });
    }
    const key = Object.keys(replies).find((k) => u.includes(k));
    const r = key ? replies[key]! : { status: 404, json: { error: "nope" } };
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json", ...(r.retryAfter ? { "retry-after": r.retryAfter } : {}) } });
  }) as typeof fetch;
  return { calls, f };
}

const QUOTE = {
  estimatedOut: "52.5",
  estimatedOutUsd: "42.1",
  depositAmount: "0.5",
  depositAmountUsd: "42.4",
  etaSeconds: 300,
  feeBreakdown: [
    { type: "network", asset: "TON", amountUsd: "0.05" },
    { type: "instaswap", asset: "SOL", amountUsd: "0.13" },
    { type: "affiliate", asset: "SOL", amountUsd: "0.13" },
  ],
};
const SWAP = { txid: "SWAP1234", ownerToken: "OWNER_TOKEN_1", estimatedOut: "52.4", etaSeconds: 300, depositAddress: DEPOSIT, depositAmountExact: "0.5", depositMemo: null, expiresAt: "2026-12-07T06:00:00Z" };
const sign = (raw: string, secret = HOOK) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const hook = (body: unknown, sig?: string) => {
  const raw = JSON.stringify(body);
  return new Request(`${ORIGIN}/api/xchain/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-instaswap-signature": sig ?? sign(raw) }, body: raw });
};

let ledger: MemoryLedger;

describe("/api/xchain handlers", () => {
  beforeEach(() => {
    setRateStore(new MemoryRateStore());
    ledger = new MemoryLedger();
    setLedger(ledger);
    clearXchainCaches();
  });
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  it("answers 503 not_configured without INSTASWAP_AFFILIATE_ID and never calls upstream", async () => {
    const { calls, f } = upstream({});
    for (const res of [
      await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: f, env: {} }),
      await handleSwap(post("/api/xchain/swap", {}), { fetch: f, env: {} }),
      await handleStatus(get("/api/xchain/status?id=SWAP1234"), { fetch: f, env: {} }),
    ]) {
      assert.equal(res.status, 503);
      assert.equal((await res.json()).reason, "not_configured");
    }
    assert.equal(calls.length, 0);
  });

  it("quote: sends the documented quote-lite body with the env affiliateId", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE } });
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.50" }), { fetch: f, env, now: 1 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.quote.estimatedOut, 52.5);
    assert.equal(calls[0]!.url, "https://walletlessapi.instaswap.com/quote-lite");
    assert.deepEqual(calls[0]!.body, { affiliateId: AFF, from: "sol.sol", to: "ton.gram", amount: "0.5", minMaxInfo: true });
    assert.equal(calls[0]!.headers["X-Sub-Affiliate-Id"], undefined);
    assert.ok(!JSON.stringify(body).includes(AFF), "affiliate id never reaches the client");
  });

  it("quote: refuses cross-site callers, bad amounts and amounts over the send cap", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE } });
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "0.5" }, {}), { fetch: f, env })).status, 403);
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "1.5" }), { fetch: f, env })).status, 400);
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "abc" }), { fetch: f, env })).status, 400);
    assert.equal(calls.length, 0);
  });

  it("quote: passes upstream refusals that are not about the amount through as 422 with reason", async () => {
    const { f } = upstream({ "/quote-lite": { status: 400, json: { error: "Pair is disabled", reason: "pair_disabled" } } });
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.001" }), { fetch: f, env });
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), { error: "Pair is disabled", reason: "pair_disabled" });
  });

  it("quote: an amount under the route minimum is 422 in plain words, never a connection error", async () => {
    // The shape that used to lose the minimum: no usable estimate, so trimQuote dropped minMaxInfo too.
    const noEstimate = upstream({ "/quote-lite": { json: { estimatedOut: 0, minMaxInfo: { minimum: 0.17276303486612915, minimumUsd: 10.71 } } } });
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.001", to: "ton.ton" }), { fetch: noEstimate.f, env });
    assert.equal(res.status, 422);
    assert.deepEqual(await res.json(), {
      error: "That amount is too small for this route. Minimum for this route is about 0.1728 SOL.",
      reason: "minimum",
      minAmountSol: 0.17276303486612915,
      minAmountUsd: 10.71,
    });
    assert.equal(noEstimate.calls.length, 1, "no extra quote was made to go looking for the minimum");
    // Named but not figured: still the amount, with no invented number.
    const named = upstream({ "/quote-lite": { status: 400, json: { error: "Amount below minimum", reason: "min_amount" } } });
    const namedRes = await handleQuote(post("/api/xchain/quote", { amount: "0.002", to: "ton.ton" }), { fetch: named.f, env });
    assert.equal(namedRes.status, 422);
    assert.deepEqual(await namedRes.json(), { error: "That amount is too small for this route. Try a larger amount.", reason: "minimum", minAmountSol: null, minAmountUsd: null });
    const noRoute = upstream({ "/quote-lite": { status: 404, json: { error: "No route found", reason: "no_route" } } });
    const noRouteRes = await handleQuote(post("/api/xchain/quote", { amount: "0.003", to: "ton.ton" }), { fetch: noRoute.f, env });
    assert.equal(noRouteRes.status, 422);
    assert.equal((await noRouteRes.json()).reason, "no_route");
  });

  it("quote: a usable quote under the minimum still comes back as a quote carrying it", async () => {
    const { f } = upstream({ "/quote-lite": { json: { ...QUOTE, minMaxInfo: { minimum: 0.17276303486612915, minimumUsd: 10.71 } } } });
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.001", to: "ton.ton" }), { fetch: f, env, now: 1 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.quote.estimatedOut, 52.5);
    assert.equal(body.quote.minAmountSol, 0.17276303486612915);
  });

  it("quote: a call that never lands stays an upstream failure, not a too-small amount", async () => {
    const f = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.001", to: "ton.ton" }), { fetch: f, env });
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: "Quote unavailable. Try again shortly.", reason: null });
  });

  it("quote: rate-limits one IP", async () => {
    const { f } = upstream({ "/quote-lite": { json: QUOTE } });
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await handleQuote(post("/api/xchain/quote", { amount: String(0.1 + i / 1000) }, { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" }), { fetch: f, env, now: 5 })).status;
    }
    assert.equal(last, 429);
  });

  it("swap: creates the order with refund = user's SOL address and logs id/ref/amount/fees without addresses", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const now = Date.UTC(2026, 11, 7);
    const res = await handleSwap(
      post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "KOL_1" }, { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.50, 10.0.0.1" }),
      { fetch: f, env, now },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.swap.id, "SWAP1234");
    assert.equal(body.swap.depositAddress, DEPOSIT);
    assert.equal(body.swap.depositAmount, "0.5");
    assert.equal(body.swap.depositMemo, null);
    assert.equal(body.swap.expiresAt, "2026-12-07T06:00:00.000Z");
    assert.equal(body.ref, "kol_1");
    assert.ok(!JSON.stringify(body).includes("OWNER_TOKEN_1"), "ownerToken never reaches the client");
    const swapCall = calls.find((c) => c.url.endsWith("/swap-lite"))!;
    assert.deepEqual(swapCall.body, { affiliateId: AFF, from: "sol.sol", to: "ton.gram", amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, endUserIp: "203.0.113.50" });
    const rec = (await ledger.get("SWAP1234"))!;
    assert.equal(rec.ref, "kol_1");
    assert.equal(rec.amountSol, 0.5);
    assert.equal(rec.affiliateUsd, 0.13);
    assert.equal(rec.state, "awaiting_deposit");
    assert.equal(rec.createdAt, now);
    assert.equal(rec.ownerToken, "OWNER_TOKEN_1");
    assert.equal(rec.subAffiliateId, null);
    const stored = JSON.stringify(rec);
    for (const addr of [TON, SOL_SELF, DEPOSIT]) assert.ok(!stored.includes(addr), "ledger holds no wallet addresses");
  });

  it("quote: sends a whitelisted TON target and keeps quotes per target apart", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE } });
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "ton.ton" }), { fetch: f, env, now: 1 })).status, 200);
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "ton.usdt" }), { fetch: f, env, now: 1 })).status, 200);
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: f, env, now: 1 })).status, 200);
    assert.equal((await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "ton.ton" }), { fetch: f, env, now: 2 })).status, 200);
    assert.deepEqual(
      calls.map((c) => c.body!.to),
      ["ton.ton", "ton.usdt", "ton.gram"],
      "one upstream call per target; the repeat TON quote came from the cache",
    );
    assert.deepEqual(calls[0]!.body, { affiliateId: AFF, from: "sol.sol", to: "ton.ton", amount: "0.5", minMaxInfo: true });
  });

  it("quote and swap: refuse targets that cannot be a destination, without creating a quote or swap", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    for (const [i, to] of (["tron.usdt", "sol.sol", "ton.notacoin", 7] as unknown[]).entries()) {
      const h = { "sec-fetch-site": "same-origin", "x-forwarded-for": `198.51.100.${i + 1}` };
      const q = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to }, h), { fetch: f, env });
      assert.equal(q.status, 400, String(to));
      assert.equal((await q.json()).reason, "bad_target");
      const s = await handleSwap(post("/api/xchain/swap", { amount: "0.5", to, recipientAddress: TON, refundAddress: SOL_SELF }, h), { fetch: f, env });
      assert.equal(s.status, 400, String(to));
    }
    assert.ok(!calls.some((c) => c.url.endsWith("/quote-lite") || c.url.endsWith("/swap-lite")), "no quote or swap was created");
  });

  it("quote and swap: big coins plus pinned registry coins only — random tokens refuse before any upstream order", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    for (const to of ["eth.pepe", "eth.dai", "base.usdc", "bsc.cap"]) {
      const q = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to }), { fetch: f, env, now: 1 });
      assert.equal(q.status, 400, to);
    }
    const EVM = "0x9858effd232b4033e47d90003d41ec34ecaeda94";
    const s = await handleSwap(post("/api/xchain/swap", { amount: "0.5", to: "eth.dai", recipientAddress: EVM, refundAddress: SOL_SELF }), { fetch: f, env, now: 2 });
    assert.equal(s.status, 400);
    assert.ok(!calls.some((c) => c.url.endsWith("/quote-lite") || c.url.endsWith("/swap-lite")), "no quote or swap was created");
    const ok = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "bsc.bnb" }), { fetch: f, env, now: 3 });
    assert.equal(ok.status, 200, "big native still quotes");
    const okStable = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "eth.usdc" }), { fetch: f, env, now: 4 });
    assert.equal(okStable.status, 200, "pinned Ethereum USDC quotes (Batch 1)");
    const okBsc = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "bsc.usdt" }), { fetch: f, env, now: 5 });
    assert.equal(okBsc.status, 400, "BNB Market 5 SOL-in gated server-side too (BNB swap coming)");
  });

  it("swap: creates a USDT-on-TON order with the same ref, refund and sub-affiliate handling, and logs the target", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", to: "ton.usdt", recipientAddress: TON, refundAddress: SOL_SELF, ref: "gamea" }), { fetch: f, env, now: 3 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.to, "ton.usdt");
    assert.equal(body.ref, "gamea");
    const swapCall = calls.find((c) => c.url.endsWith("/swap-lite"))!;
    assert.equal(swapCall.body!.to, "ton.usdt");
    assert.equal(swapCall.body!.from, "sol.sol");
    assert.equal(swapCall.body!.refundAddress, SOL_SELF);
    for (const c of calls) assert.equal(c.headers["X-Sub-Affiliate-Id"], "SUBTOKEN_A", c.url);
    const rec = (await ledger.get("SWAP1234"))!;
    assert.equal(rec.to, "ton.usdt");
    assert.equal(rec.affiliateUsd, 0.13);
  });

  it("swap: delivers to the user's own address on Ethereum, BNB Chain and Bitcoin; Base refuses pre-order", async () => {
    const EVM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
    const BTC = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
    const cases: Array<[string, string]> = [
      ["eth.eth", EVM],
      ["bsc.bnb", EVM],
      ["btc.btc", BTC],
      ["btc.btc", "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2"],
    ];
    for (const [i, [to, addr]] of cases.entries()) {
      clearXchainCaches();
      const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
      const h = { "sec-fetch-site": "same-origin", "x-forwarded-for": `198.51.100.${40 + i}` };
      const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", to, recipientAddress: addr, refundAddress: SOL_SELF }, h), { fetch: f, env, now: 10 + i });
      assert.equal(res.status, 200, `${to} ${addr}`);
      assert.equal((await res.json()).to, to);
      const swapCall = calls.find((c) => c.url.endsWith("/swap-lite"))!;
      assert.equal(swapCall.body!.to, to);
      assert.equal(swapCall.body!.recipientAddress, addr);
      assert.equal(swapCall.body!.refundAddress, SOL_SELF);
    }
  });

  it("swap: refuses an address from the wrong network or with a bad checksum, before calling upstream", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const bad: Array<[string, string]> = [
      ["eth.eth", TON],
      ["eth.eth", "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu"],
      ["eth.eth", "0x9858EfFD232B4033E47d90003D41EC34EcaEda95"],
      ["eth.eth", "0x9858efFD232B4033E47d90003D41EC34EcaEda94"],
      ["bsc.bnb", "0x0000000000000000000000000000000000000000"],
      ["bsc.bnb", SOL_SELF],
      ["btc.btc", "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"],
      ["btc.btc", "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyv"],
      ["btc.btc", "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"],
      ["btc.btc", "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN3"],
      ["ton.ton", "0x9858EfFD232B4033E47d90003D41EC34EcaEda94"],
    ];
    for (const [i, [to, addr]] of bad.entries()) {
      const h = { "sec-fetch-site": "same-origin", "x-forwarded-for": `198.51.100.${120 + i}` };
      const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", to, recipientAddress: addr, refundAddress: SOL_SELF }, h), { fetch: f, env });
      assert.equal(res.status, 400, `${to} ${addr}`);
      assert.equal((await res.json()).reason, "bad_recipient", `${to} ${addr}`);
    }
    assert.equal(calls.length, 0);
  });

  it("swap: validates TON and refund addresses before calling upstream; ignores a bad ref", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    assert.equal((await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: "EQbad", refundAddress: SOL_SELF }), { fetch: f, env })).status, 400);
    assert.equal((await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: "nope" }), { fetch: f, env })).status, 400);
    assert.equal(calls.length, 0);
    const ok = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "<x>" }), { fetch: f, env, now: 10 });
    assert.equal((await ok.json()).ref, null);
  });

  it("swap: a deposit memo refuses the order server-side; no deposit address is handed out", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: { ...SWAP, depositMemo: "991" } } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: f, env, now: 10 });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.reason, "mismatch_deposit");
    assert.ok(!JSON.stringify(body).includes(DEPOSIT));
    assert.ok(!calls.some((c) => c.url.includes("/status-lite")), "a refused order is not even verified");
  });

  it("swap: refuses below the route minimum from minMaxInfo without creating an order", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: { ...QUOTE, minMaxInfo: { minimum: 0.17, minimumUsd: 10.71 } } }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.1", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: f, env });
    assert.equal(res.status, 422);
    assert.equal((await res.json()).reason, "minimum");
    assert.ok(!calls.some((c) => c.url.endsWith("/swap-lite")));
  });

  it("swap (M8 guard): returns the binding minimum and echoes coin + recipient for the browser's re-check", async () => {
    const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, expectedOut: 52.5 }), { fetch: f, env, now: 10 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.to, "ton.gram");
    assert.equal(body.recipientAddress, TON);
    assert.equal(body.refundAddress, SOL_SELF);
    assert.equal(body.swap.estimatedOut, 52.4);
    assert.equal(body.swap.depositNetwork, "sol");
    assert.ok(Math.abs(body.minReceived - 52.5 * 0.99) < 1e-9);
  });

  it("swap (M8 guard): refuses before creating an order when the server quote is already >1% under the approved one", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, expectedOut: 60 }), { fetch: f, env });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).reason, "quote_moved");
    assert.ok(!calls.some((c) => c.url.endsWith("/swap-lite")), "no order created");
    const bad = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, expectedOut: "abc" }), { fetch: f, env });
    assert.equal(bad.status, 400);
  });

  it("swap (M8 guard): refuses before creating an order when the quote's service fee is over the cap", async () => {
    const pricey = { ...QUOTE, estimatedOutUsd: "38" };
    const { calls, f } = upstream({ "/quote-lite": { json: pricey }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: f, env });
    assert.equal(res.status, 422);
    assert.equal((await res.json()).reason, "fee_too_high");
    assert.ok(!calls.some((c) => c.url.endsWith("/swap-lite")));
  });

  it("swap (M8 guard): refuses (409, not logged) when the created order pays worse, omits estimatedOut, or echoes another recipient", async () => {
    const cases: [Record<string, unknown>, string, number][] = [
      [{ ...SWAP, estimatedOut: "40" }, "worse_rate", 409],
      [{ ...SWAP, estimatedOut: undefined }, "order_refused", 502],
      [{ ...SWAP, recipientAddress: "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j" }, "order_refused", 502],
      [{ ...SWAP, ens: { recipient: { name: "x.eth", address: "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j" } } }, "order_refused", 502],
    ];
    for (const [reply, reason, status] of cases) {
      clearXchainCaches();
      setRateStore(new MemoryRateStore());
      const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: reply } });
      const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, expectedOut: 52.5 }), { fetch: f, env, now: 10 });
      assert.equal(res.status, status, reason);
      const body = await res.json();
      assert.equal(body.reason, reason);
      assert.match(body.error, /Nothing was sent/);
      assert.equal(await ledger.get("SWAP1234"), null, "a refused order is not logged");
    }
  });

  it("swap: passes Instaswap 429s (too_many_open_swaps) through with Retry-After", async () => {
    const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { status: 429, json: { error: "Too many open swaps", reason: "too_many_open_swaps", probation: true }, retryAfter: "60" } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: f, env });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("retry-after"), "60");
    assert.equal((await res.json()).reason, "too_many_open_swaps");
  });

  it("swap (B-M2): one owner-token status proof before hand-out; wrong recipient/route or a down read hands out nothing", async () => {
    const proof = (over: Record<string, unknown> = {}) => ({
      state: "awaiting_deposit", expired: false, depositSeen: false, deposit_address: DEPOSIT, recipient_address: TON,
      expected_output: 52.4, from_token: "SOL", to_token: "GRAM",
      assets: { fromToken: "sol", fromNetwork: "sol", toToken: "gram", toNetwork: "ton" },
      expires_at: SWAP.expiresAt, ...over,
    });
    const good = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } }, { verify: { json: proof() } });
    const ok = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: good.f, env, now: 10 });
    assert.equal(ok.status, 200);
    const proofCalls = good.calls.filter((c) => c.url.includes("/status-lite"));
    assert.equal(proofCalls.length, 1, "exactly one status read");
    assert.equal(proofCalls[0]!.headers["X-Swap-Token"], "OWNER_TOKEN_1");
    const bad: { status?: number; json: unknown }[] = [
      { json: proof({ recipient_address: "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j" }) },
      { json: proof({ assets: { fromToken: "sol", fromNetwork: "sol", toToken: "usdt", toNetwork: "ton" }, to_token: "USDT" }) },
      { json: proof({ deposit_address: SOL_SELF }) },
      { json: proof({ state: "swapping" }) },
      { json: proof({ expected_output: 40 }) },
      { json: {} },
      { status: 500, json: {} },
    ];
    for (const verify of bad) {
      clearXchainCaches();
      setRateStore(new MemoryRateStore());
      ledger = new MemoryLedger();
      setLedger(ledger);
      const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } }, { verify });
      const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: f, env, now: 10 });
      assert.equal(res.status, 502, JSON.stringify(verify.json).slice(0, 80));
      const body = await res.json();
      assert.equal(body.reason, "order_unverified");
      assert.ok(!JSON.stringify(body).includes(DEPOSIT), "no deposit address on an unproven order");
      assert.equal(await ledger.get("SWAP1234"), null);
    }
  });

  it("swap (B-M6/B-M4): ledger failure, missing expectedOut, unpriced fees and no ownerToken all refuse", async () => {
    setLedger({ put: async () => { throw new Error("redis down"); }, get: async () => null, setState: async () => {}, month: async () => [] });
    const down = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: down.f, env, now: 10 });
    assert.equal(res.status, 502);
    assert.ok(!JSON.stringify(await res.json()).includes(DEPOSIT), "an untrackable swap is never handed out");
    setLedger(ledger);
    const noQuote = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    assert.equal((await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, expectedOut: null }), { fetch: noQuote.f, env, now: 10 })).status, 400);
    assert.equal(noQuote.calls.length, 0);
    clearXchainCaches();
    const unpriced = upstream({ "/quote-lite": { json: { estimatedOut: "52.5", etaSeconds: 300 } }, "/swap-lite": { json: SWAP } });
    const fees = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: unpriced.f, env, now: 10 });
    assert.equal(fees.status, 422);
    assert.equal((await fees.json()).reason, "fees_unpriced");
    assert.ok(!unpriced.calls.some((c) => c.url.endsWith("/swap-lite")), "no order created on unpriced fees");
    clearXchainCaches();
    setRateStore(new MemoryRateStore());
    const noToken = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: { ...SWAP, ownerToken: undefined } } });
    const refused = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: noToken.f, env, now: 10 });
    assert.equal(refused.status, 502);
    assert.ok(!JSON.stringify(await refused.json()).includes(DEPOSIT));
  });

  it("sub-affiliates: a mapped ref sends X-Sub-Affiliate-Id on quote, swap and status", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP }, "/status-lite": { json: { state: "swapping" } } });
    await handleQuote(post("/api/xchain/quote", { amount: "0.5", ref: "GameA" }), { fetch: f, env });
    const created = await (await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "gamea" }), { fetch: f, env, now: 10 })).json();
    await handleStatus(get("/api/xchain/status?id=SWAP1234", { "sec-fetch-site": "same-origin", "x-swap-status-token": created.statusToken }), { fetch: f, env });
    assert.equal(calls.length, 4, "swap reused the cached sub-affiliate quote; the extra call is the owner-token proof");
    for (const c of calls) assert.equal(c.headers["X-Sub-Affiliate-Id"], "SUBTOKEN_A", c.url);
    assert.equal((await ledger.get("SWAP1234"))!.subAffiliateId, "SUBTOKEN_A");
  });

  it("shared Instaswap budget: over it, calls are refused locally", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE } });
    const tight = { ...env, INSTASWAP_UPSTREAM_PER_MIN: "2" };
    const codes: number[] = [];
    for (const a of ["0.3", "0.4", "0.6"]) codes.push((await handleQuote(post("/api/xchain/quote", { amount: a }), { fetch: f, env: tight, now: 7 })).status);
    assert.deepEqual(codes, [200, 200, 429]);
    assert.equal(calls.length, 2);
  });

  it("parses the sub-affiliate map from JSON or code=token pairs", () => {
    assert.deepEqual([...parseSubAffiliates('{"GameA":"T1","bad code":"x"}')], [["gamea", "T1"]]);
    assert.deepEqual([...parseSubAffiliates("a1=T1, b2=T2,junk")], [["a1", "T1"], ["b2", "T2"]]);
    assert.equal(parseSubAffiliates(undefined).size, 0);
    assert.equal(parseSubAffiliates("{nope").size, 0);
  });

  it("status: trims the reply and moves the ledger state", async () => {
    const { calls, f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP }, "/status-lite": { json: { state: "completed", depositSeen: true, expected_output: 52.4, actual_output: 52.3, recipient_address: TON } } });
    const created = await (await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "kol" }), { fetch: f, env, now: 10 })).json();
    const res = await handleStatus(get("/api/xchain/status?id=SWAP1234", { "sec-fetch-site": "same-origin", "x-swap-status-token": created.statusToken }), { fetch: f, env, now: 20 });
    assert.equal(res.status, 200);
    const statusCall = calls.find((c) => c.url.includes("/status-lite"))!;
    assert.equal(statusCall.url, "https://walletlessapi.instaswap.com/swap/SWAP1234/status-lite");
    assert.equal(statusCall.headers["X-Swap-Token"], "OWNER_TOKEN_1", "stored ownerToken sent on status reads");
    const body = await res.json();
    assert.equal(body.status.state, "complete");
    assert.equal(body.status.actualOut, 52.3);
    assert.ok(!JSON.stringify(body).includes(TON));
    assert.equal((await ledger.get("SWAP1234"))!.state, "complete");
    assert.equal((await handleStatus(get("/api/xchain/status?id=../../x"), { fetch: f, env })).status, 400);
  });

  it("webhook: verifies the HMAC, updates the log, and 404s without a secret", async () => {
    const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP } });
    await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "kol" }), { fetch: f, env, now: 10 });

    assert.equal((await handleWebhook(hook({ txid: "SWAP1234", state: "complete" }), { env: { INSTASWAP_AFFILIATE_ID: AFF } })).status, 404);
    assert.equal((await handleWebhook(hook({ txid: "SWAP1234", state: "complete" }, "sha256=" + "0".repeat(64)), { env })).status, 401);
    assert.equal((await handleWebhook(hook({ txid: "SWAP1234", state: "complete" }, sign("{}", "other")), { env })).status, 401);
    assert.equal((await handleWebhook(hook({ txid: "SWAP1234", state: "swapping" }), { env, now: 20 })).status, 200);
    assert.equal((await ledger.get("SWAP1234"))!.state, "swapping");
    // Nested payloads and failed+expired are understood too.
    await handleWebhook(hook({ event: "swap.updated", data: { txid: "SWAP1234", status: "failed", expired: true } }), { env, now: 30 });
    const rec = (await ledger.get("SWAP1234"))!;
    assert.equal(rec.state, "expired");
    assert.equal(rec.stateSource, "webhook");
    const ignored = await handleWebhook(hook({ hello: 1 }), { env });
    assert.equal(ignored.status, 200);
  });

  it("webhook signature check accepts sha256=<hex> and bare hex only for the exact body", () => {
    const raw = '{"txid":"A1B2","state":"complete"}';
    const hex = createHmac("sha256", HOOK).update(raw).digest("hex");
    assert.equal(verifyWebhookSignature(raw, `sha256=${hex}`, HOOK), true);
    assert.equal(verifyWebhookSignature(raw, hex, HOOK), true);
    assert.equal(verifyWebhookSignature(raw + " ", `sha256=${hex}`, HOOK), false);
    assert.equal(verifyWebhookSignature(raw, null, HOOK), false);
    assert.equal(verifyWebhookSignature(raw, "sha256=zz", HOOK), false);
  });

  it("admin: 404 when unconfigured, 401 on a wrong token, then 429; per-ref totals with a 50% share", async () => {
    const { f } = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: SWAP }, "/status-lite": { json: { state: "complete" } } });
    const now = Date.UTC(2026, 11, 7);
    const created = await (await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF, ref: "kol" }), { fetch: f, env, now })).json();
    await handleStatus(get("/api/xchain/status?id=SWAP1234", { "sec-fetch-site": "same-origin", "x-swap-status-token": created.statusToken }), { fetch: f, env, now });

    assert.equal((await handleAdmin(get("/api/xchain/admin", { authorization: `Bearer ${ADMIN}` }), { env: { INSTASWAP_AFFILIATE_ID: AFF }, now })).status, 404);
    const wrong = () => handleAdmin(get("/api/xchain/admin", { authorization: "Bearer nope", "x-forwarded-for": "198.51.100.1" }), { env, now });
    for (let i = 0; i < 20; i++) assert.equal((await wrong()).status, 401);
    assert.equal((await wrong()).status, 429);

    const res = await handleAdmin(get("/api/xchain/admin?month=2026-12", { authorization: `Bearer ${ADMIN}` }), { env, now });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.month, "2026-12");
    assert.equal(body.partnerShare, 0.5);
    const kol = body.refs.find((r: { ref: string }) => r.ref === "kol");
    assert.equal(kol.completedSwaps, 1);
    assert.equal(kol.affiliateUsd, 0.13);
    assert.equal(kol.partnerShareUsd, 0.065);
    assert.equal((await handleAdmin(get("/api/xchain/admin?month=2026-13", { authorization: `Bearer ${ADMIN}` }), { env, now })).status, 400);
  });

  it("admin auth needs a long token and an exact match", () => {
    const r = (h: string) => new Request(`${ORIGIN}/api/xchain/admin`, { headers: { authorization: h } });
    assert.equal(adminAuthorized(r(`Bearer ${ADMIN}`), env), true);
    assert.equal(adminAuthorized(r(`Bearer ${ADMIN}x`), env), false);
    assert.equal(adminAuthorized(r(ADMIN), env), false);
    assert.equal(adminAuthorized(r("Bearer short"), { XCHAIN_ADMIN_TOKEN: "short" }), false);
  });

  it("RedisLedger stores JSON records under a per-month index", async () => {
    const kv = new Map<string, unknown>();
    const sets = new Map<string, Set<string>>();
    const fake = {
      set: async (k: string, v: unknown) => (kv.set(k, v), "OK"),
      get: async (k: string) => kv.get(k) ?? null,
      sadd: async (k: string, m: string) => (sets.set(k, (sets.get(k) ?? new Set()).add(m)), 1),
      smembers: async (k: string) => [...(sets.get(k) ?? [])],
      mget: async (...ks: string[]) => ks.map((k) => kv.get(k) ?? null),
      expire: async () => 1,
    };
    const l = new RedisLedger(fake as never);
    const createdAt = Date.UTC(2026, 11, 1);
    await l.put({ id: "R1", ref: "kol", amountSol: 0.2, depositUsd: 10, feeUsd: 0.1, affiliateUsd: 0.05, estimatedOut: 20, createdAt, state: "awaiting_deposit", updatedAt: createdAt });
    await l.setState("R1", "complete", createdAt + 1);
    await l.setState("missing", "complete", createdAt + 1);
    const recs = await l.month("2026-12");
    assert.equal(recs.length, 1);
    assert.equal(recs[0]!.state, "complete");
    assert.deepEqual(await l.month("2026-11"), []);
    assert.equal(kv.has("xchain:swap:missing"), false);
  });
});

describe("/api/xchain quote: busy-route retry", () => {
  const BUSY_JSON = { error: "Route is temporarily busy. Please try again in a few seconds.", reason: "route_busy_upstream" };
  /** quote-lite answers from `seq` in order (the last one repeats); swap-lite from `swapSeq`. */
  function sequenced(seq: { status: number; json: unknown; retryAfter?: string }[], swapSeq: { status: number; json: unknown }[] = [{ status: 200, json: SWAP }]) {
    const calls: string[] = [];
    let qi = 0;
    let si = 0;
    const f = (async (url: string | URL) => {
      const u = String(url);
      calls.push(u);
      const r = u.endsWith("/quote-lite") ? seq[Math.min(qi++, seq.length - 1)]! : u.endsWith("/swap-lite") ? swapSeq[Math.min(si++, swapSeq.length - 1)]! : { status: 404, json: { error: "nope" } };
      const headers: Record<string, string> = { "content-type": "application/json" };
      const ra = (r as { retryAfter?: string }).retryAfter;
      if (ra) headers["retry-after"] = ra;
      return new Response(JSON.stringify(r.json), { status: r.status, headers });
    }) as typeof fetch;
    return { calls, f, quoteCalls: () => calls.filter((c) => c.endsWith("/quote-lite")).length, swapCalls: () => calls.filter((c) => c.endsWith("/swap-lite")).length };
  }
  let waits: number[];
  const sleep = async (ms: number) => {
    waits.push(ms);
  };

  beforeEach(() => {
    setRateStore(new MemoryRateStore());
    setLedger(new MemoryLedger());
    clearXchainCaches();
    waits = [];
  });
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  it("asks again after a busy answer, with 1.5 s then 3 s waits, and returns the quote", async () => {
    const u = sequenced([{ status: 503, json: BUSY_JSON }, { status: 503, json: BUSY_JSON }, { status: 200, json: QUOTE }]);
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: u.f, env, now: 1, sleep });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).quote.estimatedOut, 52.5);
    assert.equal(u.quoteCalls(), 3);
    assert.deepEqual(waits, [1500, 3000]);
  });

  it("treats route_busy_upstream as busy whatever the status (here 400)", async () => {
    const u = sequenced([{ status: 400, json: BUSY_JSON }, { status: 200, json: QUOTE }]);
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: u.f, env, now: 1, sleep });
    assert.equal(res.status, 200);
    assert.equal(u.quoteCalls(), 2);
  });

  it("gives up after two extra tries and passes the busy answer through", async () => {
    const u = sequenced([{ status: 503, json: BUSY_JSON }]);
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: u.f, env, now: 1, sleep });
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), BUSY_JSON);
    assert.equal(u.quoteCalls(), 3);
  });

  it("does not retry real errors (minimum, bad address)", async () => {
    for (const json of [{ error: "Amount below minimum", reason: "min_amount" }, { error: "Invalid recipient address", reason: "bad_address" }]) {
      clearXchainCaches();
      const u = sequenced([{ status: 400, json }]);
      const res = await handleQuote(post("/api/xchain/quote", { amount: "0.001" }), { fetch: u.f, env, now: 1, sleep });
      assert.equal(res.status, 422);
      assert.equal(u.quoteCalls(), 1, json.reason);
    }
    assert.deepEqual(waits, []);
  });

  it("does not retry a 429 that asks for a long wait", async () => {
    const u = sequenced([{ status: 429, json: { error: "Too many requests" }, retryAfter: "60" }]);
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: u.f, env, now: 1, sleep });
    assert.equal(res.status, 429);
    assert.equal(u.quoteCalls(), 1);
  });

  it("each retry is paid from the shared upstream budget; out of budget it stops", async () => {
    const u = sequenced([{ status: 503, json: BUSY_JSON }, { status: 200, json: QUOTE }]);
    const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5" }), { fetch: u.f, env: { ...env, INSTASWAP_UPSTREAM_PER_MIN: "1" }, now: 1, sleep });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).reason, "route_busy_upstream");
    assert.equal(u.quoteCalls(), 1, "no second upstream call without budget");
  });

  it("swap: retries the read-only quote, but never retries swap creation", async () => {
    const u = sequenced([{ status: 503, json: BUSY_JSON }, { status: 200, json: QUOTE }], [{ status: 503, json: BUSY_JSON }]);
    const res = await handleSwap(post("/api/xchain/swap", { amount: "0.5", recipientAddress: TON, refundAddress: SOL_SELF }), { fetch: u.f, env, now: 1, sleep });
    assert.equal(res.status, 503);
    assert.equal(u.quoteCalls(), 2, "quote-lite was asked again");
    assert.equal(u.swapCalls(), 1, "swap-lite is called once only");
  });
});

describe("xchain replay + status cache guard (Medium fixes)", () => {
  beforeEach(() => {
    setRateStore(new MemoryRateStore());
    ledger = new MemoryLedger();
    setLedger(ledger);
    clearXchainCaches();
  });
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  const rec = (state: string) => ({
    id: "SWAP1234", ref: null, amountSol: 0.5, depositUsd: null, feeUsd: null, affiliateUsd: null,
    estimatedOut: 52.5, createdAt: 1, state, updatedAt: 1,
  }) as never;

  it("attack: replayed webhook cannot roll complete back; still 200s for sender retries", async () => {
    await ledger.put(rec("complete"));
    const res = await handleWebhook(hook({ txid: "SWAP1234", state: "awaiting_deposit" }), { env, now: 50 });
    assert.equal(res.status, 200);
    assert.equal((await ledger.get("SWAP1234"))!.state, "complete");
    await handleWebhook(hook({ txid: "SWAP1234", state: "refund" }), { env, now: 60 });
    assert.equal((await ledger.get("SWAP1234"))!.state, "complete");
  });

  it("attack: Redis ledger setState refuses backward moves too", async () => {
    const store = new Map<string, string>();
    const fake = {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string) => { store.set(k, v); return "OK"; },
      sadd: async () => 1,
      smembers: async () => [],
      mget: async () => [],
      expire: async () => 1,
    };
    const redisLedger = new RedisLedger(fake as never);
    await redisLedger.put(rec("swapping"));
    await redisLedger.setState("SWAP1234", "deposit_detected", 50, "webhook");
    assert.equal((await redisLedger.get("SWAP1234"))!.state, "swapping");
    await redisLedger.setState("SWAP1234", "complete", 60, "webhook");
    assert.equal((await redisLedger.get("SWAP1234"))!.state, "complete");
  });

  it("normal: failed -> refund webhook sequence still lands", async () => {
    await ledger.put(rec("failed"));
    await handleWebhook(hook({ txid: "SWAP1234", state: "refund" }), { env, now: 50 });
    assert.equal((await ledger.get("SWAP1234"))!.state, "refund");
  });

  it("attack: cached status needs first-party headers; with them it serves without upstream", async () => {
    await ledger.put(rec("swapping"));
    const { calls, f } = upstream({ "/status-lite": { json: { state: "swapping", expected_output: 52.5 } } });
    const first = await handleStatus(get("/api/xchain/status?id=SWAP1234"), { fetch: f, env, now: 100 });
    assert.equal(first.status, 200);
    const upstreamCalls = calls.length;
    const bare = await handleStatus(get("/api/xchain/status?id=SWAP1234", {}), { fetch: f, env, now: 101 });
    assert.equal(bare.status, 403);
    assert.ok(!(await bare.text()).includes("swapping"));
    const cached = await handleStatus(get("/api/xchain/status?id=SWAP1234"), { fetch: f, env, now: 102 });
    assert.equal(cached.status, 200);
    assert.equal(calls.length, upstreamCalls, "cache hit makes no upstream call");
  });
});
