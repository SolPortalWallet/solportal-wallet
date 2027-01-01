// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import {
  encodeBtcClaimBackupCode, isBnbClaimBackupCodeTextForBtc,
  isEthClaimBackupCodeTextForBtc, isSolanaClaimBackupCodeTextForBtc,
  parseBtcClaimBackupCode, type BtcClaimBackupCode,
} from "@/lib/vela/btc-claim-backup-code";
import { parseBnbClaimBackupCode } from "@/lib/vela/bnb-claim-backup-code";
import { parseClaimBackupCode } from "@/lib/vela/claim-backup-code";
import { parseEthClaimBackupCode } from "@/lib/vela/eth-claim-backup-code";

const NOW = 1_800_000_000_000;
const addressOf = (keyByte: number): string => {
  const key = new Uint8Array(32); key[31] = keyByte;
  const h160 = ripemd160(sha256(secp256k1.getPublicKey(key, true)));
  return bech32.encode("bc", [0, ...bech32.toWords(h160)]);
};
const KEY = (() => { const k = new Uint8Array(32); k[31] = 1; return k; })();
const CODE_INPUT: BtcClaimBackupCode = {
  privateKey: KEY,
  envelopeAddress: addressOf(1), // BIP173 bc1qw508…f3t4
  senderAddress: addressOf(2),
  amountSats: 25_000n,
  expiresAt: NOW + 7 * 24 * 60 * 60 * 1000,
};

describe("BTC claim SPT1 take-back code", () => {
  it("round-trips exact key/envelope/sender/amount/expiry, 144 body chars", () => {
    assert.equal(CODE_INPUT.envelopeAddress, "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4");
    const code = encodeBtcClaimBackupCode(CODE_INPUT);
    assert.match(code, /^SPT1(-[0-9A-HJKMNP-TV-Z]{4}){36}$/);
    const parsed = parseBtcClaimBackupCode(code, NOW);
    assert.ok(parsed);
    assert.deepEqual(parsed.privateKey, KEY);
    assert.equal(parsed.envelopeAddress, CODE_INPUT.envelopeAddress);
    assert.equal(parsed.senderAddress, CODE_INPUT.senderAddress);
    assert.equal(parsed.amountSats, 25_000n);
    assert.equal(parsed.expiresAt, Math.floor(CODE_INPUT.expiresAt / 1000) * 1000);
    // Hand-copied spellings: lowercase, no separators, O->0 / I,L->1 aliases.
    assert.ok(parseBtcClaimBackupCode(code.toLowerCase().replace(/-/g, " "), NOW));
    assert.ok(parseBtcClaimBackupCode(code.replace("SPT1", "SPTI"), NOW));
  });

  it("cross-refuses SPB1/SPE1/SPN1 both ways, detectors name the wrong tab", () => {
    const code = encodeBtcClaimBackupCode(CODE_INPUT);
    for (const prefix of ["SPB1", "SPE1", "SPN1", "SPT2"])
      assert.equal(parseBtcClaimBackupCode(code.replace("SPT1", prefix), NOW), null, prefix);
    assert.equal(parseClaimBackupCode(code), null);
    assert.equal(parseEthClaimBackupCode(code, NOW), null);
    assert.equal(parseBnbClaimBackupCode(code, NOW), null);
    assert.equal(isSolanaClaimBackupCodeTextForBtc("SPB1-AAAA"), true);
    assert.equal(isEthClaimBackupCodeTextForBtc("SPE1-AAAA"), true);
    assert.equal(isBnbClaimBackupCodeTextForBtc("SPN1-AAAA"), true);
    assert.equal(isSolanaClaimBackupCodeTextForBtc(code), false);
    assert.equal(isEthClaimBackupCodeTextForBtc(code), false);
    assert.equal(isBnbClaimBackupCodeTextForBtc(code), false);
  });

  it("tampered, truncated, padded and junk codes refuse", () => {
    const code = encodeBtcClaimBackupCode(CODE_INPUT);
    const compact = code.replace(/-/g, "");
    const flipAt = 20;
    const flipped = compact.slice(0, flipAt) +
      (compact[flipAt] === "0" ? "1" : "0") + compact.slice(flipAt + 1);
    assert.equal(parseBtcClaimBackupCode(flipped, NOW), null);
    assert.equal(parseBtcClaimBackupCode(compact.slice(0, -1), NOW), null);
    assert.equal(parseBtcClaimBackupCode(`${compact}0`, NOW), null);
    assert.equal(parseBtcClaimBackupCode("", NOW), null);
    assert.equal(parseBtcClaimBackupCode(null, NOW), null);
    assert.equal(parseBtcClaimBackupCode("SPT1-" + "U".repeat(144), NOW), null); // U not Crockford
  });

  it("encode throws on key/envelope mismatch, bounds, sender==envelope, junk address", () => {
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, envelopeAddress: addressOf(3) }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, senderAddress: CODE_INPUT.envelopeAddress }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, amountSats: 4_999n }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, amountSats: 200_001n }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, senderAddress: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, senderAddress: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" }));
    assert.throws(() => encodeBtcClaimBackupCode({ ...CODE_INPUT, privateKey: new Uint8Array(32) }));
  });

  it("expiry sanity: far-future refuses at parse, past expiry still restores", () => {
    const far = encodeBtcClaimBackupCode({ ...CODE_INPUT, expiresAt: NOW + 500 * 24 * 60 * 60 * 1000 });
    assert.equal(parseBtcClaimBackupCode(far, NOW), null);
    const past = encodeBtcClaimBackupCode({ ...CODE_INPUT, expiresAt: NOW - 24 * 60 * 60 * 1000 });
    assert.ok(parseBtcClaimBackupCode(past, NOW));
  });
});
