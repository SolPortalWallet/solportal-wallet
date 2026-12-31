// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH take-back backup code (SPE1): round-trip binds key + envelope +
 * sender + amount + expiry; every tamper, typo, truncation, extra-data,
 * mismatch and cross-chain (SPB1/SPE1) shape fails closed to null.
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
import { encodeEthClaimFragment } from "./eth-claim-link.ts";
import {
  encodeEthClaimBackupCode, ethClaimBackupCodeFromFragment, isSolanaClaimBackupCodeText,
  parseEthClaimBackupCode, restoredEthClaimRecord, type EthClaimBackupCode,
} from "./eth-claim-backup-code.ts";
import { encodeClaimBackupCode, isEthClaimBackupCodeText, parseClaimBackupCode } from "./claim-backup-code.ts";
import { claimKeypair } from "./claim-link.ts";
import { addEthClaimRecordsBatch, readEthClaimState, validEthClaimRecord } from "./eth-claim-store.ts";

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
const keyOf = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => (first + i * 7) & 0xff);
const envelopeOf = (key: Uint8Array) =>
  `0x${[...keccak_256(secp256k1.getPublicKey(key, false).subarray(1)).subarray(12)]
    .map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const SENDER = "0x1111111111111111111111111111111111111111";
const fixture = (over: Partial<EthClaimBackupCode> = {}): EthClaimBackupCode => {
  const privateKey = keyOf(3);
  return {
    privateKey, envelopeAddress: envelopeOf(privateKey), senderAddress: SENDER,
    amountWei: 1_000_000_000_000_000n, expiresAt: NOW + 7 * 24 * 60 * 60 * 1000, ...over,
  };
};

/** Crafts a body with a valid checksum over arbitrary payload bytes (adversarial fixtures). */
function craft(payload: Uint8Array): string {
  const domain = new TextEncoder().encode("solportal.eth-claim-backup-code.v1");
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
  return `SPE1-${out.replace(/(.{4})(?=.)/g, "$1-")}`;
}

function payloadFor(over: Partial<EthClaimBackupCode> & { version?: number; chain?: number } = {}): Uint8Array {
  const f = fixture(over);
  const payload = new Uint8Array(86);
  payload[0] = over.version ?? 1;
  payload[1] = over.chain ?? 1;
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
  const code = encodeEthClaimBackupCode(fixture());
  assert.match(code, /^SPE1(-[0-9A-HJKMNP-TV-Z]{4}){36}$/, "SPE1 prefix, 36 groups of four");
  const parsed = parseEthClaimBackupCode(code, NOW);
  assert.ok(parsed);
  assert.deepEqual(parsed.privateKey, fixture().privateKey);
  assert.equal(parsed.envelopeAddress, fixture().envelopeAddress);
  assert.equal(parsed.senderAddress, SENDER);
  assert.equal(parsed.amountWei, 1_000_000_000_000_000n);
  assert.equal(parsed.expiresAt, fixture().expiresAt);
  // Hand-copied shapes still read: lowercase, spaces, no dashes, O/I/L aliases.
  assert.ok(parseEthClaimBackupCode(code.toLowerCase(), NOW));
  assert.ok(parseEthClaimBackupCode(code.replaceAll("-", " "), NOW));
  assert.ok(parseEthClaimBackupCode(code.replaceAll("-", ""), NOW));
  assert.ok(parseEthClaimBackupCode(code.replaceAll("0", "O").replaceAll("1", "I"), NOW));
});

test("any single-character tamper fails closed", () => {
  const code = encodeEthClaimBackupCode(fixture());
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const at of [5, 9, 40, 90, 140, code.length - 1]) {
    const ch = code[at]!;
    const swapped = alphabet[(alphabet.indexOf(ch) + 1) % 32]!;
    assert.equal(parseEthClaimBackupCode(code.slice(0, at) + swapped + code.slice(at + 1), NOW), null, `tamper at ${at}`);
  }
  assert.equal(parseEthClaimBackupCode(code.slice(0, -1), NOW), null, "truncated");
  assert.equal(parseEthClaimBackupCode(`${code}-AAAA`, NOW), null, "extra group");
  assert.equal(parseEthClaimBackupCode(code.replace("SPE1", "SPE2"), NOW), null, "wrong version prefix");
  assert.equal(parseEthClaimBackupCode(`U${code.slice(1)}`, NOW), null, "bad alphabet");
  assert.equal(parseEthClaimBackupCode("x".repeat(513), NOW), null, "oversized paste refused pre-parse");
  assert.equal(parseEthClaimBackupCode("", NOW), null);
  assert.equal(parseEthClaimBackupCode(null, NOW), null);
  assert.equal(parseEthClaimBackupCode(undefined, NOW), null);
});

test("valid-checksum adversarial payloads still refuse", () => {
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ version: 2 })), NOW), null, "version");
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ chain: 2 })), NOW), null, "chain byte");
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ privateKey: new Uint8Array(32) })), NOW), null, "zero key");
  const order = Uint8Array.from(Buffer.from("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", "hex"));
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ privateKey: order })), NOW), null, "key = curve order");
  assert.equal(
    parseEthClaimBackupCode(craft(payloadFor({ envelopeAddress: envelopeOf(keyOf(9)) })), NOW), null,
    "key does not derive the encoded envelope",
  );
  assert.equal(
    parseEthClaimBackupCode(craft(payloadFor({ senderAddress: fixture().envelopeAddress })), NOW), null,
    "sender = envelope",
  );
  assert.equal(
    parseEthClaimBackupCode(craft(payloadFor({ senderAddress: "0x0000000000000000000000000000000000000000" })), NOW), null,
    "zero sender",
  );
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ amountWei: 999_999_999_999_999n })), NOW), null, "below 0.001 ETH");
  assert.equal(parseEthClaimBackupCode(craft(payloadFor({ amountWei: 40_000_000_000_000_001n })), NOW), null, "above 0.04 ETH");
  assert.ok(parseEthClaimBackupCode(craft(payloadFor({ amountWei: 40_000_000_000_000_000n })), NOW), "cap edge ok");
  assert.equal(
    parseEthClaimBackupCode(craft(payloadFor({ expiresAt: Date.UTC(2024, 0, 1) })), NOW), null, "expiry before 2025",
  );
  assert.equal(
    parseEthClaimBackupCode(craft(payloadFor({ expiresAt: NOW + 401 * 24 * 60 * 60 * 1000 })), NOW), null,
    "expiry absurdly far out",
  );
  // Expired code still restores: expiry is a take-back reminder only.
  const expired = parseEthClaimBackupCode(craft(payloadFor({ expiresAt: NOW - 24 * 60 * 60 * 1000 })), NOW);
  assert.ok(expired, "expired restores");
  assert.ok(expired.expiresAt < NOW, "shows Take back now");
});

test("cross-chain codes refuse both ways with a wrong-tab signal", () => {
  const seed = keyOf(5);
  const solCode = encodeClaimBackupCode({
    network: "mainnet", seed, claimAddress: claimKeypair(seed).publicKey.toBase58(),
  });
  const ethCode = encodeEthClaimBackupCode(fixture());
  assert.equal(parseEthClaimBackupCode(solCode, NOW), null, "SPB1 in the ETH tab");
  assert.equal(parseClaimBackupCode(ethCode), null, "SPE1 in the Solana tab");
  assert.equal(isSolanaClaimBackupCodeText(solCode), true);
  assert.equal(isSolanaClaimBackupCodeText(ethCode), false);
  assert.equal(isEthClaimBackupCodeText(ethCode), true);
  assert.equal(isEthClaimBackupCodeText(solCode), false);
  assert.equal(isSolanaClaimBackupCodeText("x".repeat(600)), false, "oversized is not a code signal");
});

test("encode refuses programmer errors instead of minting a dead code", () => {
  assert.throws(() => encodeEthClaimBackupCode(fixture({ envelopeAddress: envelopeOf(keyOf(9)) })));
  assert.throws(() => encodeEthClaimBackupCode(fixture({ senderAddress: fixture().envelopeAddress })));
  assert.throws(() => encodeEthClaimBackupCode(fixture({ amountWei: 1n })));
  assert.throws(() => encodeEthClaimBackupCode(fixture({ privateKey: new Uint8Array(32) })));
  assert.throws(() => encodeEthClaimBackupCode(fixture({ senderAddress: "not-an-address" })));
});

test("fragment helper binds the saved record; restored record is store-valid", () => {
  const f = fixture();
  const fragment = encodeEthClaimFragment(f.privateKey);
  const record = { id: f.envelopeAddress, senderAddress: SENDER, amountWei: f.amountWei.toString(), expiresAt: f.expiresAt };
  const code = ethClaimBackupCodeFromFragment(fragment, record);
  assert.ok(code);
  assert.equal(parseEthClaimBackupCode(code, NOW)?.envelopeAddress, f.envelopeAddress);
  assert.equal(ethClaimBackupCodeFromFragment(fragment, { ...record, id: envelopeOf(keyOf(9)) }), null);
  assert.equal(ethClaimBackupCodeFromFragment("e1m-not-a-key", record), null);
  assert.equal(ethClaimBackupCodeFromFragment(`c1m${fragment.slice(3)}`, record), null, "Solana fragment refused");

  const parsed = parseEthClaimBackupCode(code, NOW)!;
  const secret = { kind: "device", blob: { iv: "aXY=", ct: "Y3Q=" } } as const;
  const restored = restoredEthClaimRecord(parsed, secret, NOW);
  assert.equal(validEthClaimRecord(restored), true);
  assert.equal(restored.restored, true);
  assert.equal(restored.amountWei, f.amountWei.toString(), "exact amount, never a faked balance");
  // Expired restore: createdAt stays before expiry so the row shows Take back now.
  const expiredParsed = parseEthClaimBackupCode(
    encodeEthClaimBackupCode(fixture({ expiresAt: NOW - 60_000 })), NOW,
  )!;
  const expiredRestored = restoredEthClaimRecord(expiredParsed, secret, NOW);
  assert.ok(expiredRestored.createdAt < expiredRestored.expiresAt);
  assert.equal(validEthClaimRecord(expiredRestored), true);
  assert.equal(validEthClaimRecord({ ...restored, restored: false }), false, "restored flag is true-only");

  // Batch restore: duplicate is a no-op, corrupt store refuses with nothing written.
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  assert.equal(addEthClaimRecordsBatch(store, [restored]), 1);
  assert.equal(addEthClaimRecordsBatch(store, [restored]), 0, "duplicate restore changes nothing");
  assert.equal(readEthClaimState(store).kind, "ok");
  const corrupt = { getItem: () => "{nope", setItem: () => { throw new Error("must not write"); } };
  assert.throws(() => addEthClaimRecordsBatch(corrupt, [restored]));
});

test("sender UI: copy split, gated doors, code never leaves the device", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const sender = read("../../components/vela/eth-claim-sender.tsx");
  const solanaPage = read("../../components/vela/claim-links-page.tsx");
  // The bearer-code warning and the wallet-save sentence are split:
  // "code alone" may only describe the encrypted-copy delivery doors.
  assert.ok(sender.includes("Keep this code private. Anyone with it can take back or claim this ETH link."));
  assert.ok(!sender.includes("A code alone can never take it back"), "stale blanket code-alone claim");
  assert.ok(sender.includes("a code or message alone can never take back or claim a link"));
  assert.ok(sender.includes('data-testid="eth-claim-backup-code"'));
  assert.ok(sender.includes('data-testid="eth-claim-delivery-doors"'));
  assert.ok(sender.includes('["Passkey", "Email", "Telegram", "Text message"]'));
  assert.ok(sender.includes("· coming"), "doors are gated, not live");
  assert.ok(sender.includes("Show take-back code"), "dispatch re-show behind explicit tap");
  assert.ok(sender.includes('placeholder="SPE1-XXXX-XXXX-…"'));
  assert.ok(sender.includes('autoCapitalize="characters"'));
  assert.ok(sender.includes("That's a Solana take-back code — use the Solana tab above. Nothing was restored."));
  assert.ok(solanaPage.includes("That's an Ethereum take-back code — use the Ethereum tab above. Nothing was restored."));
  // The code is only copied or parsed locally — never in a fetch body or URL.
  for (const line of sender.split("\n")) {
    if (line.includes("fetch(") || line.includes("recallApi("))
      assert.ok(!/backupCode|restoreCode|detailCode/i.test(line), `code near network call: ${line.trim()}`);
  }
});
