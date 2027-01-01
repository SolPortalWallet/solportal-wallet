// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bnbSwapMinOut, type BnbSwapIntent, type BnbSwapLockRecord,
} from "@/lib/vela/bnb-swap";
import {
  driveBnbSwapRecordFlow, readBnbLatestNonceBoth, simulateBnbSwapRecord,
  type BnbSwapFlowDeps, type BnbSwapReceiptState,
} from "@/lib/vela/bnb-swap-flow";
import { signBnbSwapFromPhrase } from "@/lib/vela/mainnet-multichain";

const NOW = 1_800_000_000_000;
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const FEE = 50_000_000n;
const E18 = 10n ** 18n;
const BNB_PRICES = [{ solPerUnit: 3.53, atMs: NOW }, { solPerUnit: 3.535, atMs: NOW }] as const;
const USDT_PRICES = [{ solPerUnit: 0.0077, atMs: NOW }, { solPerUnit: 0.00771, atMs: NOW }] as const;

const buyIntent = (): BnbSwapIntent => {
  const quotedOutUnits = 4_640_000_000_000_000_000n;
  return {
    assetId: "bsc.usdt", direction: "bnb-to-coin",
    amountInUnits: 10_000_000_000_000_000n,
    quotedOutUnits, minOutUnits: bnbSwapMinOut(quotedOutUnits),
    slippageBps: 100, deadlineSec: Math.floor((NOW + 300_000) / 1000),
    expiresAtMs: NOW + 300_000,
  };
};
const sellIntent = (): BnbSwapIntent => {
  const quotedOutUnits = 21_730_000_000_000_000n;
  return {
    assetId: "bsc.usdt", direction: "coin-to-bnb",
    amountInUnits: 10n * E18, quotedOutUnits, minOutUnits: bnbSwapMinOut(quotedOutUnits),
    slippageBps: 100, deadlineSec: Math.floor((NOW + 300_000) / 1000),
    expiresAtMs: NOW + 300_000,
  };
};

const signBuy = () => signBnbSwapFromPhrase(PHRASE, {
  intent: buyIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  expectedFrom: FROM, allowanceUnits: 0n,
  tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
});
const signSell = (allowanceUnits = 0n) => signBnbSwapFromPhrase(PHRASE, {
  intent: sellIntent(), nonce: 7n, maxFeePerGas: FEE, maxPriorityFeePerGas: FEE,
  expectedFrom: FROM, allowanceUnits,
  tokenPrices: USDT_PRICES, bnbPrices: BNB_PRICES, nowMs: NOW,
});

const buyRecord = (): BnbSwapLockRecord => {
  const signed = signBuy();
  return {
    v: 1, intentId: "bnb-swap:test-buy", from: FROM, assetId: "bsc.usdt",
    direction: "bnb-to-coin", approveRawTx: null, approveHash: null,
    swapRawTx: signed.swap.rawTx, swapHash: signed.swap.hash, swapNonce: "7",
    deadlineSec: buyIntent().deadlineSec,
    feeRawTx: signed.fee.rawTx, feeHash: signed.fee.hash, feeNonce: "8",
    createdAtMs: NOW,
  };
};
const sellRecord = (allowanceUnits = 0n): BnbSwapLockRecord => {
  const signed = signSell(allowanceUnits);
  return {
    v: 1, intentId: "bnb-swap:test-sell", from: FROM, assetId: "bsc.usdt",
    direction: "coin-to-bnb",
    approveRawTx: signed.approve?.rawTx ?? null,
    approveHash: signed.approve?.hash ?? null,
    swapRawTx: signed.swap.rawTx, swapHash: signed.swap.hash,
    swapNonce: String(signed.swap.nonce),
    deadlineSec: sellIntent().deadlineSec,
    feeRawTx: signed.fee.rawTx, feeHash: signed.fee.hash,
    feeNonce: String(signed.fee.nonce),
    createdAtMs: NOW,
  };
};

type Harness = {
  deps: BnbSwapFlowDeps;
  broadcasts: string[];
  simCalls: unknown[];
  events: string[];
  clears: () => number;
  setNow: (ms: number) => void;
  setLatestNonce: (nonce: bigint | null) => void;
  setSimOk: (ok: boolean) => void;
};

