// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Forward Instaswap fail-closed rules (audit B-M2/B-M3/B-M5): the strict trim, the owner-token
 * status proof, unknown SOL deposit classification, and the panel wiring/copy. Fixtures only —
 * the status shape mirrors the reverse route's verified live read; no live order was created.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trimSwap, verifyForwardStatus } from "./xchain.ts";
import { solDepositOutcome } from "./xchain-client.ts";
import { localSwapNeedsTracking } from "./external-xchain-pay.ts";
import { xchainExpired } from "@/components/vela/xchain-panel-format";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const EXPIRY = new Date(NOW + 60 * 60_000).toISOString();
const TON = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const SELF = "11111111111111111111111111111111";
const DEPOSIT = "So11111111111111111111111111111111111111112";
const expected = { to: "ton.gram", recipientAddress: TON, refundAddress: SELF };
const order = () => ({
  txid: "SWAP1234",
  ownerToken: "OWNER_TOKEN_F",
  depositAddress: DEPOSIT,
  depositMemo: null,
  depositNetwork: "sol",
  depositTokenSymbol: "SOL",
  depositAmountExact: "0.5",
  estimatedOut: 52.4,
  etaSeconds: 300,
  expiresAt: EXPIRY,
  refundAddress: SELF,
  depositInfo: [{ depositAddress: DEPOSIT, depositNetwork: "sol", depositToken: "SOL", depositMemo: null, refundAddress: SELF, expiresAt: EXPIRY }],
});
const trimmed = () => {
  const t = trimSwap("0.5", order(), NOW, expected);
  assert.ok(t.ok);
  return t.swap;
};
const status = () => ({
  state: "awaiting_deposit",
  expired: false,
  depositSeen: false,
  deposit_address: DEPOSIT,
  recipient_address: TON,
  expected_output: 52.4,
  from_token: "SOL",
  to_token: "GRAM",
  assets: { fromToken: "sol", fromNetwork: "sol", toToken: "gram", toNetwork: "ton" },
  expires_at: new Date(NOW + 60 * 60_000 + 4_000).toISOString(),
});

describe("forward trimSwap, fail-closed", () => {
  it("accepts the complete agreeing shape and the documented top-level shape", () => {
    assert.equal(trimmed().expiresAt, EXPIRY);
    const { depositInfo: _info, depositNetwork: _net, depositTokenSymbol: _sym, refundAddress: _refund, ...v115 } = order();
    assert.equal(trimSwap("0.5", v115, NOW, expected).ok, true, "network/route proof then comes from the status read");
  });

  it("refuses every defaulted or disagreeing field", () => {
    const cases: [string, (o: ReturnType<typeof order>) => void][] = [
      ["no exact amount", (o) => { delete (o as Record<string, unknown>).depositAmountExact; }],
      ["bare depositAmount is not the exact amount", (o) => { delete (o as Record<string, unknown>).depositAmountExact; (o as Record<string, unknown>).depositAmount = "0.5"; }],
      ["no expiry", (o) => { delete (o as Record<string, unknown>).expiresAt; delete (o.depositInfo[0] as Record<string, unknown>).expiresAt; }],
      ["null expiry", (o) => { (o as Record<string, unknown>).expiresAt = null; (o.depositInfo[0] as Record<string, unknown>).expiresAt = null; }],
      ["expiry inside the margin", (o) => { o.expiresAt = new Date(NOW + 4 * 60_000).toISOString(); o.depositInfo[0]!.expiresAt = o.expiresAt; }],
      ["no memo field", (o) => { delete (o as Record<string, unknown>).depositMemo; delete (o.depositInfo[0] as Record<string, unknown>).depositMemo; }],
      ["memo disagreement", (o) => { (o.depositInfo[0] as Record<string, unknown>).depositMemo = "991"; }],
      ["no ownerToken", (o) => { delete (o as Record<string, unknown>).ownerToken; }],
      ["no estimate", (o) => { delete (o as Record<string, unknown>).estimatedOut; }],
      ["address mismatch", (o) => { o.depositInfo[0]!.depositAddress = SELF; }],
      ["network mismatch", (o) => { o.depositInfo[0]!.depositNetwork = "eth"; }],
      ["not SOL token", (o) => { o.depositInfo[0]!.depositToken = "USDC"; }],
      ["own address as deposit", (o) => { o.depositAddress = SELF; o.depositInfo[0]!.depositAddress = SELF; }],
      ["base58 lookalike", (o) => { o.depositAddress = "z".repeat(44); o.depositInfo[0]!.depositAddress = o.depositAddress; }],
      ["refund echo is someone else", (o) => { o.refundAddress = DEPOSIT; o.depositInfo[0]!.refundAddress = DEPOSIT; }],
      ["recipient echo is someone else", (o) => { (o as Record<string, unknown>).recipientAddress = "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j"; }],
      ["route echo differs", (o) => { (o as Record<string, unknown>).to = "ton.usdt"; }],
      ["source echo differs", (o) => { (o as Record<string, unknown>).from = "ton.ton"; }],
      ["over the 1 SOL cap", (o) => { o.depositAmountExact = "1.005"; }],
    ];
    for (const [name, mutate] of cases) {
      const o = order();
      mutate(o);
      assert.equal(trimSwap(name === "over the 1 SOL cap" ? "1" : "0.5", o, NOW, expected).ok, false, name);
    }
  });
});

