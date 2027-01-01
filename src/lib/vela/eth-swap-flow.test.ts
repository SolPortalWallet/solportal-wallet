// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  UNISWAP_POOL_LIQUIDITY_SELECTOR, UNISWAP_QUOTER_V2, UNISWAP_SWAP_ROUTER02,
  UNISWAP_V3_FACTORY, WETH_CONTRACT, ethSwapAsset, ethSwapQuoteCalldata,
  type EthSwapIntent,
} from "@/lib/vela/eth-send";
import {
  parseEthSwapFeeResume, readEthSwapState, resumeEthSwapFeeFlow,
  runEthSwapFlow, simulateEthSwap,
  type EthSwapFeeResume, type EthSwapFlowDeps, type EthSwapReceiptState,
} from "@/lib/vela/eth-swap-flow";
import { signEthSwapFromPhrase } from "@/lib/vela/mainnet-multichain";

const NOW = 1_800_000_000_000;
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FROM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const ETH_PRICES = [{ solPerUnit: 50, atMs: NOW }, { solPerUnit: 50.5, atMs: NOW }] as const;
const LINK_PRICES = [{ solPerUnit: 0.25, atMs: NOW }, { solPerUnit: 0.2525, atMs: NOW }] as const;
const E18 = 10n ** 18n;
const asset = ethSwapAsset("eth.link")!;

const sign = (direction: "buy" | "sell", allowanceUnits = 0n) => {
  const intent: EthSwapIntent = direction === "buy"
    ? { assetId: "eth.link", direction, amountIn: 10_000_000_000_000_000n, quotedOut: 2n * E18, quoteAtMs: NOW, reviewExpiresAtMs: NOW + 5 * 60_000 }
    : { assetId: "eth.link", direction, amountIn: 2n * E18, quotedOut: 10_000_000_000_000_000n, quoteAtMs: NOW, reviewExpiresAtMs: NOW + 5 * 60_000 };
  return signEthSwapFromPhrase(PHRASE, {
    intent, nonce: 7n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 100_000_000n,
    expectedFrom: FROM, allowanceUnits,
    tokenPrices: LINK_PRICES, ethPrices: ETH_PRICES, nowMs: NOW,
  });
};

type Harness = {
  deps: EthSwapFlowDeps;
  events: string[];
  broadcasts: string[];
  persisted: { record: EthSwapFeeResume; currentHash: string }[];
  clears: () => number;
  setNow: (ms: number) => void;
};

function harness(receipts: Map<string, EthSwapReceiptState>, over: Partial<EthSwapFlowDeps> = {}): Harness {
  const events: string[] = [];
  const broadcasts: string[] = [];
  const persisted: { record: EthSwapFeeResume; currentHash: string }[] = [];
  let clears = 0;
  let now = NOW;
  const deps: EthSwapFlowDeps = {
    rpc: async (_source, method, params) => {
      assert.equal(method, "eth_sendRawTransaction");
      const raw = params[0] as string;
      broadcasts.push(raw);
      events.push(`broadcast:${raw.slice(0, 18)}`);
      return `0x${"ab".repeat(32)}`; // replaced below per-leg via hash map
    },
    readReceipt: async (hash) => receipts.get(hash) ?? "absent",
    persistLock: (record, currentHash) => {
      persisted.push({ record, currentHash });
      events.push("persist");
      return true;
    },
    clearLock: () => { clears += 1; events.push("clear"); },
    nowMs: () => now,
    pollAttempts: 2,
    pollDelayMs: 0,
    sleep: async () => {},
    ...over,
  };
  return { deps, events, broadcasts, persisted, clears: () => clears, setNow: (ms) => { now = ms; } };
}

/** Broadcast fake that answers with the leg's real hash. */
function hashAnswering(h: Harness, legs: { rawTx: string; hash: string }[]): EthSwapFlowDeps {
  return {
    ...h.deps,
    rpc: async (_source, _method, params) => {
      const raw = params[0] as string;
      h.broadcasts.push(raw);
      h.events.push("broadcast");
      const leg = legs.find((l) => l.rawTx === raw);
      assert.ok(leg, "broadcast of an unsigned/unknown leg");
      return leg.hash;
    },
  };
}

