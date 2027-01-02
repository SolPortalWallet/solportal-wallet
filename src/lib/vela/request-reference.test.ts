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
  mintedRequestUsable,
  oldRequestFingerprint,
  parseReceiptText,
  receiptFailureStatus,
  reconcileSealReceipts,
  removeRequestReceipt,
  requestDoorGuard,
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

// --- Security Reviewer FIX FIRST probes (PR #595, head caf2fa6): red before fix ---

test("M1 match is status-aware: only broadcast/confirmed with tx matches", () => {
  const ref = mintRequestReference("SOL", fixedBytes(3));
  const saved = [outgoing(ref)];
  const text = (status: string, tx: string | null) => formatReceiptText({
    reference: ref, chain: "solana", asset: "SOL", amount: "0.25", mode: "direct",
    from: ADDR2, to: ADDR, envelope: null, tx, status: status as never, timeMs: NOW,
  });
  assert.equal(matchReceiptText(text("confirmed", TX), saved).kind, "matches");
  assert.equal(matchReceiptText(text("broadcast", TX), saved).kind, "matches");
  assert.equal(matchReceiptText(text("prepared", null), saved).kind, "prepared");
  assert.equal(matchReceiptText(text("prepared", TX), saved).kind, "prepared");
  assert.equal(matchReceiptText(text("failed-known", null), saved).kind, "failed-known");
  assert.equal(matchReceiptText(text("ambiguous", TX), saved).kind, "ambiguous");
  assert.equal(matchReceiptText(text("ambiguous", null), saved).kind, "ambiguous");
  // Fields mismatch still wins over status: never pair the wrong payment.
  assert.equal(matchReceiptText(text("prepared", null).replace("Amount: 0.25", "Amount: 0.3"), saved).kind, "fields-mismatch");
});

test("M3 cross-door: active receipt in either mode blocks the other door", () => {
  const store = kv();
  const direct = receipt();
  addPreparedReceipt(store, direct);
  const seal = receipt({ id: "b".repeat(24), reference: direct.reference, mode: "seal", to: null, envelope: ADDR, claimRecordId: ADDR });
  assert.throws(() => addPreparedReceipt(store, seal), /already exists/, "seal after direct prepared");
  // Reverse order too.
  const store2 = kv();
  addPreparedReceipt(store2, seal);
  assert.throws(() => addPreparedReceipt(store2, direct), /already exists/, "direct after seal prepared");
  // Failed-known is exempt across doors: a proved non-payment never blocks.
  updateReceiptStatus(store, direct.id, "failed-known");
  addPreparedReceipt(store, seal);
  // Explicit pay-again still writes the second receipt.
  const store3 = kv();
  addPreparedReceipt(store3, direct);
  addPreparedReceipt(store3, seal, { allowSecond: true });
});

test("L1 checksum catches every single-character mutant and asset swap", () => {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const seed of [3, 17, 42]) {
    const ref = mintRequestReference("SOL", fixedBytes(seed));
    const chars = ref.split("");
    let mutants = 0;
    for (let i = "SP-SOL-".length; i < chars.length; i++) { // payload + check positions
      if (!alphabet.includes(chars[i]!)) continue;
      for (const c of alphabet) {
        if (c === chars[i]) continue;
        mutants++;
        const mutated = [...chars.slice(0, i), c, ...chars.slice(i + 1)].join("");
        assert.equal(parseRequestReference(mutated), null, `${ref} -> ${mutated}`);
      }
    }
    assert.equal(mutants, 17 * 31);
    for (const asset of ["USDC", "ETH", "BNB", "BTC", "GRAM"]) {
      assert.equal(parseRequestReference(ref.replace("SP-SOL-", `SP-${asset}-`)), null, `asset swap ${asset}`);
    }
  }
});

test("M4 receipt tx capture: same-status update records a known signature", () => {
  const store = kv();
  const rec = receipt({ mode: "seal", to: null, envelope: ADDR, claimRecordId: ADDR });
  addPreparedReceipt(store, rec);
  const captured = updateReceiptStatus(store, rec.id, "prepared", { tx: TX, nowMs: NOW + 1 });
  assert.equal(captured?.status, "prepared");
  assert.equal(captured?.tx, TX);
  assert.throws(() => updateReceiptStatus(store, rec.id, "prepared", { tx: "6".repeat(88) }), /different transaction/);
});

