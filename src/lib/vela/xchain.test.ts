// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NO_REF,
  canTransitionState,
  classifyXchainQuoteFailure,
  formatXchainMinimumSol,
  isFinalState,
  monthKey,
  normalizeState,
  parseRefCode,
  parseXchainAmount,
  refFromStartParam,
  summarizeMonth,
  trimQuote,
  trimStatus,
  trimSwap,
  validateTonAddress,
  xchainMinimum,
  type SwapRecord,
} from "./xchain.ts";
import { capturePartnerRef, readPartnerRef, refFromLocation, PARTNER_REF_KEY } from "./partner-ref.ts";

const UQ = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const EQ = "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j";
const TESTNET = "0QAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH_vs";
const MASTERCHAIN = "Uf8AAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH78u";
const DEPOSIT = "So11111111111111111111111111111111111111112";

describe("xchain amounts", () => {
  it("accepts plain decimals up to the 1 SOL send cap", () => {
    assert.equal(parseXchainAmount("0.25"), "0.25");
    assert.equal(parseXchainAmount("0.250"), "0.25");
    assert.equal(parseXchainAmount("1"), "1");
    assert.equal(parseXchainAmount(".5"), "0.5");
    assert.equal(parseXchainAmount("0.000000001"), "0.000000001");
  });
  it("refuses zero, over cap, too many decimals, junk", () => {
    for (const bad of ["0", "1.000000001", "2", "0.0000000001", "-1", "1e-3", "abc", "", " ", null, undefined, {}]) {
      assert.equal(parseXchainAmount(bad as never), null, String(bad));
    }
  });
});

describe("TON address check", () => {
  it("accepts mainnet basechain user-friendly (UQ/EQ, base64url or base64) and raw 0: forms", () => {
    assert.deepEqual(validateTonAddress(UQ), { ok: true, address: UQ, bounceable: false });
    assert.deepEqual(validateTonAddress(EQ), { ok: true, address: EQ, bounceable: true });
    // Well-known real address (TON Foundation).
    assert.equal(validateTonAddress("EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N").ok, true);
    assert.equal(validateTonAddress(`0:${"ab".repeat(32)}`).ok, true);
    assert.equal(validateTonAddress(`  ${UQ}  `).ok, true);
  });
  it("refuses typos, testnet, masterchain, Solana and EVM addresses", () => {
    const flipped = UQ.slice(0, 20) + (UQ[20] === "A" ? "B" : "A") + UQ.slice(21);
    const r = validateTonAddress(flipped);
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /checksum/);
    assert.match((validateTonAddress(TESTNET) as { error: string }).error, /testnet/);
    assert.match((validateTonAddress(MASTERCHAIN) as { error: string }).error, /workchain 0/);
    assert.equal(validateTonAddress(`-1:${"ab".repeat(32)}`).ok, false);
    assert.equal(validateTonAddress(DEPOSIT).ok, false);
    assert.equal(validateTonAddress("0x" + "a".repeat(40)).ok, false);
    assert.equal(validateTonAddress("").ok, false);
  });
});

describe("partner ref codes", () => {
  it("parses and lowercases codes; strips a ref_ prefix from Telegram start params", () => {
    assert.equal(parseRefCode("Alpha_1"), "alpha_1");
    assert.equal(parseRefCode("a"), null);
    assert.equal(parseRefCode("x".repeat(33)), null);
    assert.equal(parseRefCode("bad code"), null);
    assert.equal(parseRefCode("<x>"), null);
    assert.equal(refFromStartParam("ref_Guild"), "guild");
    assert.equal(refFromStartParam("guild"), "guild");
  });

  it("reads ?ref= first, then Telegram's tgWebAppStartParam", () => {
    assert.deepEqual(refFromLocation({ search: "?ref=KOL1", hash: "" }), { code: "kol1", source: "url" });
    assert.deepEqual(refFromLocation({ search: "", hash: "#tgWebAppData=x&tgWebAppStartParam=ref_kol2&tgWebAppPlatform=ios" }), { code: "kol2", source: "telegram" });
    assert.equal(refFromLocation({ search: "?ref=%3Cscript%3E", hash: "" }), null);
  });

  it("first touch wins and persists on the device", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    assert.equal(capturePartnerRef({ search: "", hash: "" }, store, 1), null);
    assert.equal(capturePartnerRef({ search: "?ref=first", hash: "" }, store, 2), "first");
    assert.equal(capturePartnerRef({ search: "?ref=second", hash: "" }, store, 3), "first");
    assert.deepEqual(readPartnerRef(store), { code: "first", at: 2, source: "url" });
    mem.set(PARTNER_REF_KEY, "{not json");
    assert.equal(readPartnerRef(store), null);
  });
});