const runInput = (signed: ReturnType<typeof sign>, over = {}) => ({
  intentId: "eth-swap:eth.link:buy:test",
  from: FROM,
  assetContract: asset.contract,
  deadlineSec: signed.plan.deadlineSec,
  approve: signed.approve,
  swap: signed.swap,
  fee: signed.fee,
  simulateAfterApprove: async () => {},
  ...over,
});

describe("ETH swap flow: fee only after fill (M1)", () => {
  it("buy: persists fee record before first broadcast, fee after 0x1, then clears", async () => {
    const signed = sign("buy");
    const h = harness(new Map([[signed.swap.hash, "0x1"], [signed.fee.hash, "0x1"]]));
    const result = await runEthSwapFlow(hashAnswering(h, [signed.swap, signed.fee]), runInput(signed));
    assert.equal(result.feeHash, signed.fee.hash);
    assert.deepEqual(h.broadcasts, [signed.swap.rawTx, signed.fee.rawTx]);
    // Persist (with public fee bytes + swap hash) precedes any broadcast.
    assert.equal(h.events[0], "persist");
    assert.equal(h.persisted[0]!.record.feeRawTx, signed.fee.rawTx);
    assert.equal(h.persisted[0]!.record.swapHash, signed.swap.hash);
    assert.equal(h.persisted[0]!.record.feeHash, signed.fee.hash);
    assert.equal(h.clears(), 1);
  });

  it("swap reverts: fee never broadcasts, lock clears", async () => {
    const signed = sign("buy");
    const h = harness(new Map([[signed.swap.hash, "0x0"]]));
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.swap, signed.fee]), runInput(signed)), /reverted/);
    assert.deepEqual(h.broadcasts, [signed.swap.rawTx]);
    assert.equal(h.clears(), 1);
  });

  it("swap unconfirmed: fee held, lock + record kept for resume", async () => {
    const signed = sign("buy");
    const h = harness(new Map([[signed.swap.hash, "unknown"]]));
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.swap, signed.fee]), runInput(signed)), /still unconfirmed/);
    assert.deepEqual(h.broadcasts, [signed.swap.rawTx]);
    assert.equal(h.clears(), 0);
    assert.equal(h.persisted.at(-1)!.record.feeRawTx, signed.fee.rawTx);
  });

  it("persist failure: nothing broadcasts", async () => {
    const signed = sign("buy");
    const h = harness(new Map(), { persistLock: () => false });
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.swap, signed.fee]), runInput(signed)), /couldn't be stored/);
    assert.deepEqual(h.broadcasts, []);
  });

  it("sell: approve, simulate, swap, fee in nonce order", async () => {
    const signed = sign("sell");
    const h = harness(new Map([
      [signed.approve!.hash, "0x1"], [signed.swap.hash, "0x1"], [signed.fee.hash, "0x1"],
    ]));
    let simulated = false;
    await runEthSwapFlow(hashAnswering(h, [signed.approve!, signed.swap, signed.fee]),
      runInput(signed, { simulateAfterApprove: async () => { simulated = true; } }));
    assert.equal(simulated, true);
    assert.deepEqual(h.broadcasts, [signed.approve!.rawTx, signed.swap.rawTx, signed.fee.rawTx]);
    assert.equal(h.events[0], "persist");
  });
});

