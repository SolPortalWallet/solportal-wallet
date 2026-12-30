// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TELEGRAM_XCHAIN_FORWARD_IDS, parseXchainTonAmount, telegramXchainIdAllowed } from "@/lib/vela/xchain";
import type { LocalSwap } from "@/lib/vela/xchain-client";
import {
  TELEGRAM_COIN_OPTIONS, forwardPanelIdAllowed, localSwapLabel, localSwapVisible, percentTonInput,
  reverseBlockedReason, tonAmountError, xchainDisplayLabel, xchainDisplaySymbol, xchainStepLabel,
} from "./telegram-xchain-ui.ts";

const base: LocalSwap = {
  id: "SWAP1", ref: null, amountSol: "0.5", tonAddress: "UQown", depositAddress: "Deposit",
  depositAmount: "0.5", depositMemo: null, expiresAt: null, estimatedOut: 30, createdAt: 1,
  sig: "sig", state: "awaiting_deposit", to: "ton.ton",
};
const reverse: LocalSwap = {
  ...base, id: "REV1", amountSol: "0", direction: "ton_to_sol", from: "ton.ton", to: "sol.sol",
  amountTon: "50", recipientAddress: "SolOwn", refundAddress: "UQown", minReceived: 0.64,
};

describe("Telegram cross-chain dropdown", () => {
  it("offers exactly the backend forward set, native coin once as GRAM (prev. TON)", () => {
    assert.deepEqual(TELEGRAM_COIN_OPTIONS.map((o) => o.id), [...TELEGRAM_XCHAIN_FORWARD_IDS]);
    assert.deepEqual(TELEGRAM_COIN_OPTIONS.map((o) => o.label), ["GRAM (prev. TON)", "USDT on TON"]);
    assert.ok(!TELEGRAM_COIN_OPTIONS.some((o) => (o.id as string) === "ton.gram"), "no GRAM + TON duplicate");
    for (const o of TELEGRAM_COIN_OPTIONS) assert.ok(telegramXchainIdAllowed(o.id, "sol_to_other"));
  });

  it("names the native coin GRAM in Telegram and web; network stays TON", () => {
    assert.equal(xchainDisplaySymbol("ton.ton", true), "GRAM");
    assert.equal(xchainDisplaySymbol("ton.usdt", true), "USDT");
    assert.equal(xchainDisplaySymbol("ton.ton"), "GRAM");
    assert.equal(xchainDisplaySymbol("ton.gram"), "GRAM");
    assert.equal(xchainDisplayLabel("ton.ton", true), "GRAM");
    assert.equal(xchainDisplayLabel("ton.usdt", true), "USDT on TON");
    assert.equal(xchainDisplayLabel("eth.usdt"), "USDT on Ethereum");
  });

  it("lets Telegram forward only the two TON-network coins", () => {
    assert.equal(forwardPanelIdAllowed("ton.ton", true), true);
    assert.equal(forwardPanelIdAllowed("ton.usdt", true), true);
    for (const id of ["ton.gram", "eth.eth", "btc.btc", "sol.sol", undefined]) assert.equal(forwardPanelIdAllowed(id, true), false, String(id));
    assert.equal(forwardPanelIdAllowed("eth.eth"), true, "web keeps every chain");
  });

  it("blocks reverse USDT plainly and allows only the native coin back", () => {
    assert.equal(reverseBlockedReason("ton.ton"), null);
    assert.match(reverseBlockedReason("ton.usdt") ?? "", /send USDT from Home/);
    assert.doesNotMatch(reverseBlockedReason("ton.usdt") ?? "", /jetton sending isn't built/);
    assert.match(reverseBlockedReason("ton.usdt") ?? "", /SOL → USDT still works/);
    assert.ok(reverseBlockedReason("eth.eth"));
  });
});

describe("saved swaps per panel", () => {
  it("Telegram and web show GRAM reverse (Joe 2026-12-30); malformed reverse nowhere", () => {
    assert.equal(localSwapVisible(base, true), true);
    assert.equal(localSwapVisible({ ...base, to: "ton.usdt" }, true), true);
    assert.equal(localSwapVisible(reverse, true), true);
    assert.equal(localSwapVisible({ ...base, to: "ton.gram" }, true), false, "an old web GRAM record stays out of Telegram");
    assert.equal(localSwapVisible({ ...base, to: "eth.eth" }, true), false);
    assert.equal(localSwapVisible(reverse), true, "web GRAM reverse record shows");
    assert.equal(localSwapVisible({ ...base, to: "eth.eth" }), true);
    assert.equal(localSwapVisible({ ...reverse, amountTon: undefined }, true), false, "a malformed reverse record renders nowhere");
    assert.equal(localSwapVisible({ ...reverse, amountTon: undefined }), false);
  });

  it("labels rows by direction", () => {
    assert.equal(localSwapLabel(reverse, true), "50 GRAM → SOL");
    assert.equal(localSwapLabel(base, true), "0.5 SOL → GRAM");
    assert.equal(localSwapLabel({ ...base, to: "ton.usdt" }, true), "0.5 SOL → USDT on TON");
    assert.equal(localSwapLabel({ ...base, to: "eth.pepe" }), "0.5 SOL → PEPE on Ethereum");
  });

  it("says tracker steps for the direction that ran", () => {
    assert.equal(xchainStepLabel("awaiting_deposit", "GRAM", "SOL"), "Waiting for your GRAM");
    assert.equal(xchainStepLabel("deposit_detected", "GRAM", "SOL"), "GRAM received");
    assert.equal(xchainStepLabel("swapping", "GRAM", "SOL"), "Swapping to SOL");
    assert.equal(xchainStepLabel("complete", "SOL", "USDT"), "USDT delivered");
  });
});

describe("reverse amount helpers", () => {
  it("names the 75 GRAM cap, and stays silent on empty or usable amounts", () => {
    assert.equal(tonAmountError("", null), null);
    assert.equal(tonAmountError("75", parseXchainTonAmount("75")), null);
    assert.match(tonAmountError("75.000000001", parseXchainTonAmount("75.000000001")) ?? "", /up to 75 GRAM/);
    assert.match(tonAmountError("0", parseXchainTonAmount("0")) ?? "", /Enter an amount in GRAM/);
    assert.match(tonAmountError(".", null) ?? "", /Enter an amount in GRAM/);
  });

  it("percent chips leave the fee reserve and never pass the cap", () => {
    const reserve = 50_000_000n; // 0.05
    assert.equal(percentTonInput(10_050_000_000n, 100, reserve), "10");
    assert.equal(percentTonInput(10_050_000_000n, 25, reserve), "2.5");
    assert.equal(percentTonInput(500_000_000_000n, 100, reserve), "75");
    assert.equal(percentTonInput(500_000_000_000n, 50, reserve), "37.5");
    assert.equal(percentTonInput(50_000_000n, 100, reserve), null, "reserve only: nothing swappable");
    assert.equal(percentTonInput(0n, 100, reserve), null);
  });
});

describe("reverse panel wiring", () => {
  const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
  const rev = read("./mainnet-ton-to-sol.tsx");
  const panel = read("./mainnet-sol-to-gram.tsx");

  it("guards the create reply and again at signing, saves before preparing, sends no comment", () => {
    assert.equal(rev.match(/guardOrder\(/g)?.length, 3, "one definition, one create check, one signing check");
    assert.ok(rev.indexOf("saveLocalSwap(swap)") < rev.indexOf("prepareTonTransfer("), "local record exists before prepare/sign");
    assert.ok(rev.indexOf("checkTonToSolOrder(") < rev.indexOf("saveLocalSwap(swap)"));
    assert.ok(!/comment:/.test(rev), "the deposit carries no comment");
    assert.match(rev, /depositOutcome: "unknown"/);
    assert.ok(!/ton\.usdt|ton\.gram/.test(rev.replace(/\/\*[\s\S]*?\*\//g, "")), "reverse component knows no jetton route");
  });

  it("a blocked coin never mounts the reverse panel, so no quote or order call is made", () => {
    assert.ok(panel.indexOf("ton-to-sol-blocked") < panel.indexOf("<TonToSolPanel"));
    assert.match(panel, /blocked \? \(/);
    assert.ok(!panel.includes("createTonToSolSwap") && !panel.includes("fetchTonToSolQuote"));
  });
});