describe("Instaswap payload trimming", () => {
  const docsQuote = {
    estimatedOut: "17.2094",
    estimatedOutUsd: "31991.24",
    depositAmount: "0.5",
    depositAmountUsd: "32029.00",
    etaSeconds: 412,
    feeBreakdown: [
      { type: "network", asset: "ETH", amountUsd: "4.12" },
      { type: "instaswap", asset: "BTC", amountUsd: "24.02" },
      { type: "affiliate", asset: "BTC", amountUsd: "16.01" },
    ],
  };

  it("keeps the documented quote fields and sums fees", () => {
    const q = trimQuote("0.5", docsQuote)!;
    assert.equal(q.estimatedOut, 17.2094);
    assert.equal(q.etaSeconds, 412);
    assert.equal(q.fees.length, 3);
    assert.ok(Math.abs(q.feeUsd! - 44.15) < 1e-9);
    assert.equal(q.affiliateUsd, 16.01);
    assert.equal(trimQuote("0.5", { estimatedOut: 0 }), null);
    assert.equal(trimQuote("0.5", null), null);
    assert.equal(trimQuote("0.5", { estimatedOut: 5 })!.affiliateUsd, null);
  });

  it("reads the live quote shape with minMaxInfo and depositAmountExact", () => {
    const live = {
      estimatedOut: 37.84577232499979,
      depositAmount: 0.5,
      depositAmountUsd: 30.996214,
      feeBreakdown: [{ type: "affiliate", asset: "usdt", amount: 0, amountUsd: 0, name: "SolPortalWallet" }],
      etaSeconds: 120,
      minMaxInfo: { minimum: 0.17276303486612915, minimumUsd: 10.71, maximum: "unlimited", maximumUsd: "unlimited" },
      depositAmountExact: "0.5",
    };
    const q = trimQuote("0.5", live)!;
    assert.equal(q.minAmountSol, 0.17276303486612915);
    assert.equal(q.minAmountUsd, 10.71);
    assert.equal(q.depositAmountExact, "0.5");
    assert.equal(q.affiliateUsd, 0);
  });

  it("reads the v1.15 swap-lite shape: ownerToken, top-level deposit fields, exact amount, memo, expiry", () => {
    const v115 = { txid: "GNC34EH4", ownerToken: "tok_secret", estimatedOut: 37.8, etaSeconds: 120, depositAddress: DEPOSIT, depositAmountExact: "0.5", depositMemo: null, expiresAt: "2026-12-07T06:00:00Z" };
    const NOW = Date.parse("2026-12-07T05:00:00Z");
    const t = trimSwap("0.5", v115, NOW);
    assert.deepEqual(t, {
      ok: true,
      ownerToken: "tok_secret",
      swap: { id: "GNC34EH4", depositAddress: DEPOSIT, depositAmount: "0.5", depositMemo: null, depositNetwork: "sol", depositToken: "sol", estimatedOut: 37.8, etaSeconds: 120, expiresAt: "2026-12-07T06:00:00.000Z" },
    });
    const memo = trimSwap("0.5", { ...v115, depositMemo: "12345" }, NOW);
    assert.equal(memo.ok && memo.swap.depositMemo, "12345");
    // Small route rounding is fine and the exact figure wins; a different amount is refused.
    const rounded = trimSwap("0.5", { ...v115, depositAmountExact: "0.500001" }, NOW);
    assert.equal(rounded.ok && rounded.swap.depositAmount, "0.500001");
    assert.equal(trimSwap("0.5", { ...v115, depositAmountExact: "0.6" }, NOW).ok, false);
    assert.equal(trimSwap("1", { ...v115, depositAmountExact: "1.005" }, NOW).ok, false, "never over the send cap");
  });

  it("accepts a complete depositInfo[] shape and refuses bad ids, chains, addresses and defaults", () => {
    const NOW = Date.parse("2026-12-07T05:00:00Z");
    const ok = {
      txid: "GNC34EH4", ownerToken: "tok_secret", estimatedOut: "9.1", etaSeconds: 60,
      depositInfo: [{ depositAddress: DEPOSIT, depositNetwork: "sol", depositToken: "SOL", depositAmountExact: "0.5", depositMemo: null, expiresAt: "2026-12-07T06:00:00Z" }],
    };
    const t = trimSwap("0.5", ok, NOW);
    assert.equal(t.ok && t.swap.depositAddress, DEPOSIT);
    assert.equal(t.ok && t.swap.depositAmount, "0.5");
    assert.equal(t.ok && t.ownerToken, "tok_secret");
    assert.equal(trimSwap("0.5", { ...ok, txid: "../x" }, NOW).ok, false);
    assert.equal(trimSwap("0.5", { ...ok, depositInfo: [] }, NOW).ok, false);
    assert.equal(trimSwap("0.5", { ...ok, depositInfo: [ok.depositInfo[0], ok.depositInfo[0]] }, NOW).ok, false);
    assert.equal(trimSwap("0.5", { ...ok, depositInfo: [{ ...ok.depositInfo[0], depositNetwork: "btc" }] }, NOW).ok, false);
    assert.equal(trimSwap("0.5", { ...ok, depositInfo: [{ ...ok.depositInfo[0], depositAddress: "bc1qxyz" }] }, NOW).ok, false);
    // The old sparse shape is no longer defaulted into an order: no exact amount, expiry,
    // memo field or ownerToken means no deposit address.
    assert.equal(trimSwap("0.5", { txid: "GNC34EH4", estimatedOut: "9.1", depositInfo: [{ depositAddress: DEPOSIT, depositNetwork: "sol", depositToken: "sol" }] }, NOW).ok, false);
  });

  it("trims the live status-lite shape and drops addresses", () => {
    const live = {
      state: "failed",
      txid: "GNC34EH4",
      deposit_address: "bc1q…",
      expires_at: "Fri 2026-02-20 5:49 PM EST (UTC-05:00)",
      expired: false,
      depositSeen: true,
      expected_output: 0.03396747,
      actual_output: null,
      depositExplorerUrl: "https://mempool.space/tx/42D1",
      withdrawExplorerUrl: null,
      recipient_address: "0x64F1",
    };
    const s = trimStatus("GNC34EH4", live)!;
    assert.equal(s.state, "failed");
    assert.equal(s.depositSeen, true);
    assert.equal(s.expectedOut, 0.03396747);
    assert.equal(s.depositTxUrl, "https://mempool.space/tx/42D1");
    assert.ok(!JSON.stringify(s).includes("0x64F1"));
    assert.equal(trimStatus("x", { depositExplorerUrl: "javascript:alert(1)" })!.depositTxUrl, null);
  });

  it("normalizes states", () => {
    assert.equal(normalizeState("awaiting_deposit"), "awaiting_deposit");
    assert.equal(normalizeState("Complete"), "complete");
    assert.equal(normalizeState("refunded"), "refund");
    assert.equal(normalizeState("weird", true), "expired");
    assert.equal(normalizeState("completed"), "complete");
    assert.equal(normalizeState("failed", true), "expired");
    assert.equal(normalizeState("failed", false), "failed");
    assert.equal(normalizeState("weird"), "unknown");
    assert.equal(isFinalState("complete"), true);
    assert.equal(isFinalState("swapping"), false);
  });
});

