// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { LocalSwap } from "./xchain-client.ts";
import { checkExternalSender, checkExternalXchainOrder, externalDepositUsable, localSwapNeedsTracking, singleFlight, solanaPayDepositUrl } from "./external-xchain-pay.ts";
import { localSwapVisible } from "@/components/vela/telegram-xchain-ui";

const TON = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const OWN = "11111111111111111111111111111111";
const SENDER = "So11111111111111111111111111111111111111112";
const DEPOSIT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = Date.parse("2026-12-11T13:00:00Z");
const QUOTE = { depositAmountUsd: 28, estimatedOutUsd: 27.8, fees: [{ type: "instaswap", asset: "SOL", amountUsd: 0.1 }] };
const approved = (over = {}) => ({ amountSol: "0.5", to: "ton.ton", recipientAddress: TON, senderAddress: SENDER, estimatedOut: 36, quote: QUOTE, ...over });
const created = (over = {}, swapOver = {}) => ({
  swap: { id: "SWAP1234", depositAddress: DEPOSIT, depositAmount: "0.5", depositMemo: null, depositNetwork: "sol", depositToken: "sol", estimatedOut: 35.9, etaSeconds: 300, expiresAt: new Date(NOW + 60 * 60_000).toISOString(), ...swapOver },
  to: "ton.ton", recipientAddress: TON, refundAddress: SENDER, quote: QUOTE, ...over,
});
const local: LocalSwap = {
  id: "SWAP1234", ref: null, amountSol: "0.5", tonAddress: TON, depositAddress: DEPOSIT, depositAmount: "0.5",
  depositMemo: null, expiresAt: new Date(NOW + 60 * 60_000).toISOString(), estimatedOut: 35.9, createdAt: NOW,
  sig: null, state: "awaiting_deposit", to: "ton.ton", external: true, refundAddress: SENDER,
};

