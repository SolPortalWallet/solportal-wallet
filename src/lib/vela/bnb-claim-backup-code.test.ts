// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB take-back backup code (SPN1): round-trip binds key + envelope +
 * sender + amount + expiry; every tamper, typo, truncation, extra-data,
 * mismatch and cross-chain (SPB1/SPN1) shape fails closed to null.
 * Fixture keys are fixed low-entropy patterns built at runtime — no
 * real code or secret ever appears in this file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { encodeBnbClaimFragment } from "./bnb-claim-link.ts";
import {
  encodeBnbClaimBackupCode, bnbClaimBackupCodeFromFragment, isEthClaimBackupCodeText, isSolanaClaimBackupCodeText,
  parseBnbClaimBackupCode, restoredBnbClaimRecord, type BnbClaimBackupCode,
} from "./bnb-claim-backup-code.ts";
import { encodeClaimBackupCode, isBnbClaimBackupCodeText, parseClaimBackupCode } from "./claim-backup-code.ts";
import { encodeEthClaimBackupCode, isBnbClaimBackupCodeText as isBnbCodeInEthModule, parseEthClaimBackupCode } from "./eth-claim-backup-code.ts";
import { claimKeypair } from "./claim-link.ts";
import { addBnbClaimRecordsBatch, readBnbClaimState, validBnbClaimRecord } from "./bnb-claim-store.ts";

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
const keyOf = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => (first + i * 7) & 0xff);
const envelopeOf = (key: Uint8Array) =>
  `0x${[...keccak_256(secp256k1.getPublicKey(key, false).subarray(1)).subarray(12)]
    .map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const SENDER = "0x1111111111111111111111111111111111111111";
const fixture = (over: Partial<BnbClaimBackupCode> = {}): BnbClaimBackupCode => {
  const privateKey = keyOf(3);
  return {
    privateKey, envelopeAddress: envelopeOf(privateKey), senderAddress: SENDER,
    amountWei: 1_000_000_000_000_000n, expiresAt: NOW + 7 * 24 * 60 * 60 * 1000, ...over,
  };
};

/** Crafts a body with a valid checksum over arbitrary payload bytes (adversarial fixtures). */
function craft(payload: Uint8Array): string {
  const domain = new TextEncoder().encode("solportal.bnb-claim-backup-code.v1");
  const input = new Uint8Array(domain.length + payload.length);
  input.set(domain);
  input.set(payload, domain.length);
  const body = new Uint8Array(payload.length + 4);
  body.set(payload);
  body.set(sha256(input).slice(0, 4), payload.length);
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of body) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(acc >>> bits) & 31];
    }
  }
  return `SPN1-${out.replace(/(.{4})(?=.)/g, "$1-")}`;
}

function payloadFor(over: Partial<BnbClaimBackupCode> & { version?: number; chain?: number } = {}): Uint8Array {
  const f = fixture(over);
  const payload = new Uint8Array(86);
  payload[0] = over.version ?? 1;
  payload[1] = over.chain ?? 56;
  payload.set(f.privateKey, 2);
  const hex = (a: string) => Uint8Array.from({ length: 20 }, (_, i) => parseInt(a.slice(2 + i * 2, 4 + i * 2), 16));
  payload.set(hex(f.envelopeAddress), 34);
  payload.set(hex(f.senderAddress), 54);
  let amount = f.amountWei;
  for (let i = 81; i >= 74; i--) { payload[i] = Number(amount & 0xffn); amount >>= 8n; }
  const expiry = Math.floor(f.expiresAt / 1000);
  payload[82] = (expiry >>> 24) & 0xff;
  payload[83] = (expiry >>> 16) & 0xff;
  payload[84] = (expiry >>> 8) & 0xff;
  payload[85] = expiry & 0xff;
  return payload;
}

test("round-trips key, envelope, sender, amount and expiry, grouped", () => {
  const code = encodeBnbClaimBackupCode(fixture());
  assert.match(code, /^SPN1(-[0-9A-HJKMNP-TV-Z]{4}){36}$/, "SPN1 prefix, 36 groups of four");
  const parsed = parseBnbClaimBackupCode(code, NOW);
  assert.ok(parsed);
  assert.deepEqual(parsed.privateKey, fixture().privateKey);
  assert.equal(parsed.envelopeAddress, fixture().envelopeAddress);
  assert.equal(parsed.senderAddress, SENDER);
  assert.equal(parsed.amountWei, 1_000_000_000_000_000n);
  assert.equal(parsed.expiresAt, fixture().expiresAt);
  // Hand-copied shapes still read: lowercase, spaces, no dashes, O/I/L aliases.
  assert.ok(parseBnbClaimBackupCode(code.toLowerCase(), NOW));
  assert.ok(parseBnbClaimBackupCode(code.replaceAll("-", " "), NOW));
  assert.ok(parseBnbClaimBackupCode(code.replaceAll("-", ""), NOW));
  assert.ok(parseBnbClaimBackupCode(code.replaceAll("0", "O").replaceAll("1", "I"), NOW));
});

test("any single-character tamper fails closed", () => {
  const code = encodeBnbClaimBackupCode(fixture());
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const at of [5, 9, 40, 90, 140, code.length - 1]) {
    const ch = code[at]!;
    const swapped = alphabet[(alphabet.indexOf(ch) + 1) % 32]!;
    assert.equal(parseBnbClaimBackupCode(code.slice(0, at) + swapped + code.slice(at + 1), NOW), null, `tamper at ${at}`);
  }
  assert.equal(parseBnbClaimBackupCode(code.slice(0, -1), NOW), null, "truncated");
  assert.equal(parseBnbClaimBackupCode(`${code}-AAAA`, NOW), null, "extra group");
  assert.equal(parseBnbClaimBackupCode(code.replace("SPN1", "SPE2"), NOW), null, "wrong version prefix");
  assert.equal(parseBnbClaimBackupCode(`U${code.slice(1)}`, NOW), null, "bad alphabet");
  assert.equal(parseBnbClaimBackupCode("x".repeat(513), NOW), null, "oversized paste refused pre-parse");
  assert.equal(parseBnbClaimBackupCode("", NOW), null);
  assert.equal(parseBnbClaimBackupCode(null, NOW), null);
  assert.equal(parseBnbClaimBackupCode(undefined, NOW), null);
});

test("valid-checksum adversarial payloads still refuse", () => {
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ version: 2 })), NOW), null, "version");
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ chain: 1 })), NOW), null, "chain byte");
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ privateKey: new Uint8Array(32) })), NOW), null, "zero key");
  const order = Uint8Array.from(Buffer.from("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", "hex"));
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ privateKey: order })), NOW), null, "key = curve order");
  assert.equal(
    parseBnbClaimBackupCode(craft(payloadFor({ envelopeAddress: envelopeOf(keyOf(9)) })), NOW), null,
    "key does not derive the encoded envelope",
  );
  assert.equal(
    parseBnbClaimBackupCode(craft(payloadFor({ senderAddress: fixture().envelopeAddress })), NOW), null,
    "sender = envelope",
  );
  assert.equal(
    parseBnbClaimBackupCode(craft(payloadFor({ senderAddress: "0x0000000000000000000000000000000000000000" })), NOW), null,
    "zero sender",
  );
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ amountWei: 999_999_999_999_999n })), NOW), null, "below 0.001 BNB");
  assert.equal(parseBnbClaimBackupCode(craft(payloadFor({ amountWei: 200_000_000_000_000_001n })), NOW), null, "above 0.2 BNB");
  assert.ok(parseBnbClaimBackupCode(craft(payloadFor({ amountWei: 200_000_000_000_000_000n })), NOW), "cap edge ok");
  assert.equal(
    parseBnbClaimBackupCode(craft(payloadFor({ expiresAt: Date.UTC(2024, 0, 1) })), NOW), null, "expiry before 2025",
  );
  assert.equal(
    parseBnbClaimBackupCode(craft(payloadFor({ expiresAt: NOW + 401 * 24 * 60 * 60 * 1000 })), NOW), null,
    "expiry absurdly far out",
  );
  // Expired code still restores: expiry is a take-back reminder only.
  const expired = parseBnbClaimBackupCode(craft(payloadFor({ expiresAt: NOW - 24 * 60 * 60 * 1000 })), NOW);
  assert.ok(expired, "expired restores");
  assert.ok(expired.expiresAt < NOW, "shows Take back now");
});

test("cross-chain codes refuse both ways with a wrong-tab signal", () => {
  const seed = keyOf(5);
  const solCode = encodeClaimBackupCode({
    network: "mainnet", seed, claimAddress: claimKeypair(seed).publicKey.toBase58(),
  });
  const bnbCode = encodeBnbClaimBackupCode(fixture());
  const ethCode = encodeEthClaimBackupCode({ ...fixture(), amountWei: 1_000_000_000_000_000n });
  assert.equal(parseBnbClaimBackupCode(solCode, NOW), null, "SPB1 in the BNB tab");
  assert.equal(parseBnbClaimBackupCode(ethCode, NOW), null, "SPE1 in the BNB tab");
  assert.equal(parseClaimBackupCode(bnbCode), null, "SPN1 in the Solana tab");
  assert.equal(parseEthClaimBackupCode(bnbCode, NOW), null, "SPN1 in the ETH tab");
  assert.equal(isSolanaClaimBackupCodeText(solCode), true);
  assert.equal(isSolanaClaimBackupCodeText(bnbCode), false);
  assert.equal(isEthClaimBackupCodeText(ethCode), true);
  assert.equal(isEthClaimBackupCodeText(bnbCode), false);
  assert.equal(isBnbClaimBackupCodeText(bnbCode), true);
  assert.equal(isBnbClaimBackupCodeText(solCode), false);
  assert.equal(isBnbCodeInEthModule(bnbCode), true);
  assert.equal(isSolanaClaimBackupCodeText("x".repeat(600)), false, "oversized is not a code signal");
});

test("encode refuses programmer errors instead of minting a dead code", () => {
  assert.throws(() => encodeBnbClaimBackupCode(fixture({ envelopeAddress: envelopeOf(keyOf(9)) })));
  assert.throws(() => encodeBnbClaimBackupCode(fixture({ senderAddress: fixture().envelopeAddress })));
  assert.throws(() => encodeBnbClaimBackupCode(fixture({ amountWei: 1n })));
  assert.throws(() => encodeBnbClaimBackupCode(fixture({ privateKey: new Uint8Array(32) })));
  assert.throws(() => encodeBnbClaimBackupCode(fixture({ senderAddress: "not-an-address" })));
});

test("fragment helper binds the saved record; restored record is store-valid", () => {
  const f = fixture();
  const fragment = encodeBnbClaimFragment(f.privateKey);
  const record = { id: f.envelopeAddress, senderAddress: SENDER, amountWei: f.amountWei.toString(), expiresAt: f.expiresAt };
  const code = bnbClaimBackupCodeFromFragment(fragment, record);
  assert.ok(code);
  assert.equal(parseBnbClaimBackupCode(code, NOW)?.envelopeAddress, f.envelopeAddress);
  assert.equal(bnbClaimBackupCodeFromFragment(fragment, { ...record, id: envelopeOf(keyOf(9)) }), null);
  assert.equal(bnbClaimBackupCodeFromFragment("e1m-not-a-key", record), null);
  assert.equal(bnbClaimBackupCodeFromFragment(`c1m${fragment.slice(3)}`, record), null, "Solana fragment refused");

  const parsed = parseBnbClaimBackupCode(code, NOW)!;
  const secret = { kind: "device", blob: { iv: "aXY=", ct: "Y3Q=" } } as const;
  const restored = restoredBnbClaimRecord(parsed, secret, NOW);
  assert.equal(validBnbClaimRecord(restored), true);
  assert.equal(restored.restored, true);
  assert.equal(restored.amountWei, f.amountWei.toString(), "exact amount, never a faked balance");
  // Expired restore: createdAt stays before expiry so the row shows Take back now.
  const expiredParsed = parseBnbClaimBackupCode(
    encodeBnbClaimBackupCode(fixture({ expiresAt: NOW - 60_000 })), NOW,
  )!;
  const expiredRestored = restoredBnbClaimRecord(expiredParsed, secret, NOW);
  assert.ok(expiredRestored.createdAt < expiredRestored.expiresAt);
  assert.equal(validBnbClaimRecord(expiredRestored), true);
  assert.equal(validBnbClaimRecord({ ...restored, restored: false }), false, "restored flag is true-only");

  // Batch restore: duplicate is a no-op, corrupt store refuses with nothing written.
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  assert.equal(addBnbClaimRecordsBatch(store, [restored]), 1);
  assert.equal(addBnbClaimRecordsBatch(store, [restored]), 0, "duplicate restore changes nothing");
  assert.equal(readBnbClaimState(store).kind, "ok");
  const corrupt = { getItem: () => "{nope", setItem: () => { throw new Error("must not write"); } };
  assert.throws(() => addBnbClaimRecordsBatch(corrupt, [restored]));
});

test("sender UI: copy split, gated doors, code never leaves the device", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const sender = read("../../components/vela/bnb-claim-sender.tsx");
  const solanaPage = read("../../components/vela/claim-links-page.tsx");
  // The bearer-code warning and the wallet-save sentence are split:
  // "code alone" may only describe the encrypted-copy delivery doors.
  assert.ok(sender.includes("Keep this code private. Anyone with it can take back or claim this BNB link."));
  assert.ok(!sender.includes("A code alone can never take it back"), "stale blanket code-alone claim");
  assert.ok(sender.includes("a code or message alone can never take back or claim a link"));
  assert.ok(sender.includes('data-testid="bnb-claim-backup-code"'));
  assert.ok(sender.includes('data-testid="bnb-claim-delivery-doors"'));
  assert.ok(sender.includes('["Passkey", "Email", "Telegram", "Text message"]'));
  assert.ok(sender.includes("· coming"), "doors are gated, not live");
  assert.ok(sender.includes("Show take-back code"), "dispatch re-show behind explicit tap");
  assert.ok(sender.includes('placeholder="SPN1-XXXX-XXXX-…"'));
  assert.ok(sender.includes('autoCapitalize="characters"'));
  assert.ok(sender.includes("That's a Solana take-back code — use the Solana tab above. Nothing was restored."));
  assert.ok(sender.includes("That's an Ethereum take-back code — use the Ethereum tab above. Nothing was restored."));
  assert.ok(solanaPage.includes("That's a BNB take-back code — use the BNB tab above. Nothing was restored."));
  // The code is only copied or parsed locally — never in a fetch body or URL.
  for (const line of sender.split("\n")) {
    if (line.includes("fetch(") || line.includes("recallApi("))
      assert.ok(!/backupCode|restoreCode|detailCode/i.test(line), `code near network call: ${line.trim()}`);
  }
});
