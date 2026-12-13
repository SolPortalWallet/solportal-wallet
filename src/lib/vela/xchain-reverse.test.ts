// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The one reverse route, ton.ton -> sol.sol: pure rules, Telegram allowed set, ledger coin
 * separation and the browser API. Order/status fixtures mirror the real unfunded 50 GRAM order
 * verified before this was built (fresh UQ deposit, every memo null, no recipient or route
 * echo in swap-lite, recipient and assets only in the owner-token status read).
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  XCHAIN_MAX_TON, classifyTonQuoteFailure, decimalToNano, isTelegramXchainForwardId,
  parseXchainDirection, parseXchainTonAmount, summarizeMonth, telegramXchainForwardDestination,
  telegramXchainIdAllowed, trimTonQuote, trimTonSwap, verifyTonToSolStatus,
  type SwapRecord, type XchainTonSwap,
} from "./xchain.ts";
import { destinationForTarget } from "./xchain-targets.ts";
import { checkTonToSolOrder } from "./xchain-guard.ts";
import { TON_SEND_CAP_TON } from "./mainnet-core.ts";
import { XchainError, createTonToSolSwap, fetchTonToSolQuote, isTonToSolLocalSwap, localTonToSolSwap } from "./xchain-client.ts";

export const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
export const EXPIRY = new Date(NOW + 60 * 60_000).toISOString();
export const REFUND = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
export const DEPOSIT = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
export const SOL = "11111111111111111111111111111111";

export const tonOrder = () => ({
  txid: "REVERSE1",
  ownerToken: "OWNER_TOKEN_R",
  depositAddress: DEPOSIT,
  depositMemo: null,
  memo: null,
  depositTokenSymbol: "TON",
  depositNetwork: "ton",
  depositAmountExact: "50",
  estimatedOut: 0.65,
  etaSeconds: 300,
  expiresAt: EXPIRY,
  refundAddress: REFUND,
  feeBreakdown: [{ type: "instaswap", asset: "TON", amountUsd: 0.1 }],
  depositInfo: [{
    depositAddress: DEPOSIT, depositNetwork: "ton", depositToken: "TON",
    depositMemo: null, memo: null, refundAddress: REFUND, expiresAt: EXPIRY,
  }],
});

export const tonStatus = () => ({
  state: "awaiting_deposit",
  expired: false,
  deposit_address: DEPOSIT,
  recipient_address: SOL,
  expected_output: 0.65,
  from_token: "TON",
  to_token: "SOL",
  assets: { fromToken: "ton", fromNetwork: "ton", toToken: "sol", toNetwork: "sol" },
  expires_at: new Date(NOW + 60 * 60_000 + 4_000).toISOString(),
});

const approved = { amountTon: "50", recipientAddress: SOL, refundAddress: REFUND };
const trimmed = (): XchainTonSwap => {
  const t = trimTonSwap(approved, tonOrder(), NOW);
  assert.ok(t.ok);
  return t.swap;
};

describe("reverse amounts, direction and Telegram allowed set", () => {
  it("caps TON at the signer cap, in nanotons, 9 decimals", () => {
    assert.equal(XCHAIN_MAX_TON, TON_SEND_CAP_TON);
    assert.equal(parseXchainTonAmount("75"), "75");
    assert.equal(parseXchainTonAmount("50.0"), "50");
    assert.equal(parseXchainTonAmount("0.000000001"), "0.000000001");
    assert.equal(decimalToNano("50.000000001"), 50_000_000_001n);
    for (const bad of ["75.000000001", "76", "0", "-1", "1.0000000001", "1e2", "", "abc", null, {}])
      assert.equal(parseXchainTonAmount(bad), null, String(bad));
  });

  it("direction: missing is legacy forward, unknown is refused", () => {
    assert.equal(parseXchainDirection(undefined), "sol_to_other");
    assert.equal(parseXchainDirection("ton_to_sol"), "ton_to_sol");
    for (const bad of ["reverse", "TON_TO_SOL", "sol_to_ton", 5]) assert.equal(parseXchainDirection(bad), null);
  });

  it("Telegram: forward native + USDT, reverse native only, GRAM is not a second coin", () => {
    assert.equal(telegramXchainIdAllowed("ton.ton", "sol_to_other"), true);
    assert.equal(telegramXchainIdAllowed("ton.usdt", "sol_to_other"), true);
    assert.equal(telegramXchainIdAllowed("ton.gram", "sol_to_other"), false);
    assert.equal(telegramXchainIdAllowed("eth.eth", "sol_to_other"), false);
    assert.equal(telegramXchainIdAllowed("ton.ton", "ton_to_sol"), true);
    assert.equal(telegramXchainIdAllowed("ton.usdt", "ton_to_sol"), false);
    assert.equal(isTelegramXchainForwardId("ton.usdt"), true);
    assert.equal(telegramXchainForwardDestination(destinationForTarget("ton.usdt")).id, "ton.usdt");
    assert.equal(telegramXchainForwardDestination(destinationForTarget("ton.gram")).id, "ton.ton");
    assert.equal(telegramXchainForwardDestination({ id: "ton.usdt", chain: "ton", symbol: "FAKE", name: "Fake", native: true }).symbol, "USDT", "a handed-over label cannot relabel the coin");
  });
});

