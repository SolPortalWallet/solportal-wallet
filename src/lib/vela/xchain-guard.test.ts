// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { XCHAIN_MAX_SERVICE_FEE, XCHAIN_OUT_TOLERANCE, checkXchainOrder, minReceivedFor, serviceFeeFraction, type XchainApproved, type XchainCreated } from "./xchain-guard.ts";

const TON = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const OTHER_TON = "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j";
const DEPOSIT = "So11111111111111111111111111111111111111112";
const QUOTE = {
  depositAmountUsd: 42.4,
  estimatedOutUsd: 42.1,
  fees: [
    { type: "network", asset: "TON", amountUsd: 0.05 },
    { type: "instaswap", asset: "SOL", amountUsd: 0.13 },
    { type: "affiliate", asset: "SOL", amountUsd: 0.13 },
  ],
};

const approved = (over: Partial<XchainApproved> = {}): XchainApproved => ({ amountSol: "0.5", to: "ton.gram", recipientAddress: TON, estimatedOut: 52.5, quote: QUOTE, ...over });
const swap = (over: Record<string, unknown> = {}) => ({
  id: "SWAP1234",
  depositAddress: DEPOSIT,
  depositAmount: "0.5",
  depositMemo: null,
  depositNetwork: "sol",
  depositToken: "sol",
  estimatedOut: 52.4,
  etaSeconds: 300,
  expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  ...over,
});
const created = (over: Partial<XchainCreated> = {}, swapOver: Record<string, unknown> = {}): XchainCreated => ({ swap: swap(swapOver), to: "ton.gram", recipientAddress: TON, quote: QUOTE, ...over });