describe("ETH swap flow: deadline buffer + post-approve simulation (M4)", () => {
  it("buy inside deadline buffer: abort before swap broadcast, no fee, lock clears", async () => {
    const signed = sign("buy");
    const h = harness(new Map());
    h.setNow(signed.plan.deadlineSec * 1000 - 10_000);
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.swap, signed.fee]), runInput(signed)), /ran out of time/);
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("sell: approve lands but deadline buffer crossed: swap never broadcasts", async () => {
    const signed = sign("sell");
    const h = harness(new Map([[signed.approve!.hash, "0x1"]]));
    h.setNow(signed.plan.deadlineSec * 1000 - 30_000);
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.approve!, signed.swap, signed.fee]), runInput(signed)),
      /ran out of time after the approval landed/);
    assert.deepEqual(h.broadcasts, [signed.approve!.rawTx]);
    assert.equal(h.clears(), 1);
  });

  it("sell: post-approve simulation refusal stops the swap, fee never sent", async () => {
    const signed = sign("sell");
    const h = harness(new Map([[signed.approve!.hash, "0x1"]]));
    await assert.rejects(
      runEthSwapFlow(hashAnswering(h, [signed.approve!, signed.swap, signed.fee]),
        runInput(signed, { simulateAfterApprove: async () => { throw new Error("simulation refused it"); } })),
      /simulation refused it.*approval landed/);
    assert.deepEqual(h.broadcasts, [signed.approve!.rawTx]);
    assert.equal(h.clears(), 1);
  });
});

describe("ETH swap fee resume on reopen (M1)", () => {
  const recordOf = (signed: ReturnType<typeof sign>): EthSwapFeeResume => ({
    v: 1, intentId: "eth-swap:eth.link:buy:test", from: FROM,
    swapHash: signed.swap.hash, feeHash: signed.fee.hash,
    feeRawTx: signed.fee.rawTx, deadlineSec: signed.plan.deadlineSec,
  });

  it("swap filled while tab closed: stored fee bytes broadcast, lock clears", async () => {
    const signed = sign("buy");
    const receipts = new Map<string, EthSwapReceiptState>([
      [signed.swap.hash, "0x1"], [signed.fee.hash, "absent"],
    ]);
    const h = harness(receipts);
    const deps = hashAnswering(h, [signed.fee]);
    // Fee lands after broadcast.
    const orig = deps.rpc;
    deps.rpc = async (...args) => { const r = await orig(...args); receipts.set(signed.fee.hash, "0x1"); return r; };
    const result = await resumeEthSwapFeeFlow(deps, recordOf(signed));
    assert.equal(result.outcome, "fee-paid");
    assert.deepEqual(h.broadcasts, [signed.fee.rawTx]);
    assert.equal(h.clears(), 1);
  });

  it("fee already landed: no rebroadcast, lock clears", async () => {
    const signed = sign("buy");
    const h = harness(new Map([[signed.swap.hash, "0x1"], [signed.fee.hash, "0x1"]]));
    const result = await resumeEthSwapFeeFlow(hashAnswering(h, [signed.fee]), recordOf(signed));
    assert.equal(result.outcome, "fee-paid");
    assert.deepEqual(h.broadcasts, []);
    assert.equal(h.clears(), 1);
  });

  it("swap reverted or absent past deadline: clear, no fee; absent before deadline stays locked", async () => {
    const signed = sign("buy");
    const reverted = harness(new Map([[signed.swap.hash, "0x0"]]));
    assert.equal((await resumeEthSwapFeeFlow(hashAnswering(reverted, [signed.fee]), recordOf(signed))).outcome,
      "cleared-no-fill");
    assert.deepEqual(reverted.broadcasts, []);
    assert.equal(reverted.clears(), 1);

    const early = harness(new Map([[signed.swap.hash, "absent"]]));
    assert.equal((await resumeEthSwapFeeFlow(hashAnswering(early, [signed.fee]), recordOf(signed))).outcome,
      "pending");
    assert.equal(early.clears(), 0);

    const late = harness(new Map([[signed.swap.hash, "absent"]]));
    late.setNow(signed.plan.deadlineSec * 1000 + 121_000);
    assert.equal((await resumeEthSwapFeeFlow(hashAnswering(late, [signed.fee]), recordOf(signed))).outcome,
      "cleared-no-fill");
    assert.deepEqual(late.broadcasts, []);
    assert.equal(late.clears(), 1);
  });

  it("stored record validation: tampered bytes/hash/wallet refuse", () => {
    const signed = sign("buy");
    const record = recordOf(signed);
    assert.deepEqual(parseEthSwapFeeResume(record), record);
    assert.equal(parseEthSwapFeeResume({ ...record, feeHash: signed.swap.hash }), null);
    assert.equal(parseEthSwapFeeResume({ ...record, feeRawTx: signed.swap.rawTx }), null);
    assert.equal(parseEthSwapFeeResume({ ...record, intentId: "eth:other" }), null);
    assert.equal(parseEthSwapFeeResume({ ...record, v: 2 }), null);
    assert.equal(parseEthSwapFeeResume(null), null);
  });
});