test("L3 store bounds: unknown entries bounded, eviction drops failed-known before active", () => {
  // Unknown entries preserved but bounded on write.
  const unknowns = Array.from({ length: 300 }, (_, i) => ({ v: 99, i }));
  const store = kv({ "solportal.request-receipts.v1": JSON.stringify(unknowns) });
  addPreparedReceipt(store, receipt());
  const raw = JSON.parse(store.map.get("solportal.request-receipts.v1")!) as unknown[];
  assert.ok(raw.length <= REQUEST_RECEIPTS_CAP + 1, `bounded, got ${raw.length}`);
  // Eviction: oldest active (prepared/ambiguous) survive; failed-known fall first.
  const seedReceipts: RequestReceipt[] = [];
  for (let i = 0; i < REQUEST_RECEIPTS_CAP; i++) {
    seedReceipts.push(receipt({
      id: i.toString(16).padStart(24, "0"),
      reference: mintRequestReference("SOL", fixedBytes(i + 200)),
      status: i === REQUEST_RECEIPTS_CAP - 1 ? "ambiguous" : "failed-known",
      createdAt: NOW + i, updatedAt: NOW + i,
    }));
  }
  const store2 = kv({ "solportal.request-receipts.v1": JSON.stringify(seedReceipts) });
  addPreparedReceipt(store2, receipt({ id: "f".repeat(24), reference: mintRequestReference("SOL", fixedBytes(999)) }));
  const read = readRequestReceipts(store2);
  assert.equal(read.kind, "ok");
  if (read.kind === "ok") {
    assert.equal(read.records.length, REQUEST_RECEIPTS_CAP);
    assert.ok(read.records.some((r) => r.status === "ambiguous"), "oldest ambiguous guard record kept");
  }
});

test("M2 guard re-arms when the attempt ends; ack authorizes exactly one payment", () => {
  const ref = mintRequestReference("SOL", fixedBytes(3));
  const own = receipt({ reference: ref, status: "ambiguous", tx: TX });
  const base = { receipts: [own], reference: ref, expired: false, payAgainAck: false, expiredAck: false, attemptReceiptId: own.id };
  // In flight: own receipt exempt so the attempt itself is not blocked.
  assert.equal(requestDoorGuard({ ...base, attemptInFlight: true }).doorsBlocked, false);
  // Attempt ends (ambiguous -> Back, paid -> Make another): guard re-arms.
  const rearmed = requestDoorGuard({ ...base, attemptInFlight: false });
  assert.equal(rearmed.alreadyPaidGuard, true);
  assert.equal(rearmed.doorsBlocked, true);
  // Explicit pay-again ack opens the doors for one payment...
  assert.equal(requestDoorGuard({ ...base, attemptInFlight: false, payAgainAck: true }).doorsBlocked, false);
  // ...the ack is consumed when that receipt is prepared, so once the second
  // attempt ends the guard is armed again without a fresh ack.
  const second = receipt({ id: "b".repeat(24), reference: ref, status: "confirmed", tx: TX });
  const after = requestDoorGuard({ ...base, receipts: [second, own], attemptReceiptId: second.id, attemptInFlight: false, payAgainAck: false });
  assert.equal(after.alreadyPaidGuard, true);
  // Expired guard: same shape, ack consumed at prepare, re-arms after.
  const exp = { receipts: [] as RequestReceipt[], reference: ref, expired: true, payAgainAck: false, attemptReceiptId: null };
  assert.equal(requestDoorGuard({ ...exp, expiredAck: false, attemptInFlight: false }).expiredGuard, true);
  assert.equal(requestDoorGuard({ ...exp, expiredAck: true, attemptInFlight: false }).expiredGuard, false);
  const expOwn = receipt({ reference: ref, status: "prepared" });
  assert.equal(requestDoorGuard({ ...exp, receipts: [expOwn], attemptReceiptId: expOwn.id, expiredAck: false, attemptInFlight: true }).expiredGuard, false, "in-flight exempt");
  assert.equal(requestDoorGuard({ ...exp, receipts: [expOwn], attemptReceiptId: expOwn.id, expiredAck: false, attemptInFlight: false }).expiredGuard, true, "re-armed after attempt");
  // Failed-known never arms the guard; old links have no guard.
  const failed = receipt({ reference: ref, status: "failed-known" });
  assert.equal(requestDoorGuard({ ...base, receipts: [failed], attemptInFlight: false }).doorsBlocked, false);
  assert.equal(requestDoorGuard({ ...base, reference: null, attemptInFlight: false }).doorsBlocked, false);
});

