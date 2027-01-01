// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import {
  BTC_CLAIM_CONFIRMATION_COPY, BTC_CLAIM_EXPIRY_COPY, BTC_CLAIM_RACE_COPY,
  btcClaimExpiryMs, decodeBtcClaimFragment, encodeBtcClaimFragment, isBtcClaimKey,
} from "@/lib/vela/btc-claim-link";
import {
  BTC_CLAIM_CAP_SATS, BTC_CLAIM_MIN_SATS, BTC_CLAIM_PRESETS_SATS,
  BTC_CLAIM_RESERVE_MAX_SATS, BTC_CLAIM_VALUE_CAP_SOL, BTC_DUST_SATS,
  btcClaimReserveSats, btcTxVsize, bytesToHex, checkBtcClaimFund,
  parseBtcClaimFundingRawTx, parseBtcClaimSweepRawTx, parsePlainBtcRawTx,
  planBtcClaimFunding, planBtcClaimSweep, serializeBtcTx,
  validateBtcDestination, type BtcClaimFundIntent, type BtcTxPlan, type BtcUtxo,
} from "@/lib/vela/btc-send";
import { decodeBnbClaimFragment } from "@/lib/vela/bnb-claim-link";
import { decodeClaimFragment } from "@/lib/vela/claim-link";
import { decodeEthClaimFragment } from "@/lib/vela/eth-claim-link";
import { decodeTonClaimFragment } from "@/lib/vela/ton-address-codec";

const NOW = 1_800_000_000_000;
const PRICES = [{ solPerUnit: 800, atMs: NOW }, { solPerUnit: 810, atMs: NOW }] as const;
const addressOf = (keyByte: number): string => {
  const key = new Uint8Array(32); key[31] = keyByte;
  const h160 = ripemd160(sha256(secp256k1.getPublicKey(key, true)));
  return bech32.encode("bc", [0, ...bech32.toWords(h160)]);
};
const ENVELOPE = addressOf(1);
const SENDER = addressOf(2);
const CHANGE = addressOf(3);
const utxo = (n: number, valueSats: bigint, confirmed = true): BtcUtxo => ({
  txid: n.toString(16).padStart(64, "0"), vout: 0, valueSats, confirmed,
});
const intent = (over: Partial<BtcClaimFundIntent> = {}): BtcClaimFundIntent => ({
  envelopeAddress: ENVELOPE, amountSats: 25_000n, reviewExpiresAtMs: NOW + 60_000, ...over,
});
const fund = (over: Partial<Parameters<typeof checkBtcClaimFund>[0]> = {}) => checkBtcClaimFund({
  intent: intent(), senderAddress: SENDER, changeAddress: CHANGE,
  minerFeeSats: 1_410n, feeRateSatVb: 10, prices: PRICES, nowMs: NOW, ...over,
});