describe("external Solana wallet pay", () => {
  it("validates a public sender and refuses own, bad and secret-shaped input", () => {
    assert.deepEqual(checkExternalSender(` ${SENDER} `, OWN), { ok: true, address: SENDER });
    assert.equal(checkExternalSender(OWN, OWN).ok, false);
    assert.equal(checkExternalSender("nope", OWN).ok, false);
    assert.equal(checkExternalSender("word ".repeat(12), OWN).ok, false);
  });

  it("accepts only the guarded Telegram order with refund exactly the sender", () => {
    assert.equal(checkExternalXchainOrder(approved(), created(), NOW).ok, true);
    assert.equal(checkExternalXchainOrder(approved({ to: "ton.usdt" }), created({ to: "ton.usdt" }), NOW).ok, true);
    assert.equal(checkExternalXchainOrder(approved(), created({ refundAddress: OWN }), NOW).ok, false, "refund mismatch");
    assert.equal(checkExternalXchainOrder(approved(), created({ refundAddress: undefined }), NOW).ok, false, "no refund echo");
    assert.equal(checkExternalXchainOrder(approved({ to: "eth.eth" }), created({ to: "eth.eth" }), NOW).ok, false, "wrong target");
    assert.equal(checkExternalXchainOrder(approved(), created({ to: "ton.usdt" }), NOW).ok, false, "created wrong coin");
  });

  it("fails closed on memo, expiry, cap, amount drift, output and fees", () => {
    assert.equal(checkExternalXchainOrder(approved(), created({}, { depositMemo: "123" }), NOW).ok, false);
    assert.equal(checkExternalXchainOrder(approved(), created({}, { expiresAt: null }), NOW).ok, false);
    assert.equal(checkExternalXchainOrder(approved(), created({}, { expiresAt: new Date(NOW + 4 * 60_000).toISOString() }), NOW).ok, false);
    assert.equal(checkExternalXchainOrder(approved({ amountSol: "1" }), created({}, { depositAmount: "1.005" }), NOW).ok, false, "over 1 SOL cap");
    assert.equal(checkExternalXchainOrder(approved(), created({}, { depositAmount: "0.6" }), NOW).ok, false);
    assert.equal(checkExternalXchainOrder(approved(), created({}, { estimatedOut: 30 }), NOW).ok, false, "1% output floor");
    const dear = { depositAmountUsd: 28, estimatedOutUsd: 25, fees: [] };
    assert.equal(checkExternalXchainOrder(approved({ quote: dear }), created({ quote: dear }), NOW).ok, false, "5% fee cap");
  });

  it("QR is exact Solana Pay with no reference or memo", () => {
    const url = solanaPayDepositUrl(DEPOSIT, "0.500000000", "GRAM")!;
    assert.ok(url.startsWith(`solana:${DEPOSIT}?`));
    const q = new URLSearchParams(url.split("?")[1]);
    assert.equal(q.get("amount"), "0.5");
    assert.equal(q.get("label"), "SolPortal");
    assert.equal(q.has("reference"), false);
    assert.equal(q.has("memo"), false);
    assert.equal(solanaPayDepositUrl(DEPOSIT, "1.1", "GRAM"), null);
    assert.equal(solanaPayDepositUrl("bad", "0.5", "GRAM"), null);
  });

  it("deposit instructions only while awaiting, unseen and unexpired; tracker polls without sig", () => {
    assert.equal(externalDepositUsable(local, "awaiting_deposit", false, NOW), true);
    assert.equal(externalDepositUsable(local, "awaiting_deposit", false, NOW + 61 * 60_000), false);
    assert.equal(externalDepositUsable(local, "awaiting_deposit", false, NOW + 56 * 60_000), false, "instructions hide inside the five-minute margin, not at the last second");
    assert.equal(externalDepositUsable(local, "deposit_detected", true, NOW), false);
    assert.equal(externalDepositUsable(local, "swapping", true, NOW), false);
    assert.equal(externalDepositUsable(local, "complete", true, NOW), false);
    assert.equal(externalDepositUsable(local, "refund", true, NOW), false);
    assert.equal(externalDepositUsable(local, "expired", false, NOW), false);
    assert.equal(externalDepositUsable({ ...local, depositMemo: "x" }, "awaiting_deposit", false, NOW), false);
    assert.equal(localSwapNeedsTracking(local), true);
    assert.equal(localSwapNeedsTracking({ ...local, external: undefined }), false);
  });

  it("external records are Telegram-only", () => {
    assert.equal(localSwapVisible(local, true), true);
    assert.equal(localSwapVisible(local), false);
  });

  it("double tap makes one call", async () => {
    let calls = 0;
    let release!: () => void;
    const flight = singleFlight<void>();
    const first = flight(async () => { calls++; await new Promise<void>((r) => { release = r; }); });
    assert.equal(flight(async () => { calls++; }), null);
    release();
    await first;
    assert.equal(calls, 1);
  });

  it("wiring: explicit button, save before track, ambiguous creation blocks retry, generic copy", () => {
    const panel = readFileSync(fileURLToPath(new URL("../../components/vela/mainnet-sol-to-gram.tsx", import.meta.url)), "utf8");
    assert.match(panel, /Pay from another Solana wallet/);
    assert.match(panel, /Get deposit address/);
    assert.match(panel, /refunds go here/);
    assert.match(panel, /not an exchange/);
    assert.ok(panel.indexOf("checkExternalXchainOrder(") < panel.indexOf("saveLocalSwap(local);\n        if (!readLocalSwaps()"));
    assert.ok(panel.indexOf("if (!readLocalSwaps()") < panel.indexOf('setStage({ kind: "track", swap: local })'));
    assert.match(panel, /setCreationUnknown\(true\)/);
        assert.ok(panel.includes('aria-label="How to pay the SOL"'));
    assert.ok(!/Phantom|Solflare|Backpack/.test(panel), "no wallet logos or catalog");
  });
});