describe("forward owner-token status proof", () => {
  const args = () => ({ swap: trimmed(), to: "ton.gram", recipientAddress: TON, refundAddress: SELF, minReceived: 52.5 * 0.99 });

  it("proves recipient, route, deposit and figures; keeps the earlier expiry", () => {
    const r = verifyForwardStatus(args(), status(), NOW);
    assert.deepEqual(r, { ok: true, expiresAt: EXPIRY, expectedOut: 52.4 });
  });

  it("refuses mix-ups, substitutions and a dying order", () => {
    const cases: [string, (s: ReturnType<typeof status>) => void][] = [
      ["other recipient", (s) => { s.recipient_address = "EQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHx2j"; }],
      ["no recipient", (s) => { delete (s as Record<string, unknown>).recipient_address; }],
      ["other deposit", (s) => { s.deposit_address = SELF; }],
      ["wrong coin", (s) => { s.assets.toToken = "usdt"; s.to_token = "USDT"; }],
      ["wrong network", (s) => { s.assets.toNetwork = "eth"; }],
      ["source is not SOL", (s) => { s.assets.fromToken = "usdc"; }],
      ["no assets", (s) => { delete (s as Record<string, unknown>).assets; }],
      ["already swapping", (s) => { s.state = "swapping"; }],
      ["expired flag", (s) => { s.expired = true; }],
      ["deposit already seen", (s) => { s.depositSeen = true; }],
      ["under the floor", (s) => { s.expected_output = 40; }],
      ["figures disagree", (s) => { s.expected_output = 60; }],
      ["no status expiry", (s) => { delete (s as Record<string, unknown>).expires_at; }],
      ["status expiry inside the margin", (s) => { s.expires_at = new Date(NOW + 4 * 60_000).toISOString(); }],
      ["refund echo is someone else", (s) => { (s as Record<string, unknown>).refund_address = DEPOSIT; }],
    ];
    for (const [name, mutate] of cases) {
      const s = status();
      mutate(s);
      assert.equal(verifyForwardStatus(args(), s, NOW).ok, false, name);
    }
  });

  it("EVM recipient case is the same address; the route still has to be exact", () => {
    const evm = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
    const s = { ...status(), recipient_address: evm.toLowerCase(), to_token: "PEPE", assets: { fromToken: "sol", fromNetwork: "sol", toToken: "pepe", toNetwork: "eth" } };
    assert.equal(verifyForwardStatus({ ...args(), to: "eth.pepe", recipientAddress: evm }, s, NOW).ok, true);
  });
});

describe("unknown SOL deposit (B-M5)", () => {
  it("only evidence is evidence: ambiguous throws are unknown", () => {
    assert.equal(solDepositOutcome(new Error("Still confirming after a couple of minutes. Check the Solscan link before trying again.")), "unknown");
    assert.equal(solDepositOutcome(new TypeError("Failed to fetch")), "unknown");
    assert.equal(solDepositOutcome(new Error("503")), "unknown");
    assert.equal(solDepositOutcome(new Error("The network dropped it before confirming (blockhash expired). Check Solscan; if it isn't there, nothing was sent.")), "expired");
    assert.equal(solDepositOutcome(new Error('Transaction failed on mainnet: {"InstructionError":[0,"Custom"]}')), "failed");
    assert.equal(solDepositOutcome(new Error("Wallet locked. Unlock and try again; nothing was sent.")), null);
    assert.equal(solDepositOutcome(new Error("Over the beta send limit (1 SOL)")), null);
  });

  it("a sig-less unknown forward record is tracked; a missing expiry is expired", () => {
    const local = {
      id: "SWAP1234", ref: null, amountSol: "0.5", tonAddress: TON, depositAddress: DEPOSIT, depositAmount: "0.5",
      depositMemo: null, expiresAt: EXPIRY, estimatedOut: 52.4, createdAt: NOW, sig: null,
      state: "awaiting_deposit" as const, to: "ton.gram", depositOutcome: "unknown" as const,
    };
    assert.equal(localSwapNeedsTracking(local), true);
    assert.equal(xchainExpired(null), true);
    assert.equal(xchainExpired("soon"), true);
  });

  it("wiring: sig persisted on broadcast, unknown tracked with no resend, signing re-guard, honest copy", () => {
    const panel = readFileSync(new URL("../../components/vela/mainnet-sol-to-gram.tsx", import.meta.url), "utf8");
    assert.match(panel, /patchLocalSwap\(s\.swap\.id, \{ sig: sg, depositOutcome: "unknown" \}\)/, "signature saved the moment the network takes the bytes");
    assert.match(panel, /const outcome = solDepositOutcome\(e\)/);
    assert.match(panel, /sol-deposit-unknown/);
    assert.ok(panel.indexOf("const reguard = checkXchainOrder(") < panel.indexOf("signAndSend(s.p"), "re-guard runs before signing");
    assert.match(panel, /Minimum order check/);
    assert.match(panel, /estimate check, not a guaranteed minimum/);
    assert.match(panel, /Instaswap holds your SOL/);
    assert.doesNotMatch(panel, /Minimum you'll receive/);
  });
});
