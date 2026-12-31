// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BTC_SEND_CAP_SATS, bytesToHex, checkBtcRawTx, checkBtcSendCap, formatBtc,
  parseBtc, parsePlainBtcRawTx, selectBtcUtxos, serializeBtcTx, sha256Bytes,
  validateBtcDestination, type BtcTxPlan, type BtcUtxo,
} from "./btc-send.ts";
import { sendCapRow } from "./send-contract.ts";

const NOW = 1_800_000_000_000;
const prices = (solPerUnit: number, atMs = NOW) =>
  [{ solPerUnit, atMs }, { solPerUnit, atMs }] as const;
const utxo = (n: number, valueSats: bigint, confirmed = true): BtcUtxo => ({
  txid: n.toString(16).padStart(64, "0"), vout: 0, valueSats, confirmed,
});

describe("btc-send codecs", () => {
  it("sha256 vector", () => {
    assert.equal(bytesToHex(sha256Bytes(new TextEncoder().encode("abc"))),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("accepts BIP173/BIP350/base58 mainnet destinations with exact scripts", () => {
    const wpkh = validateBtcDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    assert.equal(wpkh.ok && wpkh.value.kind, "p2wpkh");
    assert.equal(wpkh.ok && bytesToHex(wpkh.value.script),
      "0014751e76e8199196d454941c45d1b3a323f1433bd6");
    const tr = validateBtcDestination("bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr");
    assert.equal(tr.ok && tr.value.kind, "p2tr");
    const pkh = validateBtcDestination("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa");
    assert.equal(pkh.ok && pkh.value.kind, "p2pkh");
    const sh = validateBtcDestination("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy");
    assert.equal(sh.ok && sh.value.kind, "p2sh");
  });
  it("refuses testnet, bad checksum, mixed case, self and change", () => {
    assert.equal(validateBtcDestination("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty").ok, false);
    assert.equal(validateBtcDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5").ok, false);
    assert.equal(validateBtcDestination("bc1Qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4").ok, false);
    assert.equal(validateBtcDestination("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb").ok, false);
    const own = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
    assert.equal(validateBtcDestination(own, { from: own }).ok, false);
    assert.equal(validateBtcDestination(own, { change: own }).ok, false);
    assert.equal(validateBtcDestination("0x1111111111111111111111111111111111111111").ok, false);
  });
  it("parse/format sats exactly", () => {
    assert.equal(parseBtc("0.00005"), 5_000n);
    assert.equal(parseBtc("0.002"), BTC_SEND_CAP_SATS);
    assert.equal(parseBtc("0.000000001"), null);
    assert.equal(parseBtc("-1"), null);
    assert.equal(formatBtc(5_000n), "0.00005");
    assert.equal(formatBtc(200_000n), "0.002");
  });
});

describe("btc-send selection + cap", () => {
  it("registry row enabled and mirrors signer cap", () => {
    const row = sendCapRow("bitcoin.native");
    assert.equal(row?.enabled, true);
    assert.equal(row?.unitCeiling, BTC_SEND_CAP_SATS);
    assert.equal(row?.valueCapSol, 1);
  });
  it("deterministic largest-first, confirmed >1000 sats only", () => {
    const pool = [utxo(3, 600n), utxo(2, 50_000n), utxo(1, 50_000n), utxo(4, 900_000n, false)];
    const r = selectBtcUtxos(pool, 5_000n, 22, 10);
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.deepEqual(r.value.inputs.map((u) => u.txid), [utxo(1, 0n).txid]);
      assert.ok(r.value.changeSats >= 546n);
      assert.equal(r.value.totalInSats, 5_000n + r.value.feeSats + r.value.changeSats);
    }
  });
  it("sub-dust remainder folds into exact fee, no change output", () => {
    // 1 input, dest 22-byte script, no change vsize 110; at 10 sat/vB fee 1100.
    const r = selectBtcUtxos([utxo(1, 6_300n)], 5_000n, 22, 10);
    assert.equal(r.ok, true);
    if (r.ok) { assert.equal(r.value.changeSats, 0n); assert.equal(r.value.feeSats, 1_300n); }
  });
  it("refuses fee rate above ceiling and insufficient confirmed balance", () => {
    assert.equal(selectBtcUtxos([utxo(1, 900_000n)], 5_000n, 22, 151).ok, false);
    assert.equal(selectBtcUtxos([utxo(1, 900_000n, false)], 5_000n, 22, 10).ok, false);
    assert.equal(selectBtcUtxos([utxo(1, 1_000n)], 5_000n, 22, 10).ok, false);
  });
  it("dual cap: unit, dust, fee, value, stale/divergent/unpriced", () => {
    const base = { amountSats: 5_000n, feeSats: 1_100n, feeRateSatVb: 10, prices: prices(800), nowMs: NOW };
    assert.equal(checkBtcSendCap(base).ok, true); // 6100 sats * 800 = 0.0488 SOL
    assert.equal(checkBtcSendCap({ ...base, amountSats: 200_001n }).ok, false);
    assert.equal(checkBtcSendCap({ ...base, amountSats: 545n }).ok, false);
    assert.equal(checkBtcSendCap({ ...base, feeSats: 20_001n }).ok, false);
    assert.equal(checkBtcSendCap({ ...base, amountSats: 200_000n }).ok, false); // value > 1 SOL
    assert.equal(checkBtcSendCap({ ...base, prices: prices(800, NOW - 121_000) }).ok, false);
    assert.equal(checkBtcSendCap({ ...base, prices: [null, null] }).ok, false);
    assert.equal(checkBtcSendCap({ ...base, prices: [{ solPerUnit: 800, atMs: NOW }, { solPerUnit: 900, atMs: NOW }] }).ok, false);
  });
});

describe("btc-send tx decode-check", () => {
  const dest = validateBtcDestination("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
  const plan: BtcTxPlan = {
    inputs: [utxo(1, 50_000n)],
    outputs: [
      { valueSats: 5_000n, script: dest.ok ? dest.value.script : new Uint8Array() },
      { valueSats: 43_900n, script: dest.ok ? dest.value.script : new Uint8Array() },
    ],
  };
  const sig = new Uint8Array(71).fill(0x30); sig[70] = 0x01;
  const pub = new Uint8Array(33).fill(0x02);
  it("round-trips and relay guard accepts exact shape", () => {
    const raw = serializeBtcTx(plan, [[sig, pub]]);
    checkBtcRawTx(raw, plan);
    assert.ok(parsePlainBtcRawTx(bytesToHex(raw)));
  });
  it("tampered output, extra leg shape and over-cap relay refuse", () => {
    const raw = serializeBtcTx(plan, [[sig, pub]]);
    const tampered = new Uint8Array(raw);
    tampered[tampered.length - 120] ^= 0xff;
    assert.throws(() => checkBtcRawTx(tampered, plan));
    const over: BtcTxPlan = { inputs: plan.inputs, outputs: [{ valueSats: 200_001n, script: plan.outputs[0]!.script }] };
    assert.equal(parsePlainBtcRawTx(bytesToHex(serializeBtcTx(over, [[sig, pub]]))), null);
    const sighashNone = new Uint8Array(sig); sighashNone[70] = 0x02;
    assert.equal(parsePlainBtcRawTx(bytesToHex(serializeBtcTx(plan, [[sighashNone, pub]]))), null);
  });
});
