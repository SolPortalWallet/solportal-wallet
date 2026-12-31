// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { TON_SEND_CAP_NANO, USDT_SEND_CAP_UNITS } from "@/lib/vela/mainnet-core";
import {
  buildSendReviewLedger,
  checkSendCap,
  freshSendPrice,
  notYetAdapter,
  practiceSendAdapter,
  sendCapRow,
  sendLockBlocks,
  sendLockReduce,
  SEND_CAPS_REGISTRY,
  type SendIntent,
} from "@/lib/vela/send-contract";

const intent: SendIntent = {
  intentId: "intent-1",
  asset: { chain: "solana", kind: "spl", mint: "Mint1111111111111111111111111111111111111", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", decimals: 6 },
  destination: "Dest111111111111111111111111111111111111111",
  amountUnits: 10_000n,
  expiresAtMs: Date.now() + 60_000,
};

describe("send caps registry (PR0)", () => {
  it("enabled rows mirror live caps only; every future signer row is gated", () => {
    const enabled = SEND_CAPS_REGISTRY.filter((r) => r.enabled).map((r) => r.key);
    assert.deepEqual(enabled, ["solana.native", "solana.spl", "ton.native", "ton.usdt", "ton.jetton", "ethereum.native"]);
    for (const key of ["ethereum.erc20-stable", "bnb.native", "bnb.bep20-stable", "bitcoin.native"]) {
      const row = sendCapRow(key)!;
      assert.equal(row.enabled, false, key);
      const check = checkSendCap({ row, amountUnits: 1n, valueSol: 0.001 });
      assert.equal(check.ok, false, key);
      if (!check.ok) assert.equal(check.code, "not-yet");
    }
  });

  it("registry ceilings cannot drift from live signer constants; rows frozen", () => {
    assert.equal(sendCapRow("ton.native")!.unitCeiling, TON_SEND_CAP_NANO);
    assert.equal(sendCapRow("ton.usdt")!.unitCeiling, USDT_SEND_CAP_UNITS);
    assert.equal(Object.isFrozen(sendCapRow("solana.native")), true);
  });

  it("dual cap: unit ceiling and value cap, lower wins; unpriced refuses", () => {
    const sol = sendCapRow("solana.native")!;
    assert.equal(checkSendCap({ row: sol, amountUnits: 1_000_000_000n, valueSol: 1 }).ok, true);
    assert.equal(checkSendCap({ row: sol, amountUnits: 1_000_000_001n, valueSol: 1 }).ok, false);
    assert.equal(checkSendCap({ row: sol, amountUnits: 500_000_000n, valueSol: 1.01 }).ok, false);
    const unpriced = checkSendCap({ row: sol, amountUnits: 1n, valueSol: null });
    assert.equal(unpriced.ok, false);
    if (!unpriced.ok) assert.equal(unpriced.code, "unpriced");
    assert.equal(checkSendCap({ row: sol, amountUnits: 0n, valueSol: 0 }).ok, false);
    const gram = sendCapRow("ton.native")!;
    assert.equal(checkSendCap({ row: gram, amountUnits: 75_000_000_000n, valueSol: null }).ok, true);
    assert.equal(checkSendCap({ row: gram, amountUnits: 75_000_000_001n, valueSol: null }).ok, false);
  });

  it("fresh price: two sources, ≤120s, ≤5% divergence, higher wins", () => {
    const now = 1_000_000;
    assert.deepEqual(freshSendPrice({ solPerUnit: 2, atMs: now }, { solPerUnit: 2.05, atMs: now - 119_000 }, now), { ok: true, value: 2.05 });
    assert.equal(freshSendPrice(null, { solPerUnit: 2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: 2, atMs: now - 120_001 }, { solPerUnit: 2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: 2, atMs: now + 1 }, { solPerUnit: 2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: 2, atMs: now }, { solPerUnit: 2.2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: Number.NaN, atMs: now }, { solPerUnit: 2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: 2, atMs: Number.NaN }, { solPerUnit: 2, atMs: now }, now).ok, false);
    assert.equal(freshSendPrice({ solPerUnit: 2, atMs: now }, { solPerUnit: 2, atMs: now }, Number.NaN).ok, false);
  });
});

describe("unknown-outcome lock (generalized)", () => {
  it("arm blocks, unknown keeps blocking, only chain proof or full recovery clears", () => {
    let s = sendLockReduce({ kind: "idle" }, { type: "arm", intentId: "a" });
    assert.equal(sendLockBlocks(s), true);
    // Second arm cannot replace the first.
    s = sendLockReduce(s, { type: "arm", intentId: "b" });
    assert.deepEqual(s, { kind: "armed", intentId: "a" });
    s = sendLockReduce(s, { type: "broadcast-unknown", intentId: "a" });
    assert.equal(sendLockBlocks(s), true);
    // Wrong intent proof does not clear.
    assert.equal(sendLockBlocks(sendLockReduce(s, { type: "confirmed", intentId: "b" })), true);
    // Recovery needs activity check first, then duplicate ack.
    assert.equal(sendLockBlocks(sendLockReduce(s, { type: "recover" })), true);
    s = sendLockReduce(s, { type: "duplicate-ack" });
    assert.equal(sendLockBlocks(sendLockReduce(s, { type: "recover" })), true);
    s = sendLockReduce(s, { type: "activity-checked" });
    s = sendLockReduce(s, { type: "duplicate-ack" });
    assert.deepEqual(sendLockReduce(s, { type: "recover" }), { kind: "idle" });
  });

  it("corrupt reads locked from idle", () => {
    const s = sendLockReduce({ kind: "idle" }, { type: "corrupt" });
    assert.equal(sendLockBlocks(s), true);
  });
});

describe("review ledger + adapters", () => {
  const base = {
    youSend: "0.01 USDC", youSendUsd: "$0.01", network: "Solana",
    assetIdentity: intent.asset.kind === "spl" ? intent.asset.mint : "Native coin",
    recipientGets: "0.01 USDC", feeEstimate: "0.000005 SOL", feeMaximum: "0.00001 SOL",
    betaCap: "1 SOL of value", capSharePct: 1, leftInWallet: "0.5 SOL",
    checkResult: "Simulation passed", finality: "Sends on Solana are final.",
    swipeLabel: "Swipe to send 0.01 USDC on Solana",
  };

  it("full recipient required; truncated or mismatched refuses; fee prints $0", () => {
    const ok = buildSendReviewLedger({ ...base, to: intent.destination, intentDestination: intent.destination });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.value.solportalFee, "$0");
    assert.equal(buildSendReviewLedger({ ...base, to: "Dest11…1111", intentDestination: intent.destination }).ok, false);
    assert.equal(buildSendReviewLedger({ ...base, to: "Other1111111111111111111111111111111111111", intentDestination: intent.destination }).ok, false);
    assert.equal(buildSendReviewLedger({ ...base, to: intent.destination, intentDestination: intent.destination, capSharePct: 101 }).ok, false);
  });

  it("not-yet adapter refuses every leg typed; Practice simulates with no signer", async () => {
    const gated = notYetAdapter("bitcoin", "BTC sending isn't built yet.");
    assert.equal(gated.identity({ chain: "bitcoin", kind: "native" }).ok, false);
    assert.equal((await gated.sign({}, intent)).ok, false);
    assert.equal((await gated.broadcast({}, intent)).ok, false);
    const practice = practiceSendAdapter("solana");
    const built = await practice.build(intent, { feeUnits: 0n, feeCeilingUnits: 0n, rentUnits: 0n, quotedAtMs: Date.now() });
    assert.equal(built.ok, true);
    if (built.ok) {
      assert.match(built.value.ledger.betaCap, /Practice caps removed/);
      assert.equal(built.value.ledger.to, intent.destination);
    }
    assert.equal((await practice.sign({}, intent)).ok, false);
    assert.equal((await practice.broadcast({}, intent)).ok, false);
  });

  it("source guard: the banned dead-door string stays out of coin detail", () => {
    for (const path of ["src/lib/vela/coin-detail.ts", "src/components/vela/coin-detail.tsx"]) {
      assert.equal(readFileSync(path, "utf8").includes("not on web"), false, path);
    }
    const page = readFileSync("src/components/vela/mainnet-page.tsx", "utf8");
    assert.match(page, /send-review-full-recipient/);
    assert.equal(page.includes("Tap to see the full address"), false);
  });
});