describe("reverse quote", () => {
  it("names TON figures as TON and keeps the minimum", () => {
    const q = trimTonQuote("50", {
      estimatedOut: 0.65, estimatedOutUsd: 37.5, depositAmountExact: "50", depositAmountUsd: 38,
      etaSeconds: 300, minMaxInfo: { minimum: 13.5, minimumUsd: 10.2 },
      feeBreakdown: [{ type: "affiliate", asset: "TON", amountUsd: 0.1 }],
    })!;
    assert.deepEqual([q.direction, q.from, q.to, q.amountTon, q.minAmountTon, q.depositAmountExact], ["ton_to_sol", "ton.ton", "sol.sol", "50", 13.5, "50"]);
    assert.ok(!("amountSol" in q) && !("minAmountSol" in q));
  });

  it("minimum / no-route failures carry TON copy and fields; busy is never relabelled", () => {
    assert.deepEqual(classifyTonQuoteFailure("1", 200, { estimatedOut: 0, minMaxInfo: { minimum: 13.50001, minimumUsd: 10.2 } }), {
      error: "That amount is too small for this route. Minimum for this route is about 13.5001 GRAM.",
      reason: "minimum", minAmountTon: 13.50001, minAmountUsd: 10.2,
    });
    assert.match(classifyTonQuoteFailure("1", 200, { minMaxInfo: { minimum: 90 } })!.error, /over SolPortal's 75 GRAM beta limit/);
    assert.equal(classifyTonQuoteFailure("1", 404, { error: "No route found", reason: "no_route" })!.reason, "no_route");
    assert.equal(classifyTonQuoteFailure("1", 503, { reason: "route_busy_upstream" }), null);
    assert.equal(classifyTonQuoteFailure("1", 0, null), null);
  });
});

describe("reverse order trim, fail-closed", () => {
  it("accepts the verified shape and keeps the owner token out of the swap", () => {
    const t = trimTonSwap(approved, tonOrder(), NOW);
    assert.ok(t.ok);
    assert.equal(t.ownerToken, "OWNER_TOKEN_R");
    assert.deepEqual(t.swap, {
      id: "REVERSE1", direction: "ton_to_sol", from: "ton.ton", to: "sol.sol",
      depositAddress: DEPOSIT, depositAmount: "50", depositMemo: null,
      depositNetwork: "ton", depositToken: "TON", estimatedOut: 0.65, etaSeconds: 300, expiresAt: EXPIRY,
    });
    assert.ok(!JSON.stringify(t.swap).includes("OWNER_TOKEN_R"));
  });

  it("refuses every deviation from it", () => {
    const mutations: [string, (o: ReturnType<typeof tonOrder>) => void][] = [
      ["no depositInfo", (o) => { o.depositInfo = []; }],
      ["two depositInfo", (o) => { o.depositInfo = [o.depositInfo[0]!, o.depositInfo[0]!]; }],
      ["address mismatch", (o) => { o.depositInfo[0]!.depositAddress = REFUND; }],
      ["network mismatch", (o) => { o.depositInfo[0]!.depositNetwork = "sol"; }],
      ["not TON network", (o) => { o.depositNetwork = "sol"; o.depositInfo[0]!.depositNetwork = "sol"; }],
      ["expiry mismatch", (o) => { o.depositInfo[0]!.expiresAt = new Date(NOW + 3_700_000).toISOString(); }],
      ["jetton token", (o) => { o.depositInfo[0]!.depositToken = "USDT"; }],
      ["jetton symbol", (o) => { o.depositTokenSymbol = "USDT"; }],
      ["top memo", (o) => { (o as Record<string, unknown>).depositMemo = "991"; }],
      ["top bare memo", (o) => { (o as Record<string, unknown>).memo = "991"; }],
      ["info memo", (o) => { (o.depositInfo[0] as Record<string, unknown>).depositMemo = "991"; }],
      ["info bare memo", (o) => { (o.depositInfo[0] as Record<string, unknown>).memo = "991"; }],
      ["memo field absent", (o) => { delete (o as Record<string, unknown>).memo; }],
      ["raw deposit address", (o) => { o.depositAddress = `0:${"a".repeat(64)}`; o.depositInfo[0]!.depositAddress = o.depositAddress; }],
      ["own address as deposit", (o) => { o.depositAddress = REFUND; o.depositInfo[0]!.depositAddress = REFUND; }],
      ["amount drift", (o) => { o.depositAmountExact = "50.000000001"; }],
      ["amount absent", (o) => { delete (o as Record<string, unknown>).depositAmountExact; }],
      ["refund mismatch", (o) => { o.refundAddress = DEPOSIT; }],
      ["info refund mismatch", (o) => { o.depositInfo[0]!.refundAddress = DEPOSIT; }],
      ["expiry inside the margin", (o) => { o.expiresAt = new Date(NOW + 4 * 60_000).toISOString(); o.depositInfo[0]!.expiresAt = o.expiresAt; }],
      ["no estimate", (o) => { o.estimatedOut = 0; }],
      ["no owner token", (o) => { o.ownerToken = ""; }],
      ["recipient echo differs", (o) => { (o as Record<string, unknown>).recipientAddress = "So11111111111111111111111111111111111111112"; }],
      ["route echo differs", (o) => { (o as Record<string, unknown>).from = "ton.usdt"; }],
    ];
    for (const [name, mutate] of mutations) {
      const o = tonOrder();
      mutate(o);
      assert.equal(trimTonSwap(approved, o, NOW).ok, false, name);
    }
    // Over-cap can never pass even when the approved figure itself is over the cap.
    const o = tonOrder();
    o.depositAmountExact = "76";
    assert.equal(trimTonSwap({ ...approved, amountTon: "76" }, o, NOW).ok, false);
  });
});

describe("reverse status verification", () => {
  const args = () => ({ swap: trimmed(), recipientAddress: SOL, minReceived: 0.65 * 0.99 });

  it("proves recipient and route, keeping the earlier expiry", () => {
    const later = verifyTonToSolStatus(args(), tonStatus(), NOW);
    assert.ok(later.ok);
    assert.equal(later.expiresAt, EXPIRY, "status ran seconds later: the order's expiry stands");
    const early = { ...tonStatus(), expires_at: new Date(NOW + 30 * 60_000).toISOString() };
    const r = verifyTonToSolStatus(args(), early, NOW);
    assert.ok(r.ok);
    assert.equal(r.expiresAt, early.expires_at);
  });

  it("refuses anything unproven", () => {
    const mutations: [string, (s: ReturnType<typeof tonStatus>) => void][] = [
      ["other recipient", (s) => { s.recipient_address = "So11111111111111111111111111111111111111112"; }],
      ["other deposit", (s) => { s.deposit_address = REFUND; }],
      ["swapping already", (s) => { s.state = "swapping"; }],
      ["expired", (s) => { s.expired = true; }],
      ["deposit seen", (s) => { (s as Record<string, unknown>).depositSeen = true; }],
      ["jetton source", (s) => { s.assets.fromToken = "usdt"; }],
      ["wrong network", (s) => { s.assets.toNetwork = "ton"; }],
      ["token echo differs", (s) => { s.from_token = "USDT"; }],
      ["below the floor", (s) => { s.expected_output = 0.6; }],
      ["figures disagree", (s) => { s.expected_output = 0.7; }],
      ["no expiry", (s) => { s.expires_at = ""; }],
      ["expiry inside the margin", (s) => { s.expires_at = new Date(NOW + 60_000).toISOString(); }],
    ];
    for (const [name, mutate] of mutations) {
      const s = tonStatus();
      mutate(s);
      assert.equal(verifyTonToSolStatus(args(), s, NOW).ok, false, name);
    }
  });
});

describe("reverse order guard (browser re-check)", () => {
  const quote = { fees: [{ type: "instaswap", asset: "TON", amountUsd: 0.1 }], depositAmountUsd: 38, estimatedOutUsd: 37.5 };
  const ok = () => checkTonToSolOrder(
    { amountTon: "50", recipientAddress: SOL, estimatedOut: 0.65, quote },
    { swap: trimmed(), direction: "ton_to_sol", from: "ton.ton", to: "sol.sol", recipientAddress: SOL, quote },
    NOW,
  );

  it("passes the verified order with a 1% floor", () => {
    const r = ok();
    assert.ok(r.ok);
    assert.equal(r.minReceived, 0.65 * 0.99);
  });

  it("refuses a moved rate, over-cap fees, a memo, drift and a dying expiry", () => {
    const base = { amountTon: "50", recipientAddress: SOL, estimatedOut: 0.65, quote };
    const created = (swap: Partial<XchainTonSwap>, extra = {}) => ({ swap: { ...trimmed(), ...swap }, direction: "ton_to_sol", from: "ton.ton", to: "sol.sol", recipientAddress: SOL, quote, ...extra });
    assert.equal(checkTonToSolOrder(base, created({ estimatedOut: 0.64 }), NOW).ok, false);
    assert.equal(checkTonToSolOrder(base, created({ depositAmount: "50.000000001" }), NOW).ok, false);
    assert.equal(checkTonToSolOrder(base, created({ depositMemo: "991" as unknown as null }), NOW).ok, false);
    assert.equal(checkTonToSolOrder(base, created({}, { from: "ton.usdt" }), NOW).ok, false);
    assert.equal(checkTonToSolOrder(base, created({}, { recipientAddress: REFUND }), NOW).ok, false);
    const pricey = { fees: [{ type: "instaswap", asset: "TON", amountUsd: 3 }], depositAmountUsd: 38, estimatedOutUsd: 37.5 };
    assert.equal(checkTonToSolOrder({ ...base, quote: pricey }, { ...created({}), quote: pricey }, NOW).ok, false);
    const dying = checkTonToSolOrder(base, created({}), NOW + 56 * 60_000);
    assert.ok(!dying.ok && dying.reason === "expiry_too_soon", "a review screen left open cannot sign");
  });
});

describe("ledger coin separation", () => {
  it("reverse TON is never SOL volume, and old records still count as before", () => {
    const base = { ref: null, depositUsd: 38, feeUsd: 0.2, affiliateUsd: 0.1, estimatedOut: 0.65, createdAt: NOW, updatedAt: NOW };
    const recs: SwapRecord[] = [
      { ...base, id: "old", amountSol: 0.5, state: "complete" },
      { ...base, id: "rev", amountSol: 0, amountTon: 50, direction: "ton_to_sol", from: "ton.ton", to: "sol.sol", state: "complete" },
      { ...base, id: "rev2", amountSol: 50, amountTon: 10, direction: "ton_to_sol", from: "ton.ton", to: "sol.sol", state: "awaiting_deposit" },
    ];
    const { totals } = summarizeMonth(recs);
    assert.equal(totals.volumeSol, 0.5);
    assert.equal(totals.completedVolumeSol, 0.5);
    assert.equal(totals.volumeTon, 60);
    assert.equal(totals.completedVolumeTon, 50);
    assert.equal(totals.completedVolumeUsd, 76, "USD still counts both directions");
  });
});

describe("reverse browser API", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("spells the fixed route out and surfaces a TON minimum", async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ error: "too small", reason: "minimum", minAmountTon: 13.5, minAmountUsd: 10.2 }), { status: 422 });
    }) as typeof fetch;
    const e = await fetchTonToSolQuote("1", null).catch((x: unknown) => x);
    assert.ok(e instanceof XchainError);
    assert.equal(e.minAmountTon, 13.5);
    assert.equal(e.minAmountSol, null);
    assert.deepEqual(bodies[0], { direction: "ton_to_sol", from: "ton.ton", to: "sol.sol", amount: "1", ref: null });
  });

  it("creates and records a reverse swap with direction fields", async () => {
    const reply = {
      swap: trimmed(), quote: trimTonQuote("50", { estimatedOut: 0.65 }), ref: null,
      direction: "ton_to_sol", from: "ton.ton", to: "sol.sol",
      recipientAddress: SOL, refundAddress: REFUND, minReceived: 0.65 * 0.99,
    };
    let body: Record<string, unknown> = {};
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify(reply), { status: 200 });
    }) as typeof fetch;
    const r = await createTonToSolSwap({ amount: "50", recipientAddress: SOL, refundAddress: REFUND, ref: null, expectedOut: 0.65 });
    assert.deepEqual([body.direction, body.from, body.to, body.expectedOut], ["ton_to_sol", "ton.ton", "sol.sol", 0.65]);
    const local = localTonToSolSwap(r, NOW);
    assert.ok(isTonToSolLocalSwap(local));
    assert.deepEqual([local.amountTon, local.amountSol, local.recipientAddress, local.refundAddress, local.sig], ["50", "0", SOL, REFUND, null]);
    assert.equal(isTonToSolLocalSwap({ ...local, direction: undefined }), false, "an old record is never read as reverse");
  });
});