describe("ETH swap RPC volume (M3): measured request counts", () => {
  const word = (v: bigint) => `0x${v.toString(16).padStart(64, "0")}`;
  const addrWord = (a: string) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
  const fakeRpc = (counter: { n: number }) =>
    async (_source: "primary" | "secondary", method: string, params: unknown[]) => {
      counter.n += 1;
      if (method === "eth_chainId") return "0x1";
      if (method === "eth_getTransactionCount") return "0x7";
      if (method === "eth_getBalance") return `0x${(E18 / 10n).toString(16)}`;
      if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x3b9aca00" };
      if (method === "eth_maxPriorityFeePerGas") return "0x5f5e100";
      assert.equal(method, "eth_call");
      const call = params[0] as { to: string; data: string; value?: string };
      if (call.to === UNISWAP_V3_FACTORY) return addrWord(asset.pool);
      if (call.to === asset.pool) {
        if (call.data === UNISWAP_POOL_LIQUIDITY_SELECTOR) return word(1_000_000n);
        if (call.data === "0x0dfe1681") return addrWord(WETH_CONTRACT);
        if (call.data === "0xd21220a7") return addrWord(asset.contract);
        return word(BigInt(asset.poolFee));
      }
      if (call.to === UNISWAP_SWAP_ROUTER02 && call.data.startsWith("0x5ae401dc")) {
        // Simulation multicall return: bytes[] with amountOut word.
        return `0x${[32n, 2n, 64n, 160n, 32n, 2n * E18, 0n]
          .map((v) => v.toString(16).padStart(64, "0")).join("")}`;
      }
      if (call.to === UNISWAP_SWAP_ROUTER02 || call.to === UNISWAP_QUOTER_V2) {
        if (call.data === ethSwapQuoteCalldata(asset, "buy", 10_000_000_000_000_000n)) return word(2n * E18);
        if (call.data === "0xc45a0155") return addrWord(UNISWAP_V3_FACTORY);
        return addrWord(WETH_CONTRACT);
      }
      if (call.to === asset.contract) {
        if (call.data === "0x313ce567") return word(18n);
        return word(5n * E18); // balance / allowance
      }
      throw new Error(`unexpected call ${call.to} ${call.data}`);
    };

  it("cold read 36, warm read 18, simulation 2, deferred 0 (prepare 38 cold / 20 warm, was 74)", async () => {
    const cache = new Set<string>();
    const counter = { n: 0 };
    const rpc = fakeRpc(counter);
    const cold = await readEthSwapState(rpc, cache, FROM, asset, "buy", 10_000_000_000_000_000n);
    assert.equal(counter.n, 36); // 18 dynamic + 18 identity, both endpoints
    assert.equal(cold.quotedOut, 2n * E18);

    counter.n = 0;
    await readEthSwapState(rpc, cache, FROM, asset, "buy", 10_000_000_000_000_000n);
    assert.equal(counter.n, 18); // identity cached for the session

    const signed = sign("buy");
    counter.n = 0;
    assert.equal(await simulateEthSwap(rpc, FROM, signed.plan, 0n), "checked");
    assert.equal(counter.n, 2);

    const sell = sign("sell");
    counter.n = 0;
    assert.equal(await simulateEthSwap(rpc, FROM, sell.plan, 0n), "deferred");
    assert.equal(counter.n, 0); // allowance short: no requests, copy says deferred
  });
});