function harness(
  record: BnbSwapLockRecord,
  receipts: Map<string, BnbSwapReceiptState>,
): Harness {
  const broadcasts: string[] = [];
  const simCalls: unknown[] = [];
  const events: string[] = [];
  let clears = 0;
  let now = NOW;
  let latestNonce: bigint | null = BigInt(record.swapNonce);
  let simOk = true;
  const legs = [record.approveRawTx, record.swapRawTx, record.feeRawTx]
    .filter((raw): raw is string => raw !== null);
  const hashOf = (raw: string) =>
    raw === record.approveRawTx ? record.approveHash!
      : raw === record.swapRawTx ? record.swapHash : record.feeHash;
  const deps: BnbSwapFlowDeps = {
    rpc: async (_source, method, params) => {
      if (method === "eth_sendRawTransaction") {
        const raw = params[0] as string;
        assert.ok(legs.includes(raw), "broadcast of an unsigned/unknown leg");
        broadcasts.push(raw);
        events.push(raw === record.approveRawTx ? "broadcast:approve"
          : raw === record.swapRawTx ? "broadcast:swap" : "broadcast:fee");
        receipts.set(hashOf(raw), "success");
        return hashOf(raw);
      }
      if (method === "eth_getTransactionCount") {
        if (latestNonce === null) throw new Error("nonce read failed");
        return `0x${latestNonce.toString(16)}`;
      }
      if (method === "eth_call") {
        simCalls.push(params[0]);
        events.push("simulate");
        if (!simOk) throw new Error("execution reverted");
        return "0x";
      }
      throw new Error(`unexpected rpc ${method}`);
    },
    readReceipt: async (hash) => receipts.get(hash) ?? "absent",
    clearRecordAndLock: (cleared) => {
      assert.equal(cleared.intentId, record.intentId);
      clears += 1;
      events.push("clear");
    },
    nowMs: () => now,
    pollAttempts: 2,
    pollDelayMs: 0,
    sleep: async () => {},
  };
  return {
    deps, broadcasts, simCalls, events,
    clears: () => clears,
    setNow: (ms) => { now = ms; },
    setLatestNonce: (nonce) => { latestNonce = nonce; },
    setSimOk: (ok) => { simOk = ok; },
  };
}

describe("BNB swap drive: simulation after approval (M1)", () => {
  it("sell: approve, simulate exact multicall both endpoints, swap, fee in order", async () => {
    const record = sellRecord();
    const h = harness(record, new Map());
    const hash = await driveBnbSwapRecordFlow(h.deps, record);
    assert.equal(hash, record.swapHash);
    assert.deepEqual(h.broadcasts, [record.approveRawTx, record.swapRawTx, record.feeRawTx]);
    // Simulation (2 endpoint calls) sits between approve and swap.
    assert.equal(h.simCalls.length, 2);
    const approveAt = h.events.indexOf("broadcast:approve");
    const simAt = h.events.indexOf("simulate");
    const swapAt = h.events.indexOf("broadcast:swap");
    assert.ok(approveAt < simAt && simAt < swapAt, h.events.join(","));
    assert.equal(h.clears(), 1);
  });

  it("sell: post-approve simulation refusal stops the swap, clears on not-sent proof, allowance copy", async () => {
    const record = sellRecord();
    const h = harness(record, new Map());
    h.setSimOk(false);
    h.setLatestNonce(BigInt(record.swapNonce)); // approve mined, swap nonce next
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /simulation after the approval refused it.*approval stays on the PancakeSwap router/);
    assert.deepEqual(h.broadcasts, [record.approveRawTx]);
    assert.equal(h.clears(), 1);
  });

  it("sell: simulation refusal without not-sent proof keeps the lock", async () => {
    const record = sellRecord();
    const h = harness(record, new Map([[record.swapHash, "unknown"]]));
    h.setSimOk(false);
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /couldn't be proven either way.*lock stays on/);
    assert.deepEqual(h.broadcasts, [record.approveRawTx]);
    assert.equal(h.clears(), 0);
  });

  it("buy: no approve leg, swap then fee; fee only after swap success", async () => {
    const record = buyRecord();
    const h = harness(record, new Map());
    await driveBnbSwapRecordFlow(h.deps, record);
    assert.deepEqual(h.broadcasts, [record.swapRawTx, record.feeRawTx]);
    assert.equal(h.clears(), 1);
  });

  it("swap reverts: fee never broadcasts, record clears", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([[record.swapHash, "failed"]]));
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record), /swap failed on-chain/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("simulateBnbSwapRecord rebuilds the exact signed call and refuses tampered records", async () => {
    const record = sellRecord();
    const calls: unknown[] = [];
    const rpc = async (_s: "primary" | "secondary", method: string, params: unknown[]) => {
      assert.equal(method, "eth_call");
      calls.push(params[0]);
      return "0x";
    };
    assert.equal(await simulateBnbSwapRecord(rpc, record), true);
    assert.equal(calls.length, 2);
    const call = calls[0] as { from: string; to: string; value: string };
    assert.equal(call.from, FROM);
    assert.equal(call.value, "0x0"); // sell: no BNB value
    assert.equal(await simulateBnbSwapRecord(rpc,
      { ...record, from: "0x3535353535353535353535353535353535353535" }), false);
    assert.equal(await simulateBnbSwapRecord(rpc,
      { ...record, direction: "bnb-to-coin" }), false);
  });
});

