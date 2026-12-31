// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  btcSighashPreimage, bytesToHex, p2wpkhScript, p2wpkhScriptCode,
  parseBtcRawTx, validateBtcDestination, type BtcTxPlan,
} from "./btc-send.ts";
import {
  deriveMultichainAddresses, signBtcTransferFromPhrase, type BtcSendArgs,
} from "./mainnet-multichain.ts";

const PHRASE = `${"abandon ".repeat(11)}about`;
const NOW = 1_800_000_000_000;
const addresses = deriveMultichainAddresses(PHRASE);

function args(over: Partial<BtcSendArgs> = {}): BtcSendArgs {
  return {
    destination: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    amountSats: 5_000n,
    inputs: [{ txid: "11".repeat(32), vout: 1, valueSats: 50_000n, confirmed: true }],
    feeSats: 1_410n, // 141 vB (1 in, 2 out, 22-byte dest) at 10 sat/vB
    changeSats: 43_590n,
    feeRateSatVb: 10,
    expectedFrom: addresses.btc,
    expectedChange: addresses.btcChange,
    prices: [{ solPerUnit: 800, atMs: NOW }, { solPerUnit: 800, atMs: NOW }],
    nowMs: NOW,
    expiresAtMs: NOW + 60_000,
    ...over,
  };
}

describe("btc signer", () => {
  it("BIP84 abandon vector: receive bc1qcr8… and distinct change", () => {
    assert.equal(addresses.btc, "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
    assert.match(addresses.btcChange, /^bc1q/);
    assert.notEqual(addresses.btcChange, addresses.btc);
  });
  it("signs BIP143 SIGHASH_ALL; witness verifies against own pubkey", () => {
    const signed = signBtcTransferFromPhrase(PHRASE, args());
    assert.equal(signed.from, addresses.btc);
    assert.equal(signed.change, addresses.btcChange);
    assert.match(signed.txid, /^[0-9a-f]{64}$/);
    const raw = Uint8Array.from(Buffer.from(signed.rawTx, "hex"));
    const parsed = parseBtcRawTx(raw);
    assert.ok(parsed);
    assert.equal(parsed.outputs.length, 2);
    assert.equal(parsed.outputs[0]!.valueSats, 5_000n);
    assert.equal(parsed.outputs[1]!.valueSats, 43_590n);
    assert.equal(bytesToHex(parsed.outputs[1]!.script), bytesToHex(p2wpkhScript(addresses.btcChange)!));
    // Independently verify the ECDSA signature over the BIP143 digest.
    const dest = validateBtcDestination(args().destination);
    assert.ok(dest.ok);
    const plan: BtcTxPlan = {
      inputs: args().inputs,
      outputs: [
        { valueSats: 5_000n, script: dest.value.script },
        { valueSats: 43_590n, script: p2wpkhScript(addresses.btcChange)! },
      ],
    };
    const digest = sha256(sha256(btcSighashPreimage(plan, 0, p2wpkhScriptCode(p2wpkhScript(addresses.btc)!))));
    const [sig, pub] = parsed.witnesses[0]!;
    assert.equal(sig[sig.length - 1], 0x01);
    assert.equal(secp256k1.verify(sig.subarray(0, -1), digest, pub, { prehash: false, format: "der" }), true);
    // Deterministic RFC6979: same intent signs byte-identical.
    assert.equal(signBtcTransferFromPhrase(PHRASE, args()).rawTx, signed.rawTx);
  });
  it("refuses cap+1, stale price, self, wrong sender, mutated fee/inputs, unconfirmed", () => {
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ amountSats: 200_001n, changeSats: 0n, feeSats: 1_410n, inputs: [{ txid: "11".repeat(32), vout: 1, valueSats: 201_411n, confirmed: true }] })), /cap|value/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ prices: [{ solPerUnit: 800, atMs: NOW - 121_000 }, { solPerUnit: 800, atMs: NOW }] })), /stale/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ destination: addresses.btc })), /own/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ destination: addresses.btcChange })), /own/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ expectedFrom: addresses.btcChange })), /isn't the Bitcoin sender/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ feeSats: 2_410n, changeSats: 42_590n })), /changed since review/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ inputs: [{ txid: "11".repeat(32), vout: 1, valueSats: 50_000n, confirmed: false }] })), /changed since review/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ expiresAtMs: NOW - 1 })), /expired/i);
    assert.throws(() => signBtcTransferFromPhrase(PHRASE, args({ destination: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" })), /testnet/i);
  });
});