describe("monthly partner totals", () => {
  const base: Omit<SwapRecord, "id" | "ref" | "state" | "affiliateUsd"> = { amountSol: 0.5, depositUsd: 30, feeUsd: 0.3, estimatedOut: 40, createdAt: Date.UTC(2026, 11, 5), updatedAt: 0 };
  it("counts every created swap but pays 50% of the affiliate fee on completed swaps only", () => {
    const recs: SwapRecord[] = [
      { ...base, id: "a", ref: "kol", state: "complete", affiliateUsd: 0.1 },
      { ...base, id: "b", ref: "kol", state: "complete", affiliateUsd: 0.2 },
      { ...base, id: "c", ref: "kol", state: "awaiting_deposit", affiliateUsd: 0.5 },
      { ...base, id: "d", ref: "kol", state: "complete", affiliateUsd: null },
      { ...base, id: "e", ref: null, state: "complete", affiliateUsd: 0.4 },
    ];
    const { refs, totals } = summarizeMonth(recs);
    const kol = refs.find((r) => r.ref === "kol")!;
    assert.equal(kol.swaps, 4);
    assert.equal(kol.completedSwaps, 3);
    assert.equal(kol.completedVolumeSol, 1.5);
    assert.equal(kol.affiliateUsd, 0.3);
    assert.equal(kol.partnerShareUsd, 0.15);
    assert.equal(kol.unpricedCompleted, 1);
    const none = refs.find((r) => r.ref === NO_REF)!;
    assert.equal(none.partnerShareUsd, 0);
    assert.equal(totals.swaps, 5);
    assert.equal(totals.affiliateUsd, 0.7);
    assert.equal(totals.partnerShareUsd, 0.15);
    assert.equal(monthKey(Date.UTC(2026, 11, 31, 23, 59)), "2026-12");
  });
});

