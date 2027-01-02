// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  REQUEST_OUTGOING_CAP,
  REQUEST_RECEIPTS_CAP,
  activeReceiptsFor,
  addOutgoingRequest,
  addPreparedReceipt,
  ensureMintedRequest,
  formatReceiptText,
  matchReceiptText,
  mintRequestReference,
  oldRequestFingerprint,
  parseReceiptText,
  parseRequestReference,
  practiceReceiptText,
  readOutgoingRequests,
  readRequestReceipts,
  removeOutgoingRequest,
  requestExpired,
  updateReceiptStatus,
  type OutgoingRequest,
  type RequestReceipt,
} from "@/lib/vela/request-reference";

const ADDR = "11111111111111111111111111111112";
const ADDR2 = "11111111111111111111111111111113";
const TX = "5".repeat(88);
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);

function kv(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    map,
  };
}
const fixedBytes = (seed: number) => (n: number) => new Uint8Array(Array.from({ length: n }, (_, i) => (seed + i * 37) & 0xff));

function outgoing(reference: string, patch: Partial<OutgoingRequest> = {}): OutgoingRequest {
  return {
    v: 1, reference, chain: "solana", asset: "SOL", amount: "0.25", handle: "@friend", note: "bar tab",
    address: ADDR, mode: "direct", createdAt: NOW, expiresAt: NOW + 7 * 86_400_000, ...patch,
  };
}
function receipt(patch: Partial<RequestReceipt> = {}): RequestReceipt {
  return {
    v: 1, id: "a".repeat(24), reference: mintRequestReference("SOL", fixedBytes(3)), chain: "solana",
    asset: "SOL", amount: "0.25", mode: "direct", from: ADDR2, to: ADDR, envelope: null,
    claimRecordId: null, tx: null, status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

test("mint: 80-bit Crockford shape, checksum parses, deterministic under injected bytes", () => {
  const ref = mintRequestReference("SOL", fixedBytes(3));
  assert.match(ref, /^SP-SOL-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$/);
  assert.equal(mintRequestReference("SOL", fixedBytes(3)), ref);
  assert.notEqual(mintRequestReference("SOL", fixedBytes(4)), ref);
  const parsed = parseRequestReference(ref, "SOL");
  assert.equal(parsed?.asset, "SOL");
  assert.ok(parsed?.short.startsWith("SP-SOL-"));
  for (const asset of ["USDC", "ETH", "BNB", "BTC", "GRAM"] as const) {
    assert.equal(parseRequestReference(mintRequestReference(asset, fixedBytes(9)), asset)?.asset, asset);
  }
});

test("parse refuses checksum mutants, cross-asset, lowercase and aliased encodings", () => {
  const ref = mintRequestReference("SOL", fixedBytes(3));
  const groups = ref.split("-");
  // Flip the check character.
  const badCheck = [...groups.slice(0, 6), groups[6] === "0" ? "1" : "0"].join("-");
  assert.equal(parseRequestReference(badCheck), null);
  // Mutate one payload character (checksum must catch it).
  const payload = groups[2]!;
  const mutated = [...groups];
  mutated[2] = (payload[0] === "0" ? "1" : "0") + payload.slice(1);
  assert.equal(parseRequestReference(mutated.join("-")), null);
  // Cross-asset: same payload under another tag refuses, and expected-asset refuses.
  assert.equal(parseRequestReference(ref.replace("SP-SOL-", "SP-USDC-")), null);
  assert.equal(parseRequestReference(ref, "USDC"), null);
  assert.equal(parseRequestReference(mintRequestReference("ETH", fixedBytes(3)), "SOL"), null);
  // Lowercase / alias letters / extra characters refuse whole.
  assert.equal(parseRequestReference(ref.toLowerCase()), null);
  assert.equal(parseRequestReference(ref.replace(groups[2]!, "OOOO")), null);
  assert.equal(parseRequestReference(ref.replace(groups[2]!, "IIII")), null);
  assert.equal(parseRequestReference(ref + "X"), null);
  assert.equal(parseRequestReference(ref.slice(0, -1)), null);
  assert.equal(parseRequestReference(""), null);
  assert.equal(parseRequestReference(null), null);
});

test("mint fails closed without secure randomness", () => {
  assert.throws(() => mintRequestReference("SOL", () => { throw new Error("no rng"); }), /no rng/);
  assert.throws(() => mintRequestReference("SOL", () => new Uint8Array(4)), /Secure randomness failed/);
});

test("mint-on-share snapshot: reuse same fields, regenerate on change, collision regenerates", () => {
  const fields = { asset: "SOL" as const, amount: "0.25", handle: "@friend", note: null, address: ADDR };
  const first = ensureMintedRequest(null, fields, { nowMs: NOW, takenReferences: new Set(), randomBytes: fixedBytes(3) });
  const again = ensureMintedRequest(first, fields, { nowMs: NOW + 1000, takenReferences: new Set(), randomBytes: fixedBytes(99) });
  assert.equal(again.reference, first.reference);
  assert.equal(again.expiresAt, first.expiresAt);
  const changed = ensureMintedRequest(first, { ...fields, amount: "0.3" }, { nowMs: NOW, takenReferences: new Set(), randomBytes: fixedBytes(99) });
  assert.notEqual(changed.reference, first.reference);
  // Collision with a saved outgoing reference regenerates with fresh bytes.
  let call = 0;
  const colliding = ensureMintedRequest(null, fields, {
    nowMs: NOW,
    takenReferences: new Set([first.reference]),
    randomBytes: (n) => fixedBytes(call++ === 0 ? 3 : 77)(n),
  });
  assert.notEqual(colliding.reference, first.reference);
  assert.equal(requestExpired(first.expiresAt, first.expiresAt + 1), true);
  assert.equal(requestExpired(first.expiresAt, NOW), false);
  assert.equal(requestExpired(null, NOW), false);
});

test("outgoing store: capped, deletable, corrupt refuses writes and is preserved", () => {
  const store = kv();
  for (let i = 0; i < REQUEST_OUTGOING_CAP + 5; i++) {
    addOutgoingRequest(store, outgoing(mintRequestReference("SOL", fixedBytes(i + 1))));
  }
  const read = readOutgoingRequests(store);
  assert.equal(read.kind, "ok");
  assert.equal(read.kind === "ok" ? read.records.length : 0, REQUEST_OUTGOING_CAP);
  const first = read.kind === "ok" ? read.records[0]! : null;
  removeOutgoingRequest(store, first!.reference);
  const after = readOutgoingRequests(store);
  assert.equal(after.kind === "ok" ? after.records.length : 0, REQUEST_OUTGOING_CAP - 1);

  const corrupt = kv({ "solportal.request-outgoing.v1": "{not json" });
  assert.equal(readOutgoingRequests(corrupt).kind, "corrupt");
  assert.throws(() => addOutgoingRequest(corrupt, outgoing(mintRequestReference("SOL", fixedBytes(3)))), /could not be read/);
  assert.equal(corrupt.map.get("solportal.request-outgoing.v1"), "{not json");
  // Tampered records (mode/address disagreement, cross-asset ref) never read as trusted.
  const tampered = kv({ "solportal.request-outgoing.v1": JSON.stringify([
    { ...outgoing(mintRequestReference("SOL", fixedBytes(3))), mode: "seal" },
    outgoing(mintRequestReference("USDC", fixedBytes(3))),
  ]) });
  const t = readOutgoingRequests(tampered);
  assert.equal(t.kind === "ok" ? t.records.length : -1, 0);
});

test("receipt store: prepared before broadcast, transitions on evidence, terminal states stick", () => {
  const store = kv();
  const rec = receipt();
  addPreparedReceipt(store, rec);
  addPreparedReceipt(store, rec); // idempotent retry
  const firstRead = readRequestReceipts(store);
  assert.equal(firstRead.kind === "ok" ? firstRead.records.length : 0, 1);
  const broadcast = updateReceiptStatus(store, rec.id, "broadcast", { tx: TX, nowMs: NOW + 1 });
  assert.equal(broadcast?.status, "broadcast");
  assert.equal(broadcast?.tx, TX);
  const confirmed = updateReceiptStatus(store, rec.id, "confirmed", { tx: TX, nowMs: NOW + 2 });
  assert.equal(confirmed?.status, "confirmed");
  assert.throws(() => updateReceiptStatus(store, rec.id, "ambiguous"), /cannot become/);
  assert.throws(() => updateReceiptStatus(store, rec.id, "failed-known"), /cannot become/);
});

test("receipt store: double prepared refused, pay-again explicit, corrupt/quota refuse", () => {
  const store = kv();
  const rec = receipt();
  addPreparedReceipt(store, rec);
  const second = receipt({ id: "b".repeat(24), reference: rec.reference });
  assert.throws(() => addPreparedReceipt(store, second), /already exists/);
  addPreparedReceipt(store, second, { allowSecond: true });
  const read = readRequestReceipts(store);
  assert.equal(read.kind === "ok" ? activeReceiptsFor(read.records, rec.reference!).length : 0, 2);
  // A failed-known receipt does not block a fresh attempt.
  const store2 = kv();
  addPreparedReceipt(store2, rec);
  updateReceiptStatus(store2, rec.id, "failed-known");
  addPreparedReceipt(store2, second);
  // Corrupt store refuses and preserves bytes.
  const corrupt = kv({ "solportal.request-receipts.v1": "[{\"v\":2}]x" });
  assert.equal(readRequestReceipts(corrupt).kind, "corrupt");
  assert.throws(() => addPreparedReceipt(corrupt, receipt()), /could not be read/);
  assert.equal(corrupt.map.get("solportal.request-receipts.v1"), "[{\"v\":2}]x");
  // Quota failure surfaces as a throw the payer flow turns into a pre-broadcast refusal.
  const quota = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
  assert.throws(() => addPreparedReceipt(quota, receipt()), /QuotaExceededError/);
});

test("receipt store cap and field-mismatch cannot upgrade", () => {
  const store = kv();
  for (let i = 0; i < REQUEST_RECEIPTS_CAP + 3; i++) {
    addPreparedReceipt(store, receipt({ id: i.toString(16).padStart(24, "0"), reference: mintRequestReference("SOL", fixedBytes(i + 40)) }));
  }
  const read = readRequestReceipts(store);
  assert.equal(read.kind === "ok" ? read.records.length : 0, REQUEST_RECEIPTS_CAP);
  // Confirmed without a transaction is not a valid receipt record.
  const bad = kv({ "solportal.request-receipts.v1": JSON.stringify([receipt({ status: "confirmed", tx: null })]) });
  const b = readRequestReceipts(bad);
  assert.equal(b.kind === "ok" ? b.records.length : -1, 0);
  // Seal receipt carrying a direct destination (or vice versa) is tampered.
  const mixed = kv({ "solportal.request-receipts.v1": JSON.stringify([receipt({ mode: "seal", envelope: ADDR })]) });
  const m = readRequestReceipts(mixed);
  assert.equal(m.kind === "ok" ? m.records.length : -1, 0);
});

test("receipt text: export carries public facts only, strict parse round-trips", () => {
  const rec = receipt({ status: "confirmed", tx: TX, updatedAt: NOW });
  const text = formatReceiptText({
    reference: rec.reference, chain: "solana", asset: "SOL", amount: "0.25", mode: "direct",
    from: ADDR2, to: ADDR, envelope: null, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.ok(!/bar tab|#claim|#request|https?:\/\//.test(text), "no note, link or URL in export");
  const parsed = parseReceiptText(text);
  assert.equal(parsed?.reference, rec.reference);
  assert.equal(parsed?.amount, "0.25");
  assert.equal(parsed?.to, ADDR);
  // Seal-back export: envelope only, never the claim link/secret/backup code.
  const sealText = formatReceiptText({
    reference: rec.reference, chain: "solana", asset: "USDC", amount: "25", mode: "seal",
    from: ADDR2, to: null, envelope: ADDR, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.match(sealText, /Envelope: /);
  assert.ok(!/#claim|c1m|backup/i.test(sealText));
  // The USDC amount under a SOL reference refuses (cross-asset).
  assert.equal(parseReceiptText(sealText), null);
  const usdcRef = mintRequestReference("USDC", fixedBytes(5));
  const sealOk = formatReceiptText({
    reference: usdcRef, chain: "solana", asset: "USDC", amount: "25", mode: "seal",
    from: ADDR2, to: null, envelope: ADDR, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.equal(parseReceiptText(sealOk)?.envelope, ADDR);
  // Old no-reference receipt parses as reference null.
  const oldText = formatReceiptText({
    reference: null, chain: "solana", asset: "SOL", amount: "0.25", mode: "direct",
    from: ADDR2, to: ADDR, envelope: null, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.equal(parseReceiptText(oldText)?.reference, null);
  // Tampered text refuses whole.
  assert.equal(parseReceiptText(text + "\nExtra: line"), null);
  assert.equal(parseReceiptText(text.replace("Status: confirmed", "Status: verified paid")), null);
  assert.equal(parseReceiptText(text.replace(TX, "not-a-tx")), null);
});

test("paste-a-receipt match: matches / no saved / fields mismatch / unreadable, never verified", () => {
  const ref = mintRequestReference("SOL", fixedBytes(3));
  const saved = [outgoing(ref)];
  const good = formatReceiptText({
    reference: ref, chain: "solana", asset: "SOL", amount: "0.25", mode: "direct",
    from: ADDR2, to: ADDR, envelope: null, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.equal(matchReceiptText(good, saved).kind, "matches");
  assert.equal(matchReceiptText(good, []).kind, "no-saved");
  const wrongAmount = good.replace("Amount: 0.25 SOL", "Amount: 0.3 SOL");
  assert.equal(matchReceiptText(wrongAmount, saved).kind, "fields-mismatch");
  const wrongTo = good.replace(`To: ${ADDR}`, `To: ${ADDR2}`);
  assert.equal(matchReceiptText(wrongTo, saved).kind, "fields-mismatch");
  // Payer chose the seal-back door on a direct-offered request: still matches.
  const sealedBack = formatReceiptText({
    reference: ref, chain: "solana", asset: "SOL", amount: "0.25", mode: "seal",
    from: ADDR2, to: null, envelope: ADDR, tx: TX, status: "confirmed", timeMs: NOW,
  });
  assert.equal(matchReceiptText(sealedBack, saved).kind, "matches");
  assert.equal(matchReceiptText("hello", saved).kind, "unreadable");
  assert.ok(!/verified/i.test(good));
});

test("old-link fingerprint: stable, field-sensitive; practice receipt never parses as real", () => {
  const a = oldRequestFingerprint({ asset: "SOL", amount: "0.25", address: ADDR, handle: "@friend", note: "bar tab" });
  assert.equal(a, oldRequestFingerprint({ asset: "SOL", amount: "0.25", address: ADDR, handle: "@friend", note: "bar tab" }));
  assert.notEqual(a, oldRequestFingerprint({ asset: "SOL", amount: "0.3", address: ADDR, handle: "@friend", note: "bar tab" }));
  assert.match(a, /^[0-9a-f]{16}$/);
  const practice = practiceReceiptText("0.1", "SOL", NOW, fixedBytes(3));
  assert.ok(practice.split("\n").every((l) => l.startsWith("PRACTICE ")));
  assert.equal(parseReceiptText(practice), null);
  assert.equal(matchReceiptText(practice, []).kind, "unreadable");
});
