// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, setLedger } from "./xchain.server.ts";
import { clearXchainCaches, handleQuote, handleSwap } from "./xchain-handlers.server.ts";
import { parseXchainOtherAmount, trimOtherSwap, verifyOtherToSolStatus } from "./xchain.ts";
import { checkOtherToSolOrder } from "./xchain-guard.ts";
import { applyPracticeReverseXchainCredit, simulatedPracticeReverseEstimate } from "./xchain-practice.ts";

const ORIGIN = "https://app.solportalwallet.com";
const env = { INSTASWAP_AFFILIATE_ID: "F0S34SJY", INSTASWAP_UPSTREAM_PER_MIN: "1000" };
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const EXPIRY = new Date(NOW + 60 * 60_000).toISOString();
const SOL = "So11111111111111111111111111111111111111112";
const REFUND = "0x1111111111111111111111111111111111111111";
const DEPOSIT = "0x2222222222222222222222222222222222222222";
const post = (path: string, body: unknown) => new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
function upstream(replies: Record<string, { status?: number; json: unknown }>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url); const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: u, body });
    const key = Object.keys(replies).find((k) => u.includes(k));
    const r = key ? replies[key]! : { status: 404, json: { error: "nope" } };
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, f };
}
const QUOTE = { estimatedOut: 0.5, estimatedOutUsd: 30, depositAmountExact: "0.01", depositAmountUsd: 30.3, etaSeconds: 300, minMaxInfo: { minimum: 0.005, minimumUsd: 15 }, feeBreakdown: [{ type: "network", asset: "ETH", amountUsd: 0.2 }, { type: "instaswap", asset: "ETH", amountUsd: 0.1 }, { type: "affiliate", asset: "ETH", amountUsd: 0.05 }] };
const ORDER = { txid: "OTHERREV1", ownerToken: "OWNER_OTHER", depositAddress: DEPOSIT, depositMemo: null, memo: null, depositTokenSymbol: "ETH", depositNetwork: "eth", depositAmountExact: "0.01", estimatedOut: 0.5, etaSeconds: 300, expiresAt: EXPIRY, refundAddress: REFUND, depositInfo: [{ depositAddress: DEPOSIT, depositNetwork: "eth", depositToken: "ETH", depositMemo: null, memo: null, refundAddress: REFUND, expiresAt: EXPIRY }] };
const STATUS = { state: "awaiting_deposit", expired: false, deposit_address: DEPOSIT, recipient_address: SOL, refund_address: REFUND, expected_output: 0.5, from_token: "ETH", to_token: "SOL", assets: { fromToken: "eth", fromNetwork: "eth", toToken: "sol", toNetwork: "sol" }, expires_at: EXPIRY };
const body = { direction: "other_to_sol", from: "eth.eth", to: "sol.sol", amount: "0.01", recipientAddress: SOL, refundAddress: REFUND, expectedOut: 0.5 };
const happy = () => upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: ORDER }, "status-lite": { json: STATUS } });
let ledger: MemoryLedger;
describe("other_to_sol external-deposit reverse", () => {
  beforeEach(() => { setRateStore(new MemoryRateStore()); ledger = new MemoryLedger(); setLedger(ledger); clearXchainCaches(); });
  afterEach(() => { setRateStore(null); resetRateStoreCache(); setLedger(null); });
  it("amounts: BTC 8dp, ETH 18dp, no float drift", () => {
    assert.equal(parseXchainOtherAmount("0.00000001", "btc.btc"), "0.00000001");
    assert.equal(parseXchainOtherAmount("0.000000001", "btc.btc"), null);
    assert.equal(parseXchainOtherAmount("0.010000000000000000", "eth.eth"), "0.01");
    assert.equal(parseXchainOtherAmount("0", "eth.eth"), null);
  });
  it("quote whitelist + 1 SOL-equivalent cap", async () => {
    const { calls, f } = happy();
    const ok = await handleQuote(post("/api/xchain/quote", body), { fetch: f, env, now: NOW });
    assert.equal(ok.status, 200);
    assert.deepEqual(calls[0]!.body, { affiliateId: "F0S34SJY", from: "eth.eth", to: "sol.sol", amount: "0.01", minMaxInfo: true });
    for (const bad of [{ ...body, from: "eth.usdc" }, { ...body, from: "ton.ton" }, { ...body, to: "sol.usdc" }]) {
      setRateStore(new MemoryRateStore());
      assert.equal((await handleQuote(post("/api/xchain/quote", bad), { fetch: f, env, now: NOW })).status, 400);
    }
    clearXchainCaches(); setRateStore(new MemoryRateStore());
    const over = upstream({ "/quote-lite": { json: { ...QUOTE, estimatedOut: 1.2, estimatedOutUsd: 72, depositAmountUsd: 73 } } });
    const res = await handleQuote(post("/api/xchain/quote", { ...body, amount: "0.02" }), { fetch: over.f, env, now: NOW });
    assert.equal(res.status, 422); assert.equal((await res.json()).reason, "over_cap");
  });
  it("swap happy: status-proved, ledger amountDeposit, owner token hidden", async () => {
    const { calls, f } = happy();
    const res = await handleSwap(post("/api/xchain/swap", body), { fetch: f, env, now: NOW });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.ok(!JSON.stringify(out).includes("OWNER_OTHER"));
    assert.deepEqual(calls.map((c) => c.url.split(".com")[1]), ["/quote-lite", "/swap-lite", "/swap/OTHERREV1/status-lite"]);
    assert.deepEqual([out.swap.depositAddress, out.swap.depositAmount, out.minReceived], [DEPOSIT, "0.01", 0.5 * 0.99]);
    const rec = await ledger.get("OTHERREV1");
    assert.deepEqual([rec?.direction, rec?.from, rec?.amountSol, rec?.amountDeposit], ["other_to_sol", "eth.eth", 0, 0.01]);
  });
  it("swap refuses memo, wrong network, bad refund, unproved status", async () => {
    for (const order of [{ ...ORDER, depositMemo: "123" }, { ...ORDER, depositNetwork: "bsc", depositInfo: [{ ...ORDER.depositInfo[0], depositNetwork: "bsc" }] }]) {
      setRateStore(new MemoryRateStore()); clearXchainCaches();
      const u = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: order }, "status-lite": { json: STATUS } });
      assert.equal((await handleSwap(post("/api/xchain/swap", body), { fetch: u.f, env, now: NOW })).status, 502);
    }
    setRateStore(new MemoryRateStore());
    assert.equal((await handleSwap(post("/api/xchain/swap", { ...body, refundAddress: SOL }), { fetch: happy().f, env, now: NOW })).status, 400);
    setRateStore(new MemoryRateStore()); clearXchainCaches();
    const badStatus = upstream({ "/quote-lite": { json: QUOTE }, "/swap-lite": { json: ORDER }, "status-lite": { json: { ...STATUS, recipient_address: "11111111111111111111111111111111" } } });
    const res = await handleSwap(post("/api/xchain/swap", body), { fetch: badStatus.f, env, now: NOW });
    assert.equal(res.status, 502);
    assert.ok(!JSON.stringify(await res.json()).includes(DEPOSIT));
  });
  it("pure trim/status/guard bind exact amount and route", () => {
    const t = trimOtherSwap({ from: "eth.eth", amount: "0.01", recipientAddress: SOL, refundAddress: REFUND }, ORDER, NOW);
    assert.equal(t.ok, true);
    if (!t.ok) return;
    assert.equal(verifyOtherToSolStatus({ swap: t.swap, recipientAddress: SOL, refundAddress: REFUND, minReceived: 0.495 }, STATUS, NOW).ok, true);
    assert.equal(checkOtherToSolOrder({ from: "eth.eth", amount: "0.01", recipientAddress: SOL, refundAddress: REFUND, estimatedOut: 0.5, quote: { fees: QUOTE.feeBreakdown, depositAmountUsd: 30.3, estimatedOutUsd: 30, estimatedOut: 0.5 } }, { swap: t.swap, direction: "other_to_sol", from: "eth.eth", to: "sol.sol", recipientAddress: SOL, refundAddress: REFUND, quote: { fees: QUOTE.feeBreakdown, depositAmountUsd: 30.3, estimatedOutUsd: 30, estimatedOut: 0.5 } }, NOW).ok, true);
    assert.equal(trimOtherSwap({ from: "eth.eth", amount: "0.02", recipientAddress: SOL, refundAddress: REFUND }, ORDER, NOW).ok, false);
  });
  it("practice reverse debit/credit exactly once", () => {
    const estimate = simulatedPracticeReverseEstimate("0.1", "ETH")!;
    const state = { sol: 10, chainHoldings: { "eth.eth": { targetId: "eth.eth", chain: "eth" as const, symbol: "ETH", name: "Ether", amount: 0.2, usd: 600 } }, appliedIds: [] as string[] };
    const credit = { id: "practice-rev1", amountCoin: "0.1", source: { id: "eth.eth", chain: "eth" as const, symbol: "ETH", name: "Ether" }, estimatedOutSol: estimate.estimatedOut, estimatedOutUsd: estimate.estimatedOutUsd };
    const once = applyPracticeReverseXchainCredit(state, credit);
    assert.equal(once.outcome, "credited");
    assert.equal(once.chainHoldings["eth.eth"]?.amount, 0.1);
    assert.ok((once.sol ?? 0) > 10);
    const replay = applyPracticeReverseXchainCredit({ sol: once.sol, chainHoldings: once.chainHoldings, appliedIds: once.appliedIds }, credit);
    assert.equal(replay.outcome, "duplicate");
    assert.equal(replay.sol, once.sol);
  });
});
import { externalDepositUsable } from "./external-xchain-pay.ts";
describe("other reverse deposit instructions gate", () => {
  it("usable only for exact other_to_sol record before expiry margin", () => {
    const swap = { id: "OTHERREV1", ref: null, amountSol: "0", tonAddress: REFUND, depositAddress: DEPOSIT, depositAmount: "0.01", depositMemo: null, expiresAt: EXPIRY, estimatedOut: 0.5, createdAt: NOW, sig: null, state: "awaiting_deposit" as const, direction: "other_to_sol" as const, from: "eth.eth", to: "sol.sol", amountDeposit: "0.01", recipientAddress: SOL, refundAddress: REFUND, external: true };
    assert.equal(externalDepositUsable(swap, "awaiting_deposit", false, NOW), true);
    assert.equal(externalDepositUsable({ ...swap, depositAmount: "1" }, "awaiting_deposit", false, NOW), false);
    assert.equal(externalDepositUsable(swap, "awaiting_deposit", true, NOW), false);
    assert.equal(externalDepositUsable(swap, "awaiting_deposit", false, NOW + 56 * 60_000), false);
  });
});