test("M4 failure classification: failed-known only on proof of non-broadcast, never error text", () => {
  assert.deepEqual(receiptFailureStatus("pre-broadcast", null), { status: "failed-known" });
  assert.deepEqual(receiptFailureStatus("signing-only", null), { status: "failed-known" });
  assert.deepEqual(receiptFailureStatus("broadcast-unknown", null), { status: "ambiguous" });
  assert.deepEqual(receiptFailureStatus("broadcast-unknown", TX), { status: "ambiguous", tx: TX });
  assert.deepEqual(receiptFailureStatus("sent", TX), { status: "ambiguous", tx: TX });
});

test("M4 reconcile: prepared/ambiguous seal receipts upgrade only from their claim record", () => {
  const store = kv();
  const seal = receipt({ mode: "seal", to: null, envelope: ADDR, claimRecordId: ADDR });
  addPreparedReceipt(store, seal);
  // No funding signature yet: untouched.
  assert.equal(reconcileSealReceipts(store, [{ id: ADDR, claimAddress: ADDR, funding: "pending" }], NOW + 1), 0);
  // Wrong envelope / wrong record: untouched.
  assert.equal(reconcileSealReceipts(store, [{ id: ADDR, claimAddress: ADDR2, fundingSignature: TX }], NOW + 1), 0);
  assert.equal(reconcileSealReceipts(store, [{ id: ADDR2, claimAddress: ADDR2, fundingSignature: TX }], NOW + 1), 0);
  // Ambiguous after verify-fail, claim record later carries the signature.
  updateReceiptStatus(store, seal.id, "ambiguous", { tx: TX, nowMs: NOW + 2 });
  assert.equal(reconcileSealReceipts(store, [{ id: ADDR, claimAddress: ADDR, funding: "confirmed", fundingSignature: TX }], NOW + 3), 1);
  const read = readRequestReceipts(store);
  assert.equal(read.kind === "ok" ? read.records[0]?.status : null, "confirmed");
  assert.equal(read.kind === "ok" ? read.records[0]?.tx : null, TX);
  // Idempotent; direct receipts never reconcile.
  assert.equal(reconcileSealReceipts(store, [{ id: ADDR, claimAddress: ADDR, fundingSignature: TX }], NOW + 4), 0);
  const store2 = kv();
  const direct = receipt();
  addPreparedReceipt(store2, direct);
  assert.equal(reconcileSealReceipts(store2, [{ id: ADDR, claimAddress: ADDR, fundingSignature: TX }], NOW + 1), 0);
  // A receipt naming a different tx is never overwritten.
  const store3 = kv();
  const other = receipt({ mode: "seal", to: null, envelope: ADDR, claimRecordId: ADDR });
  addPreparedReceipt(store3, other);
  updateReceiptStatus(store3, other.id, "ambiguous", { tx: "6".repeat(88) });
  assert.equal(reconcileSealReceipts(store3, [{ id: ADDR, claimAddress: ADDR, fundingSignature: TX }], NOW + 1), 0);
});

test("L2 minted link usable only while saved and unexpired", () => {
  const fields = { asset: "SOL" as const, amount: "0.25", handle: "@friend", note: null, address: ADDR };
  const minted = ensureMintedRequest(null, fields, { nowMs: NOW, takenReferences: new Set(), randomBytes: fixedBytes(3) });
  const saved = [outgoing(minted.reference, { expiresAt: minted.expiresAt })];
  assert.equal(mintedRequestUsable(minted, fields, saved, NOW), true);
  assert.equal(mintedRequestUsable(minted, fields, [], NOW), false, "deleted outgoing record");
  assert.equal(mintedRequestUsable(minted, fields, saved, minted.expiresAt + 1), false, "past expiry");
  assert.equal(mintedRequestUsable(minted, { ...fields, amount: "0.3" }, saved, NOW), false, "field changed");
  assert.equal(mintedRequestUsable(null, fields, saved, NOW), false);
});

test("L3 receipt delete removes exactly that receipt, corrupt refuses", () => {
  const store = kv();
  const a = receipt();
  const b = receipt({ id: "b".repeat(24), reference: mintRequestReference("SOL", fixedBytes(8)) });
  addPreparedReceipt(store, a);
  addPreparedReceipt(store, b);
  removeRequestReceipt(store, a.id);
  const read = readRequestReceipts(store);
  assert.deepEqual(read.kind === "ok" ? read.records.map((r) => r.id) : [], [b.id]);
  const corrupt = kv({ "solportal.request-receipts.v1": "{nope" });
  assert.throws(() => removeRequestReceipt(corrupt, a.id), /could not be read/);
  assert.equal(corrupt.map.get("solportal.request-receipts.v1"), "{nope");
});