describe("BNB swap resume: deadline + nonce proof before approve (M3)", () => {
  it("expired record: approve never broadcasts, clears on nonce proof, no allowance granted", async () => {
    const record = sellRecord();
    const h = harness(record, new Map());
    h.setNow(record.deadlineSec * 1000 + 60_000); // past deadline
    h.setLatestNonce(BigInt(record.swapNonce) - 1n); // approve nonce still next
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /expired before the approval was sent.*no allowance was granted/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("expired record without nonce proof: approve still never broadcasts, lock stays", async () => {
    const record = sellRecord();
    const h = harness(record, new Map([[record.swapHash, "unknown"]]));
    h.setNow(record.deadlineSec * 1000 + 60_000);
    h.setLatestNonce(null); // nonce unreadable on endpoints
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /still unconfirmed past its deadline.*lock stays on/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 0);
  });

  it("approve landed but deadline buffer crossed: swap never broadcasts, clears on proof", async () => {
    const record = sellRecord();
    const h = harness(record, new Map([[record.approveHash!, "success"]]));
    h.setNow(record.deadlineSec * 1000 - 10_000); // inside 30s buffer
    h.setLatestNonce(BigInt(record.swapNonce));
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /expired after the approval landed.*approval stays on the PancakeSwap router/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.simCalls.length, 0);
    assert.equal(h.clears(), 1);
  });

  it("swap nonce consumed by another tx: clears on proof instead of broadcasting", async () => {
    const record = buyRecord();
    const h = harness(record, new Map());
    h.setLatestNonce(BigInt(record.swapNonce) + 1n);
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /can no longer land \(its nonce was used/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("allowance-covered sell record drives swap -> fee with no approve broadcast", async () => {
    const record = sellRecord(10n * E18);
    assert.equal(record.approveRawTx, null);
    const h = harness(record, new Map());
    await driveBnbSwapRecordFlow(h.deps, record);
    assert.deepEqual(h.broadcasts, [record.swapRawTx, record.feeRawTx]);
    assert.equal(h.clears(), 1);
  });
});

describe("BNB swap fee resume: fee-nonce-consumed manual state (M3)", () => {
  it("swap filled, fee nonce consumed: manual error, fee never rebroadcasts, lock stays", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([[record.swapHash, "success"]]));
    h.setLatestNonce(BigInt(record.feeNonce) + 1n); // past fee nonce, fee absent
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /fee leg can no longer land as signed.*unlock recovery/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 0);
  });

  it("swap filled, fee receipt failed: manual error, lock stays for recovery", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([
      [record.swapHash, "success"], [record.feeHash, "failed"],
    ]));
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /fee leg failed on-chain.*unlock recovery/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 0);
  });

  it("swap filled while tab closed: stored fee bytes broadcast, then clears", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([[record.swapHash, "success"]]));
    h.setLatestNonce(BigInt(record.feeNonce)); // fee nonce still ours
    const hash = await driveBnbSwapRecordFlow(h.deps, record);
    assert.equal(hash, record.swapHash);
    assert.deepEqual(h.broadcasts, [record.feeRawTx]);
    assert.equal(h.clears(), 1);
  });

  it("fee already landed: no rebroadcast, clears", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([
      [record.swapHash, "success"], [record.feeHash, "success"],
    ]));
    await driveBnbSwapRecordFlow(h.deps, record);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("fee receipt unknown: never broadcasts or clears on unknown", async () => {
    const record = buyRecord();
    const h = harness(record, new Map([
      [record.swapHash, "success"], [record.feeHash, "unknown"],
    ]));
    await assert.rejects(driveBnbSwapRecordFlow(h.deps, record),
      /fee leg is still unconfirmed.*lock stays on/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 0);
  });

  it("readBnbLatestNonceBoth requires both endpoints to agree", async () => {
    const agree = async () => "0x8";
    assert.equal(await readBnbLatestNonceBoth(agree, FROM), 8n);
    const disagree = async (source: "primary" | "secondary") =>
      source === "primary" ? "0x8" : "0x9";
    assert.equal(await readBnbLatestNonceBoth(disagree, FROM), null);
    const down = async () => { throw new Error("down"); };
    assert.equal(await readBnbLatestNonceBoth(down, FROM), null);
  });
});