describe("BTC claim PR1 fragment codec", () => {
  it("BIP173 envelope vector: key 1 derives the canonical bc1q", () => {
    assert.equal(ENVELOPE, "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
  });

  it("fragment round-trips x1m and refuses every other chain prefix", () => {
    const key = new Uint8Array(32).fill(7);
    const fragment = encodeBtcClaimFragment(key);
    assert.match(fragment, /^x1m[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(decodeBtcClaimFragment(fragment), key);
    assert.deepEqual(decodeBtcClaimFragment(`#${fragment}`), key);
    // Cross-refusal both ways: c1m/e1m/b1m/t1m/t1t never open BTC,
    // and an x1m fragment never opens Solana/ETH/BNB/TON. t1m is the
    // TON prefix — the assessment's t1m-for-BTC would have collided.
    for (const prefix of ["c1m", "c1d", "e1m", "b1m", "t1m", "t1t", "x1t", "x1d"])
      assert.equal(decodeBtcClaimFragment(fragment.replace("x1m", prefix)), null, prefix);
    assert.equal(decodeClaimFragment(fragment), null);
    assert.equal(decodeEthClaimFragment(fragment), null);
    assert.equal(decodeBnbClaimFragment(fragment), null);
    assert.equal(decodeTonClaimFragment(fragment), null);
    assert.equal(decodeTonClaimFragment(fragment.replace("x1m", "t1m"))?.network, "mainnet");
    assert.equal(decodeBtcClaimFragment("x1m"), null);
    assert.equal(decodeBtcClaimFragment(`${fragment}=`), null);
    assert.equal(decodeBtcClaimFragment(`${fragment}A`), null);
    assert.equal(decodeBtcClaimFragment(null), null);
    assert.equal(decodeBtcClaimFragment(undefined), null);
    assert.equal(isBtcClaimKey(new Uint8Array(32)), false);
    assert.throws(() => encodeBtcClaimFragment(new Uint8Array(32)));
    assert.throws(() => encodeBtcClaimFragment(new Uint8Array(31).fill(1)));
    const order = new Uint8Array(32).fill(0xff);
    assert.equal(isBtcClaimKey(order), false);
  });

  it("expiry reminder + confirmation + race copy stay honest", () => {
    assert.equal(btcClaimExpiryMs(NOW, 7), NOW + 7 * 24 * 60 * 60 * 1000);
    assert.equal(btcClaimExpiryMs(NOW, 2), null);
    assert.match(BTC_CLAIM_EXPIRY_COPY, /never returns by itself/);
    assert.match(BTC_CLAIM_CONFIRMATION_COPY, /waiting for Bitcoin confirmation/);
    assert.match(BTC_CLAIM_RACE_COPY, /first one to confirm lands/);
  });
});

describe("BTC claim PR1 reserve + fund caps", () => {
  it("reserve = rate x 130 vB x 1.5, capped 5,000 sats, rate ceiling bound", () => {
    assert.equal(btcClaimReserveSats(10), 1_950n);
    assert.equal(btcClaimReserveSats(1), 195n);
    assert.equal(btcClaimReserveSats(25), 4_875n);
    assert.equal(btcClaimReserveSats(26), BTC_CLAIM_RESERVE_MAX_SATS);
    assert.equal(btcClaimReserveSats(150), BTC_CLAIM_RESERVE_MAX_SATS);
    assert.equal(btcClaimReserveSats(151), null);
    assert.equal(btcClaimReserveSats(0), null);
    assert.equal(btcClaimReserveSats(-1), null);
    assert.equal(btcClaimReserveSats(Number.NaN), null);
    assert.deepEqual([...BTC_CLAIM_PRESETS_SATS], [5_000n, 10_000n, 25_000n]);
    assert.equal(BTC_CLAIM_MIN_SATS, 5_000n);
    assert.equal(BTC_CLAIM_CAP_SATS, 200_000n);
    assert.equal(BTC_CLAIM_VALUE_CAP_SOL, 0.5);
  });

  it("funding plan binds amount+reserve+miner fee in total debit, no fee leg", () => {
    const r = fund();
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.reserveSats, 1_950n);
    assert.equal(r.value.envelopeValueSats, 26_950n);
    assert.equal(r.value.totalDebitSats, 28_360n);
    assert.ok(r.value.valueSol > 0 && r.value.valueSol <= 0.5);
    assert.equal("feeSats" in r.value, false);
  });

  it("cap bypass refuses min/unit/envelope/value/fee/price/expiry/address", () => {
    assert.equal(fund({ intent: intent({ amountSats: BTC_CLAIM_MIN_SATS - 1n }) }).ok, false);
    assert.equal(fund({ intent: intent({ amountSats: BTC_CLAIM_CAP_SATS + 1n }) }).ok, false);
    // Envelope ceiling: amount at cap + any reserve refuses.
    assert.equal(fund({ intent: intent({ amountSats: BTC_CLAIM_CAP_SATS }) }).ok, false);
    assert.equal(fund({
      intent: intent({ amountSats: 195_000n }), feeRateSatVb: 26,
      prices: [{ solPerUnit: 1, atMs: NOW }, { solPerUnit: 1, atMs: NOW }],
    }).ok, true); // 195,000 + 5,000 reserve = ceiling exactly, value tiny
    // Value cap lower-wins: 25,000 sats at 810 SOL/BTC is ~0.23 SOL ok,
    // 100,000 sats is ~0.83 SOL and refuses well under the unit cap.
    assert.equal(fund({ intent: intent({ amountSats: 100_000n }) }).ok, false);
    assert.equal(fund({ minerFeeSats: 20_001n }).ok, false);
    assert.equal(fund({ minerFeeSats: 0n }).ok, false);
    assert.equal(fund({ feeRateSatVb: 151 }).ok, false);
    assert.equal(fund({ prices: [null, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 800, atMs: NOW - 120_001 }, PRICES[1]] }).ok, false);
    assert.equal(fund({ prices: [{ solPerUnit: 800, atMs: NOW }, { solPerUnit: 900, atMs: NOW }] }).ok, false);
    assert.equal(fund({ intent: intent({ reviewExpiresAtMs: NOW }) }).ok, false);
    assert.equal(fund({ intent: intent({ reviewExpiresAtMs: NOW + 600_001 }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: SENDER }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: CHANGE }) }).ok, false);
    assert.equal(fund({ changeAddress: SENDER }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" }) }).ok, false);
    assert.equal(fund({ intent: intent({ envelopeAddress: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" }) }).ok, false);
    assert.equal(fund({ senderAddress: "0x1111111111111111111111111111111111111111" }).ok, false);
  });

  it("funding plan selects confirmed UTXOs, outputs envelope + change only", () => {
    const r = planBtcClaimFunding({
      intent: intent(), senderAddress: SENDER, changeAddress: CHANGE,
      utxos: [utxo(1, 900_000n, false), utxo(2, 100_000n), utxo(3, 600n)],
      feeRateSatVb: 10, prices: PRICES, nowMs: NOW,
    });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.value.selection.inputs.map((u) => u.txid), [utxo(2, 0n).txid]);
    assert.equal(r.value.outputs.length, 2);
    assert.equal(r.value.outputs[0]!.valueSats, 26_950n);
    assert.equal(r.value.outputs[1]!.valueSats, r.value.selection.changeSats);
    assert.equal(
      r.value.selection.totalInSats,
      r.value.envelopeValueSats + r.value.minerFeeSats + r.value.selection.changeSats);
    // Insufficient confirmed balance refuses; unconfirmed never funds.
    assert.equal(planBtcClaimFunding({
      intent: intent(), senderAddress: SENDER, changeAddress: CHANGE,
      utxos: [utxo(1, 900_000n, false)], feeRateSatVb: 10, prices: PRICES, nowMs: NOW,
    }).ok, false);
  });
});

describe("BTC claim PR1 sweep planner", () => {
  const sweep = (over: Partial<Parameters<typeof planBtcClaimSweep>[0]> = {}) => planBtcClaimSweep({
    envelopeAddress: ENVELOPE, destination: SENDER,
    utxos: [utxo(1, 26_950n)], feeRateSatVb: 10, ...over,
  });

  it("1-in/1-out bc1q sweep: receiver gets amount + unused reserve - fee", () => {
    const r = sweep();
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.vsize, 110);
    assert.equal(r.value.feeSats, 1_100n);
    assert.equal(r.value.outputSats, 25_850n); // 25,000 amount + 1,950 reserve - 1,100 fee
    assert.equal(r.value.leftoverSats, 0n);
  });

  it("destination script vsize matrix: legacy/taproot cost more, exact fee", () => {
    const cases: Array<[string, string, number]> = [
      ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "p2pkh", 25],
      ["3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", "p2sh", 23],
      [SENDER, "p2wpkh", 22],
      ["bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr", "p2tr", 34],
    ];
    for (const [destination, kind, scriptLen] of cases) {
      const r = sweep({ destination });
      assert.equal(r.ok, true, kind);
      if (!r.ok) continue;
      assert.equal(r.value.destinationKind, kind);
      assert.equal(r.value.vsize, btcTxVsize(1, scriptLen, false));
      assert.equal(r.value.feeSats, BigInt(Math.ceil(r.value.vsize * 10)));
      assert.equal(r.value.outputSats, 26_950n - r.value.feeSats);
    }
  });

  it("all confirmed UTXOs sweep; dust top-up below marginal cost left behind", () => {
    const r = sweep({ utxos: [utxo(1, 26_950n), utxo(2, 5_000n), utxo(3, 600n), utxo(4, 900_000n, false)] });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    // 600-sat top-up costs ~680 sats of fee at 10 sat/vB: left, reported.
    assert.deepEqual(r.value.inputs.map((u) => u.txid), [utxo(1, 0n).txid, utxo(2, 0n).txid]);
    assert.equal(r.value.leftoverSats, 600n);
    assert.equal(r.value.unconfirmedSats, 900_000n);
    assert.equal(r.value.outputSats, r.value.totalInSats - r.value.feeSats);
  });

  it("unconfirmed-only envelope refuses as still sealing; empty refuses settled", () => {
    const sealing = sweep({ utxos: [utxo(1, 26_950n, false)] });
    assert.equal(sealing.ok, false);
    if (!sealing.ok) assert.match(sealing.reason, /waiting for Bitcoin confirmation/);
    const empty = sweep({ utxos: [] });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.match(empty.reason, /already be claimed or taken back/);
  });

  it("fee spike exhausting the envelope refuses with top-up copy; dust output refuses", () => {
    const spiked = sweep({ feeRateSatVb: 150, utxos: [utxo(1, 6_950n)] });
    assert.equal(spiked.ok, false); // fee 16,500 > envelope
    if (!spiked.ok) assert.match(spiked.reason, /top up the envelope/);
    assert.equal(sweep({ feeRateSatVb: 151 }).ok, false);
    const dust = sweep({ utxos: [utxo(1, 1_600n)] }); // output 500 < 546
    assert.equal(dust.ok, false);
    assert.equal(sweep({ utxos: [utxo(1, 1_100n + BTC_DUST_SATS)] }).ok, true);
  });

  it("over-cap top-up stays for a second sweep; output never exceeds ceiling", () => {
    const r = sweep({ utxos: [utxo(1, 150_000n), utxo(2, 100_000n), utxo(3, 5_000n)] });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.ok(r.value.outputSats <= BTC_CLAIM_CAP_SATS);
    assert.equal(r.value.leftoverSats, 100_000n);
    // One coin alone over the ceiling cannot sweep at all.
    assert.equal(sweep({ utxos: [utxo(1, 300_000n)] }).ok, false);
  });

  it("destination refusals: envelope itself, testnet, ETH string, junk", () => {
    assert.equal(sweep({ destination: ENVELOPE }).ok, false);
    assert.equal(sweep({ destination: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" }).ok, false);
    assert.equal(sweep({ destination: "0x1111111111111111111111111111111111111111" }).ok, false);
    assert.equal(sweep({ destination: "not-an-address" }).ok, false);
    assert.equal(sweep({ envelopeAddress: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" }).ok, false);
  });

  it("duplicate UTXO rows never double-count", () => {
    const r = sweep({ utxos: [utxo(1, 26_950n), utxo(1, 26_950n)] });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.value.totalInSats, 26_950n);
  });
});

describe("BTC claim PR1 relay shapes", () => {
  const scriptOf = (address: string) => {
    const d = validateBtcDestination(address);
    return d.ok ? d.value.script : new Uint8Array();
  };
  const sig = new Uint8Array(71).fill(0x30); sig[70] = 0x01;
  const pub = new Uint8Array(33).fill(0x02);
  const rawOf = (plan: BtcTxPlan) => bytesToHex(serializeBtcTx(plan, plan.inputs.map(() => [sig, pub] as const)));
  const fundingPlan: BtcTxPlan = {
    inputs: [utxo(1, 100_000n)],
    outputs: [
      { valueSats: 26_950n, script: scriptOf(ENVELOPE) },
      { valueSats: 71_640n, script: scriptOf(CHANGE) },
    ],
  };

  it("funding shape accepts envelope + change, and envelope alone", () => {
    assert.ok(parseBtcClaimFundingRawTx(rawOf(fundingPlan)));
    assert.ok(parseBtcClaimFundingRawTx(rawOf({ inputs: fundingPlan.inputs, outputs: [fundingPlan.outputs[0]!] })));
  });

  it("funding shape refuses third output, OP_RETURN, fee leg, change redirect, bounds", () => {
    const third: BtcTxPlan = {
      inputs: fundingPlan.inputs,
      outputs: [...fundingPlan.outputs, { valueSats: 1_000n, script: scriptOf(SENDER) }],
    };
    // Strict decoder caps outputs at 2, so a third leg cannot even parse.
    assert.equal(parseBtcClaimFundingRawTx(rawOf(third)), null);
    const opReturn: BtcTxPlan = {
      inputs: fundingPlan.inputs,
      outputs: [fundingPlan.outputs[0]!, { valueSats: 0n, script: new Uint8Array([0x6a, 0x04, 1, 2, 3, 4]) }],
    };
    assert.equal(parseBtcClaimFundingRawTx(rawOf(opReturn)), null);
    // Change redirected back into the envelope script = hidden second seal.
    const redirect: BtcTxPlan = {
      inputs: fundingPlan.inputs,
      outputs: [fundingPlan.outputs[0]!, { valueSats: 71_640n, script: scriptOf(ENVELOPE) }],
    };
    assert.equal(parseBtcClaimFundingRawTx(rawOf(redirect)), null);
    // Non-P2WPKH envelope (legacy) refuses: envelope is bc1q only.
    const legacy: BtcTxPlan = {
      inputs: fundingPlan.inputs,
      outputs: [{ valueSats: 26_950n, script: scriptOf("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa") }],
    };
    assert.equal(parseBtcClaimFundingRawTx(rawOf(legacy)), null);
    for (const valueSats of [BTC_CLAIM_MIN_SATS - 1n, BTC_CLAIM_CAP_SATS + 1n]) {
      const bounded: BtcTxPlan = { inputs: fundingPlan.inputs, outputs: [{ valueSats, script: scriptOf(ENVELOPE) }] };
      assert.equal(parseBtcClaimFundingRawTx(rawOf(bounded)), null);
    }
    const dustChange: BtcTxPlan = {
      inputs: fundingPlan.inputs,
      outputs: [fundingPlan.outputs[0]!, { valueSats: BTC_DUST_SATS - 1n, script: scriptOf(CHANGE) }],
    };
    assert.equal(parseBtcClaimFundingRawTx(rawOf(dustChange)), null);
    const dupInputs: BtcTxPlan = { inputs: [utxo(1, 100_000n), utxo(1, 100_000n)], outputs: fundingPlan.outputs };
    assert.equal(parseBtcClaimFundingRawTx(rawOf(dupInputs)), null);
    assert.equal(parseBtcClaimFundingRawTx("zz"), null);
    assert.equal(parseBtcClaimFundingRawTx(null), null);
    assert.equal(parseBtcClaimFundingRawTx(rawOf(fundingPlan).toUpperCase()), null);
  });

  it("sweep shape accepts one destination output of any script kind", () => {
    for (const destination of [SENDER, "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
      "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr"]) {
      const plan: BtcTxPlan = {
        inputs: [utxo(1, 26_950n)],
        outputs: [{ valueSats: 25_850n, script: scriptOf(destination) }],
      };
      assert.ok(parseBtcClaimSweepRawTx(rawOf(plan)), destination);
    }
  });

  it("sweep shape refuses second output, OP_RETURN, unknown script, bounds, dup inputs", () => {
    const twoOut: BtcTxPlan = {
      inputs: [utxo(1, 26_950n)],
      outputs: [
        { valueSats: 25_000n, script: scriptOf(SENDER) },
        { valueSats: 850n, script: scriptOf(CHANGE) },
      ],
    };
    assert.equal(parseBtcClaimSweepRawTx(rawOf(twoOut)), null);
    const opReturn: BtcTxPlan = {
      inputs: [utxo(1, 26_950n)],
      outputs: [{ valueSats: 25_850n, script: new Uint8Array([0x6a, 0x04, 1, 2, 3, 4]) }],
    };
    assert.equal(parseBtcClaimSweepRawTx(rawOf(opReturn)), null);
    const unknownScript: BtcTxPlan = {
      inputs: [utxo(1, 26_950n)],
      outputs: [{ valueSats: 25_850n, script: new Uint8Array([0x51, 0x14, ...new Uint8Array(20).fill(9)]) }],
    };
    assert.equal(parseBtcClaimSweepRawTx(rawOf(unknownScript)), null);
    for (const valueSats of [BTC_DUST_SATS - 1n, BTC_CLAIM_CAP_SATS + 1n]) {
      const bounded: BtcTxPlan = { inputs: [utxo(1, 26_950n)], outputs: [{ valueSats, script: scriptOf(SENDER) }] };
      assert.equal(parseBtcClaimSweepRawTx(rawOf(bounded)), null);
    }
    const dupInputs: BtcTxPlan = {
      inputs: [utxo(1, 26_950n), utxo(1, 26_950n)],
      outputs: [{ valueSats: 25_850n, script: scriptOf(SENDER) }],
    };
    assert.equal(parseBtcClaimSweepRawTx(rawOf(dupInputs)), null);
  });

  it("plain-send relay guard untouched: still accepts plain shape, caps at 0.002", () => {
    assert.ok(parsePlainBtcRawTx(rawOf(fundingPlan)));
    const over: BtcTxPlan = { inputs: fundingPlan.inputs, outputs: [{ valueSats: 200_001n, script: scriptOf(SENDER) }] };
    assert.equal(parsePlainBtcRawTx(rawOf(over)), null);
  });
});