describe("xchain min-received guard (audit M8)", () => {
  it("OK case: returns the binding minimum and the order's own estimate", () => {
    const r = checkXchainOrder(approved(), created());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.expectedOut, 52.4);
    assert.ok(Math.abs(r.minReceived - 52.5 * (1 - XCHAIN_OUT_TOLERANCE)) < 1e-9);
    assert.ok(r.serviceFee !== null && r.serviceFee < 0.01);
  });

  it("tolerance is 1% and the boundary itself passes", () => {
    assert.equal(XCHAIN_OUT_TOLERANCE, 0.01);
    assert.equal(checkXchainOrder(approved({ estimatedOut: 100 }), created({}, { estimatedOut: 99 })).ok, true);
    const r = checkXchainOrder(approved({ estimatedOut: 100 }), created({}, { estimatedOut: 98.99 }));
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "worse_rate");
  });

  it("refuses a worse rate", () => {
    const r = checkXchainOrder(approved(), created({}, { estimatedOut: 40 }));
    assert.deepEqual(r.ok ? null : r.reason, "worse_rate");
    if (!r.ok) assert.match(r.error, /Nothing was sent/);
  });

  it("scales the minimum to the exact deposit (rounding within the drift is fine, but the rate still has to hold)", () => {
    assert.ok(Math.abs(minReceivedFor(100, 0.5, 0.496) - 100 * (0.496 / 0.5) * 0.99) < 1e-9);
    assert.equal(checkXchainOrder(approved({ estimatedOut: 100 }), created({}, { depositAmount: "0.496", estimatedOut: 98.3 })).ok, true);
    assert.equal(checkXchainOrder(approved({ estimatedOut: 100 }), created({}, { depositAmount: "0.504", estimatedOut: 99.5 })).ok, false, "paying 0.8% more for less per SOL is worse");
  });

  it("refuses missing fields (fail-closed)", () => {
    for (const k of ["id", "depositAddress", "depositAmount", "estimatedOut"]) {
      const r = checkXchainOrder(approved(), created({}, { [k]: undefined }));
      assert.equal(r.ok ? null : r.reason, "missing_fields", k);
    }
    for (const k of ["depositNetwork", "depositToken"]) {
      const r = checkXchainOrder(approved(), created({}, { [k]: undefined }));
      assert.equal(r.ok ? null : r.reason, "mismatch_deposit", k);
    }
    assert.equal(checkXchainOrder(approved(), { swap: null, to: "ton.gram", recipientAddress: TON }).ok, false);
    assert.equal(checkXchainOrder(approved(), created({ to: undefined })).ok, false, "no echoed target");
    assert.equal(checkXchainOrder(approved(), created({ recipientAddress: undefined })).ok, false, "no echoed recipient");
    assert.equal(checkXchainOrder(approved({ estimatedOut: 0 }), created()).ok, false, "approved quote without an estimate");
    assert.equal(checkXchainOrder(approved({ estimatedOut: Number.NaN }), created()).ok, false);
    assert.equal(checkXchainOrder(approved(), created({}, { estimatedOut: "abc" })).ok, false);
    assert.equal(checkXchainOrder(approved(), created({}, { estimatedOut: 0 })).ok, false);
  });

  it("refuses a mismatched recipient address", () => {
    const r = checkXchainOrder(approved(), created({ recipientAddress: OTHER_TON }));
    assert.equal(r.ok ? null : r.reason, "mismatch_recipient");
    const evm = "0x52908400098527886E0F7030069857D2E4169EE7";
    assert.equal(checkXchainOrder(approved({ to: "eth.eth", recipientAddress: evm }), created({ to: "eth.eth", recipientAddress: evm.toLowerCase() })).ok, true, "EVM case differences are the same address");
  });

  it("refuses a different coin, deposit network/token, deposit address or deposit amount", () => {
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({ to: "ton.ton" }))), "mismatch_target");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({}, { depositNetwork: "eth" }))), "mismatch_deposit");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({}, { depositToken: "usdc" }))), "mismatch_deposit");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({}, { depositAddress: "0xabc" }))), "mismatch_deposit");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({}, { depositAmount: "0.6" }))), "mismatch_amount");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved({ amountSol: "1" }), created({}, { depositAmount: "1.005", estimatedOut: 200 }))), "mismatch_amount", "never over the 1 SOL cap");
  });

  it("caps the service fee, and refuses a quote that doesn't price it", () => {
    assert.equal(XCHAIN_MAX_SERVICE_FEE, 0.05);
    const pricey = { depositAmountUsd: 100, estimatedOutUsd: 90, fees: [{ type: "network", asset: "ETH", amountUsd: 2 }, { type: "affiliate", asset: "SOL", amountUsd: 1 }] };
    // fee lines say 1%, but the implied spread is (100 - 90 - 2) / 100 = 8%.
    assert.ok(Math.abs(serviceFeeFraction(pricey)! - 0.08) < 1e-9);
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved({ quote: pricey }), created())), "fee_too_high");
    assert.equal(((r) => (r.ok ? null : r.reason))(checkXchainOrder(approved(), created({ quote: pricey }))), "fee_too_high", "server's quote checked too");
    const lines = { depositAmountUsd: 100, estimatedOutUsd: null, fees: [{ type: "instaswap", asset: "SOL", amountUsd: 4 }, { type: "sub_affiliate", asset: "SOL", amountUsd: 2 }] };
    assert.ok(Math.abs(serviceFeeFraction(lines)! - 0.06) < 1e-9);
    // Network gas alone never trips the cap (small ETH swaps).
    assert.ok(Math.abs(serviceFeeFraction({ depositAmountUsd: 10, estimatedOutUsd: 6, fees: [{ type: "network", asset: "ETH", amountUsd: 4 }] })!) < 1e-9);
    const unpriced = { depositAmountUsd: null, estimatedOutUsd: null, fees: [] };
    assert.equal(serviceFeeFraction(unpriced), null);
    const r = checkXchainOrder(approved({ quote: unpriced }), created({ quote: unpriced }));
    assert.equal(r.ok ? null : r.reason, "missing_fields", "unpriced fees are refused, not skipped");
  });

  it("fails closed on a memo, a missing/near expiry, and a base58 lookalike that isn't 32 bytes", () => {
    const now = Date.now();
    const at = (over: Record<string, unknown>) => checkXchainOrder(approved(), created({}, over), now);
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ depositMemo: "991" })), "mismatch_deposit");
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ depositMemo: undefined })), "mismatch_deposit");
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ expiresAt: null })), "expiry_too_soon");
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ expiresAt: "soon" })), "expiry_too_soon");
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ expiresAt: new Date(now + 4 * 60_000).toISOString() })), "expiry_too_soon");
    assert.equal(at({ expiresAt: new Date(now + 6 * 60_000).toISOString() }).ok, true);
    // 44 base58 chars, but decodes past 32 bytes: the old regex accepted this.
    assert.equal(((r) => (r.ok ? null : r.reason))(at({ depositAddress: "z".repeat(44) })), "mismatch_deposit");
  });

  it("the floor comes from the higher of the approved and the server's fresh quote (stale-low quote)", () => {
    // Approved 52.5 while the market rose: the fresh re-quote says 60, so an order at 52.4 —
    // fine against the stale quote alone — is more than 1% under the honest baseline.
    const fresh = { ...QUOTE, estimatedOut: 60 };
    const r = checkXchainOrder(approved(), created({ quote: fresh }));
    assert.equal(r.ok ? null : r.reason, "worse_rate");
    const ok = checkXchainOrder(approved(), created({ quote: fresh }, { estimatedOut: 59.5 }));
    assert.equal(ok.ok, true);
    if (ok.ok) assert.ok(Math.abs(ok.minReceived - 60 * 0.99) < 1e-9);
  });
});