describe("quote failures that are about the amount", () => {
  const MIN = { minMaxInfo: { minimum: 0.17276303486612915, minimumUsd: 10.71, maximum: "unlimited" } };

  it("reads only minMaxInfo.minimum as the SOL minimum", () => {
    assert.deepEqual(xchainMinimum(MIN), { minAmountSol: 0.17276303486612915, minAmountUsd: 10.71 });
    assert.equal(xchainMinimum({ minimum: 10.71 }), null, "a bare minimum could be USD or the other coin");
    assert.equal(xchainMinimum({ minMaxInfo: { minimum: 0 } }), null);
    assert.equal(xchainMinimum({ minMaxInfo: { minimum: "unlimited" } }), null);
    assert.equal(formatXchainMinimumSol(0.17276303486612915), "0.1728", "rounded up, never under the real minimum");
    assert.equal(formatXchainMinimumSol(0.17), "0.1700");
  });

  it("calls a too-small amount too small, with the minimum this answer carried", () => {
    // No usable estimate came back, only the route metadata.
    assert.deepEqual(classifyXchainQuoteFailure("0.001", 200, { estimatedOut: 0, ...MIN }), {
      error: "That amount is too small for this route. Minimum for this route is about 0.1728 SOL.",
      reason: "minimum",
      minAmountSol: 0.17276303486612915,
      minAmountUsd: 10.71,
    });
    assert.equal(classifyXchainQuoteFailure("0.001", 400, { error: "Amount below minimum", reason: "min_amount", ...MIN })!.minAmountSol, 0.17276303486612915);
    // A no-route answer for an amount under the supplied minimum is explained by the minimum.
    assert.equal(classifyXchainQuoteFailure("0.001", 404, { error: "No route found", ...MIN })!.reason, "minimum");
  });

  it("invents no figure when Instaswap names the problem but not the minimum", () => {
    for (const raw of [{ error: "Amount below minimum", reason: "min_amount" }, { error: "Amount too small" }, { reason: "amount_too_low" }]) {
      const f = classifyXchainQuoteFailure("0.001", 422, raw)!;
      assert.equal(f.reason, "minimum", JSON.stringify(raw));
      assert.equal(f.error, "That amount is too small for this route. Try a larger amount.");
      assert.equal(f.minAmountSol, null);
    }
    // A supplied minimum at or under the ask contradicts the refusal, so it is not shown.
    assert.equal(classifyXchainQuoteFailure("0.5", 400, { error: "Amount below minimum", ...MIN })!.minAmountSol, null);
    assert.deepEqual(classifyXchainQuoteFailure("0.5", 404, { error: "No route available", reason: "no_route" }), {
      error: "No route for this amount right now. Try a larger amount or another coin.",
      reason: "no_route",
      minAmountSol: null,
      minAmountUsd: null,
    });
  });

  it("says when the route minimum is over the beta limit", () => {
    const f = classifyXchainQuoteFailure("1", 200, { minMaxInfo: { minimum: 2.5 } })!;
    assert.equal(f.error, "That amount is too small for this route. Minimum for this route is about 2.5000 SOL, over SolPortal's 1 SOL beta limit, so this route can't be used right now.");
  });

  it("never relabels a connection, busy, upstream or unrelated refusal", () => {
    assert.equal(classifyXchainQuoteFailure("0.001", 0, null), null, "our call never landed");
    assert.equal(classifyXchainQuoteFailure("0.001", 0, MIN), null);
    assert.equal(classifyXchainQuoteFailure("0.001", 503, { error: "Route is temporarily busy. Please try again in a few seconds.", reason: "route_busy_upstream" }), null);
    assert.equal(classifyXchainQuoteFailure("0.001", 400, { error: "Route is temporarily busy.", reason: "route_busy_upstream", ...MIN }), null);
    assert.equal(classifyXchainQuoteFailure("0.001", 429, { error: "Too many requests" }), null);
    assert.equal(classifyXchainQuoteFailure("0.001", 500, { error: "Amount below minimum", ...MIN }), null, "a 5xx keeps its own error");
    assert.equal(classifyXchainQuoteFailure("0.001", 400, { error: "Pair is disabled", reason: "pair_disabled" }), null);
    assert.equal(classifyXchainQuoteFailure("0.001", 400, { error: "Invalid recipient address", reason: "bad_address" }), null);
    assert.equal(classifyXchainQuoteFailure("0.5", 200, { estimatedOut: 0, ...MIN }), null, "no estimate, but the amount is over the minimum");
    assert.equal(classifyXchainQuoteFailure("0.001", 200, { estimatedOut: 0 }), null, "no evidence it was the amount");
  });
});


describe("canTransitionState forward-only ledger rule", () => {
  it("attack: replayed/stale states never move a swap backward", () => {
    assert.equal(canTransitionState("complete", "awaiting_deposit"), false);
    assert.equal(canTransitionState("swapping", "deposit_detected"), false);
    assert.equal(canTransitionState("refund", "complete"), false);
    assert.equal(canTransitionState("expired", "swapping"), false);
    assert.equal(canTransitionState("complete", "refund"), false);
    assert.equal(canTransitionState("swapping", "unknown"), false);
  });
  it("normal: forward path, same-state and failed->refund/expired still work", () => {
    assert.equal(canTransitionState("awaiting_deposit", "deposit_detected"), true);
    assert.equal(canTransitionState("deposit_detected", "swapping"), true);
    assert.equal(canTransitionState("swapping", "complete"), true);
    assert.equal(canTransitionState("awaiting_deposit", "expired"), true);
    assert.equal(canTransitionState("failed", "refund"), true);
    assert.equal(canTransitionState("failed", "expired"), true);
    assert.equal(canTransitionState("complete", "complete"), true);
    assert.equal(canTransitionState("failed", "complete"), false);
  });
});
