// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB request references/receipts (mirror of the reviewed BNB #596 slice):
 * fragment-only ref/exp codec, shared device stores generalized to
 * bnb-chain/BNB, receipt text/match honest states, seal reconcile from
 * the confirmed claim record, and sender wiring guards. The only signer
 * change is the hash-only onSigned callback on the native BNB lane
 * (caps/fees/destinations untouched); BTC/GRAM stay unwired.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildBnbClaimRequestUrl, decodeBnbClaimRequestHash, directReviewConfirmable,
  bnbClaimRequestPostOnXUrl, validateBnbClaimRequest,
} from "@/lib/vela/bnb-claim-request";
import {
  REQUEST_OUTGOING_CAP, REQUEST_OUTGOING_KEY, REQUEST_RECEIPTS_CAP, REQUEST_RECEIPTS_KEY,
  addOutgoingRequest, addPreparedReceipt, captureSignedReceiptTx, ensureMintedRequest, formatReceiptText,
  matchReceiptText, mintRequestReference, mintedFromOutgoing, oldRequestFingerprint, parseReceiptText,
  practiceReceiptText, readOutgoingRequests, readRequestReceipts, receiptFailureStatus,
  receiptForDirect, receiptForSeal, receiptTextFields, reconcileBnbSealReceipts, reconcileEthSealReceipts, reconcileSealReceipts,
  removeActiveReceiptsForReference, updateReceiptStatus, validOutgoingRequest, validRequestReceipt,
  type OutgoingRequest, type RequestReceipt,
} from "@/lib/vela/request-reference";

const ADDR = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995";
const FROM = `0x${"22".repeat(20)}`;
const ENVELOPE = `0x${"11".repeat(20)}`;
const TX = `0x${"ab".repeat(32)}`;
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);
const EXP = NOW + 7 * 86_400_000;
const fixedBytes = (seed: number) => (n: number) =>
  new Uint8Array(Array.from({ length: n }, (_, i) => (seed + i * 37) & 0xff));
const REF = mintRequestReference("BNB", fixedBytes(9));

function kv(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    map,
  };
}
function bnbOutgoing(patch: Partial<OutgoingRequest> = {}): OutgoingRequest {
  return {
    v: 1, reference: REF, chain: "bnb-chain", asset: "BNB", amount: "0.01", handle: "@friend",
    note: "bar tab", address: ADDR, mode: "direct", createdAt: NOW, expiresAt: EXP, ...patch,
  };
}
function bnbReceipt(patch: Partial<RequestReceipt> = {}): RequestReceipt {
  return {
    v: 1, id: "b".repeat(24), reference: REF, chain: "bnb-chain", asset: "BNB", amount: "0.01",
    mode: "direct", from: FROM, to: ADDR, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

test("BNB codec: ref/exp fragment-only, query/card byte-identical, old links still decode", () => {
  const plain = validateBnbClaimRequest({ amount: "0.01", handle: "friend", note: "bar tab", address: ADDR })!;
  assert.equal(plain.reference, null);
  assert.equal(plain.expiresAt, null);
  const withRef = validateBnbClaimRequest({
    amount: "0.01", handle: "friend", note: "bar tab", address: ADDR, reference: REF, expiresAt: EXP, nowMs: NOW,
  })!;
  const plainUrl = buildBnbClaimRequestUrl(plain);
  const refUrl = buildBnbClaimRequestUrl(withRef);
  // Reference never rides the query/card/OG path.
  assert.equal(refUrl.split("#")[0], plainUrl.split("#")[0]);
  assert.doesNotMatch(refUrl.split("#")[0]!, /SP-BNB|ref=/);
  assert.match(refUrl, new RegExp(`#request-bnb&.*ref=${REF}&exp=${EXP / 1000}`));
  assert.deepEqual(decodeBnbClaimRequestHash(new URL(refUrl).hash), { kind: "ok", request: withRef });
  // Old no-reference link decodes and pays with an honest no-reference receipt.
  assert.deepEqual(decodeBnbClaimRequestHash(new URL(plainUrl).hash), { kind: "ok", request: plain });
  const sealRef = validateBnbClaimRequest({ amount: "0.001", reference: REF, expiresAt: EXP, nowMs: NOW })!;
  assert.deepEqual(
    decodeBnbClaimRequestHash(new URL(buildBnbClaimRequestUrl(sealRef)).hash),
    { kind: "ok", request: sealRef },
  );
  // X post intent binds the exact referenced request; a swapped fragment refuses.
  assert.match(bnbClaimRequestPostOnXUrl(withRef, refUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
  const otherRef = mintRequestReference("BNB", fixedBytes(21));
  assert.throws(
    () => bnbClaimRequestPostOnXUrl(withRef, refUrl.replace(REF, otherRef)),
    /Not a request link/,
  );
});

test("BNB codec adversarial: duplicate/unknown/unpaired/cross-asset/bad-checksum refuse whole", () => {
  const solRef = mintRequestReference("SOL", fixedBytes(9));
  const ethRef = mintRequestReference("ETH", fixedBytes(9));
  const exp = String(EXP / 1000);
  for (const hash of [
    `#request-bnb&amount=0.01&ref=${REF}&ref=${REF}&exp=${exp}`,
    `#request-bnb&amount=0.01&ref=${REF}&exp=${exp}&exp=${exp}`,
    `#request-bnb&amount=0.01&ref=${REF}`, // unpaired: no silent downgrade
    `#request-bnb&amount=0.01&exp=${exp}`,
    `#request-bnb&amount=0.01&ref=${solRef}&exp=${exp}`, // cross-asset tag
    `#request-bnb&amount=0.01&ref=${ethRef}&exp=${exp}`, // ETH tag on a BNB link refuses whole
    `#request-bnb&amount=0.01&ref=${REF.toLowerCase()}&exp=${exp}`,
    `#request-bnb&amount=0.01&ref=${REF.slice(0, -1)}${REF.endsWith("0") ? "1" : "0"}&exp=${exp}`,
    `#request-bnb&amount=0.01&ref=${REF}&exp=soon`,
    `#request-bnb&amount=0.01&ref=${REF}&exp=${exp}&admin=1`,
    `#request-bnb&amount=0.01&ref=${REF}&exp=999999999999`, // absurd expiry
    `#request-bnb&amount=${"0".repeat(2100)}`,
  ]) assert.equal(decodeBnbClaimRequestHash(hash).kind, "invalid", hash);
  // Builder fail-closed on unpaired / wrong-asset reference.
  const plain = validateBnbClaimRequest({ amount: "0.01" })!;
  assert.throws(() => buildBnbClaimRequestUrl({ ...plain, reference: REF }), /could not be shared/);
  assert.throws(() => buildBnbClaimRequestUrl({ ...plain, expiresAt: EXP }), /could not be shared/);
  assert.throws(
    () => buildBnbClaimRequestUrl({ ...plain, reference: solRef, expiresAt: EXP }),
    /could not be shared/,
  );
  assert.throws(
    () => buildBnbClaimRequestUrl({ ...plain, reference: ethRef, expiresAt: EXP }),
    /could not be shared/,
  );
});

test("shared stores: BNB records valid, chain/asset/address tampering untrusted, cross-mode refusal", () => {
  assert.equal(validOutgoingRequest(bnbOutgoing()), true);
  assert.equal(validOutgoingRequest(bnbOutgoing({ chain: "solana" })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ asset: "SOL" })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ chain: "ethereum" })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ asset: "ETH" })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ address: "11111111111111111111111111111112" })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ address: `0x${"00".repeat(20)}` })), false);
  assert.equal(validOutgoingRequest(bnbOutgoing({ mode: "seal" })), false); // seal carries no address
  assert.equal(validRequestReceipt(bnbReceipt()), true);
  assert.equal(validRequestReceipt(bnbReceipt({ chain: "solana" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ chain: "ethereum" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ asset: "ETH" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ tx: "5".repeat(88) })), false); // Solana sig on BNB receipt
  assert.equal(validRequestReceipt(bnbReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: FROM,
  })), false); // claim record id must be the envelope
  assert.equal(validRequestReceipt(bnbReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
  })), true);

  const store = kv();
  addOutgoingRequest(store, bnbOutgoing());
  const outState = readOutgoingRequests(store);
  assert.equal(outState.kind === "ok" ? outState.records.length : -1, 1);
  addPreparedReceipt(store, bnbReceipt());
  // Cross-mode: sealing after a direct prepared receipt for the same
  // reference refuses at write time (stale second tab cannot double-pay).
  assert.throws(
    () => addPreparedReceipt(store, bnbReceipt({
      id: "c".repeat(24), mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
    })),
    /already exists/,
  );
  // Pay-again acknowledgement writes the second receipt under the same reference.
  addPreparedReceipt(store, bnbReceipt({ id: "c".repeat(24) }), { allowSecond: true });
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records.length : -1, 2);
  // Status moves bind the BNB hash shape; a Solana signature refuses.
  assert.throws(() => updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: "5".repeat(88) }), /could not be saved/);
  const moved = updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: TX });
  assert.equal(moved?.status, "broadcast");
  assert.equal(moved?.tx, TX);
});

test("BNB receipt text round-trips; secret-shaped and cross-chain text refuses; match states honest", () => {
  const confirmed = bnbReceipt({ status: "confirmed", tx: TX, updatedAt: NOW + 1000 });
  const text = formatReceiptText(receiptTextFields(confirmed));
  assert.match(text, /Chain: BNB Chain/);
  assert.match(text, /Amount: 0\.01 BNB/);
  assert.doesNotMatch(text, /bar tab|https?:|#request|#claim|b1m[A-Za-z0-9_-]{43}|SPN1-/);
  const parsed = parseReceiptText(text);
  assert.equal(parsed?.chain, "bnb-chain");
  assert.equal(parsed?.asset, "BNB");
  assert.equal(parsed?.tx, TX);
  // Cross-chain label/amount pairings refuse whole.
  assert.equal(parseReceiptText(text.replace("Chain: BNB Chain", "Chain: Solana")), null);
  assert.equal(parseReceiptText(text.replace("Amount: 0.01 BNB", "Amount: 0.01 SOL")), null);
  assert.equal(parseReceiptText(text.replace("Chain: BNB Chain", "Chain: Ethereum")), null);
  assert.equal(parseReceiptText(text.replace("Amount: 0.01 BNB", "Amount: 0.01 ETH")), null);
  assert.equal(parseReceiptText(text.replace(TX, "5".repeat(88))), null);
  assert.equal(parseReceiptText(`${text}\nb1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(`${text}\ne1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(text.replace("From:", "From: SPN1-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX #")), null);

  const saved = [bnbOutgoing()];
  assert.equal(matchReceiptText(text, saved).kind, "matches");
  // Destination case-fold: checksummed vs lowercase 0x is the same address.
  const lower = formatReceiptText(receiptTextFields(bnbReceipt({
    status: "confirmed", tx: TX, to: ADDR.toLowerCase(),
  })));
  assert.equal(matchReceiptText(lower, saved).kind, "matches");
  // Status-blind matching is refused: prepared/ambiguous/failed-known are
  // named non-match states, never "matches".
  for (const status of ["prepared", "ambiguous", "failed-known"] as const) {
    const t = formatReceiptText(receiptTextFields(bnbReceipt({
      status, tx: status === "prepared" ? null : TX,
    })));
    assert.equal(matchReceiptText(t, saved).kind, status, status);
  }
  const wrongAmount = formatReceiptText(receiptTextFields(bnbReceipt({
    status: "confirmed", tx: TX, amount: "0.02",
  })));
  assert.equal(matchReceiptText(wrongAmount, saved).kind, "fields-mismatch");
  const wrongTo = formatReceiptText(receiptTextFields(bnbReceipt({
    status: "confirmed", tx: TX, to: FROM,
  })));
  assert.equal(matchReceiptText(wrongTo, saved).kind, "fields-mismatch");
  assert.equal(matchReceiptText(text, []).kind, "no-saved");
  // Seal-back receipt matches a direct-offered request (both doors offered).
  const sealText = formatReceiptText(receiptTextFields(bnbReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, status: "confirmed", tx: TX,
  })));
  assert.equal(matchReceiptText(sealText, saved).kind, "matches");
  // Practice BNB receipt is watermarked and never parses as real.
  const practice = practiceReceiptText("0.01", "BNB", NOW, fixedBytes(4));
  assert.match(practice, /PRACTICE Chain: BNB Chain/);
  assert.equal(parseReceiptText(practice), null);
});

test("BNB seal reconcile: envelope hash alone never upgrades; confirmed funding does", () => {
  const store = kv();
  addPreparedReceipt(store, bnbReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, tx: TX,
  }));
  // Hash saved pre-broadcast + funding pending: still prepared.
  assert.equal(reconcileBnbSealReceipts(store, [{ id: ENVELOPE, funding: "pending", envelopeHash: TX }], NOW + 1), 0);
  const pendingState = readRequestReceipts(store);
  assert.equal(pendingState.kind === "ok" ? pendingState.records[0]?.status : null, "prepared");
  // Wrong envelope / mismatched hash never upgrade.
  assert.equal(reconcileBnbSealReceipts(store, [{ id: FROM, funding: "confirmed", envelopeHash: TX }], NOW + 2), 0);
  assert.equal(reconcileBnbSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: `0x${"cd".repeat(32)}` }], NOW + 3), 0);
  // Ethereum reconcile ignores BNB receipts entirely (same 0x format).
  assert.equal(reconcileEthSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: TX }], NOW + 4), 0);
  // Solana reconcile ignores BNB receipts entirely.
  assert.equal(reconcileSealReceipts(store, [{ id: ENVELOPE, fundingSignature: "5".repeat(88) }], NOW + 4), 0);
  // Both legs confirmed on the claim record: upgrades with the envelope hash.
  assert.equal(reconcileBnbSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: TX }], NOW + 5), 1);
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records[0]?.status : null, "confirmed");
  assert.equal(recs.kind === "ok" ? recs.records[0]?.tx : null, TX);
});

test("mint snapshot + old-link fingerprint are chain-bound", () => {
  const fields = { asset: "BNB" as const, amount: "0.01", handle: "@friend", note: null, address: ADDR };
  const minted = ensureMintedRequest(null, fields, { nowMs: NOW, takenReferences: new Set() });
  assert.match(minted.reference, /^SP-BNB-/);
  assert.equal(ensureMintedRequest(minted, fields, { nowMs: NOW, takenReferences: new Set() }), minted);
  const changed = ensureMintedRequest(minted, { ...fields, amount: "0.02" }, { nowMs: NOW, takenReferences: new Set() });
  assert.notEqual(changed.snapshot, minted.snapshot);
  const bnbFp = oldRequestFingerprint({
    chain: "bnb-chain", asset: "BNB", amount: "0.01", address: ADDR, handle: "@friend", note: null,
  });
  // Same fields, lowercase address: same fingerprint. Solana chain: different.
  assert.equal(bnbFp, oldRequestFingerprint({
    chain: "bnb-chain", asset: "BNB", amount: "0.01", address: ADDR.toLowerCase(), handle: "@friend", note: null,
  }));
  assert.notEqual(bnbFp, oldRequestFingerprint({
    asset: "BNB", amount: "0.01", address: ADDR, handle: "@friend", note: null,
  }));
  // Same address/amount on Ethereum is a different fingerprint.
  assert.notEqual(bnbFp, oldRequestFingerprint({
    chain: "ethereum", asset: "ETH", amount: "0.01", address: ADDR, handle: "@friend", note: null,
  }));
});

test("M1 direct hash capture: signed hash lands on the prepared receipt before broadcast", () => {
  const store = kv();
  const rec = bnbReceipt();
  addPreparedReceipt(store, rec);
  // Capture at signing: status stays prepared (signed is not broadcast),
  // but the hash is saved, so a tab close or unknown broadcast outcome
  // still pairs the receipt with its transaction.
  const captured = captureSignedReceiptTx(store, rec, TX, { referenced: true });
  assert.equal(captured?.status, "prepared");
  assert.equal(captured?.tx, TX);
  const read = readRequestReceipts(store);
  assert.equal(read.kind === "ok" ? read.records[0]?.tx : null, TX);
  // Broadcast-unknown after capture: ambiguous WITH its tx, never bare.
  assert.deepEqual(receiptFailureStatus("broadcast-unknown", TX), { status: "ambiguous", tx: TX });
  const ambiguous = updateReceiptStatus(store, rec.id, "ambiguous", { tx: TX });
  assert.equal(ambiguous?.tx, TX);
  // Case-variant of the same hash is the same transaction (0x folds);
  // a genuinely different hash still refuses.
  const upper = `0x${"AB".repeat(32)}`;
  assert.equal(updateReceiptStatus(store, rec.id, "ambiguous", { tx: upper })?.tx, TX);
  assert.throws(
    () => updateReceiptStatus(store, rec.id, "confirmed", { tx: `0x${"cd".repeat(32)}` }),
    /different transaction/,
  );
  // Referenced capture failure throws so the signer aborts pre-broadcast;
  // the attempt is then failed-known with no tx (nothing was sent).
  const corrupt = kv({ [REQUEST_RECEIPTS_KEY]: "{corrupt" });
  assert.throws(() => captureSignedReceiptTx(corrupt, rec, TX, { referenced: true }), /nothing was sent/);
  assert.deepEqual(receiptFailureStatus("pre-broadcast", null), { status: "failed-known" });
  // Old no-reference link: capture failure returns null, payment may proceed.
  assert.equal(captureSignedReceiptTx(corrupt, bnbReceipt({ reference: null }), TX, { referenced: false }), null);
  // A receipt deleted between prepare and signing refuses referenced capture.
  assert.throws(() => captureSignedReceiptTx(kv(), rec, TX, { referenced: true }), /nothing was sent/);
});

test("review Lows: amount bounds, delete-all-active, per-chain caps, binding, minted reload, fresh review", () => {
  // Tampered amounts outside the codec bounds are untrusted records.
  assert.equal(validRequestReceipt(bnbReceipt({ amount: "999999" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ amount: "0.21" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ amount: "0.0001" })), false);
  assert.equal(validRequestReceipt(bnbReceipt({ amount: "0.2" })), true);
  assert.equal(validRequestReceipt(bnbReceipt({ amount: "0.001" })), true);
  assert.equal(validOutgoingRequest(bnbOutgoing({ amount: "999999" })), false);
  assert.equal(parseReceiptText(formatReceiptText(receiptTextFields(
    bnbReceipt({ status: "confirmed", tx: TX, amount: "999999" }),
  ))), null);

  // Delete removes every active receipt for the reference (guard clears),
  // leaving failed-known history and other references alone.
  const store = kv();
  addPreparedReceipt(store, bnbReceipt({ id: "a".repeat(24) }));
  updateReceiptStatus(store, "a".repeat(24), "ambiguous", { tx: TX });
  addPreparedReceipt(store, bnbReceipt({ id: "c".repeat(24) }), { allowSecond: true });
  const otherRef = mintRequestReference("BNB", fixedBytes(31));
  addPreparedReceipt(store, bnbReceipt({ id: "d".repeat(24), reference: otherRef }));
  assert.equal(removeActiveReceiptsForReference(store, REF), 2);
  const left = readRequestReceipts(store);
  assert.equal(left.kind === "ok" ? left.records.length : -1, 1);
  assert.equal(left.kind === "ok" ? left.records[0]?.reference : null, otherRef);

  // Caps are per chain: a full BNB store never evicts Solana/Ethereum records.
  const bnbReceipts = Array.from({ length: REQUEST_RECEIPTS_CAP }, (_, i) =>
    bnbReceipt({ id: i.toString(16).padStart(24, "0"), reference: mintRequestReference("BNB", fixedBytes(i + 60)) }));
  const capStore = kv({ [REQUEST_RECEIPTS_KEY]: JSON.stringify(bnbReceipts) });
  addPreparedReceipt(capStore, {
    v: 1, id: "f".repeat(24), reference: mintRequestReference("SOL", fixedBytes(3)), chain: "solana",
    asset: "SOL", amount: "0.25", mode: "direct", from: "11111111111111111111111111111113",
    to: "11111111111111111111111111111112", envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  addPreparedReceipt(capStore, {
    v: 1, id: "e".repeat(24), reference: mintRequestReference("ETH", fixedBytes(4)), chain: "ethereum",
    asset: "ETH", amount: "0.01", mode: "direct", from: FROM,
    to: ADDR, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  const capRead = readRequestReceipts(capStore);
  const capRecs = capRead.kind === "corrupt" ? [] : capRead.records;
  assert.equal(capRecs.filter((r) => r.chain === "bnb-chain").length, REQUEST_RECEIPTS_CAP);
  assert.equal(capRecs.filter((r) => r.chain === "solana").length, 1);
  assert.equal(capRecs.filter((r) => r.chain === "ethereum").length, 1);
  const bnbOutList = Array.from({ length: REQUEST_OUTGOING_CAP }, (_, i) =>
    bnbOutgoing({ reference: mintRequestReference("BNB", fixedBytes(i + 120)) }));
  const outStore = kv({ [REQUEST_OUTGOING_KEY]: JSON.stringify(bnbOutList) });
  addOutgoingRequest(outStore, {
    v: 1, reference: mintRequestReference("SOL", fixedBytes(3)), chain: "solana", asset: "SOL",
    amount: "0.25", handle: null, note: null, address: "11111111111111111111111111111112",
    mode: "direct", createdAt: NOW, expiresAt: EXP,
  });
  const outRead = readOutgoingRequests(outStore);
  const outRecs = outRead.kind === "corrupt" ? [] : outRead.records;
  assert.equal(outRecs.filter((r) => r.chain === "bnb-chain").length, REQUEST_OUTGOING_CAP);
  assert.equal(outRecs.filter((r) => r.chain === "solana").length, 1);

  // Stale receipt binding: only the same envelope/tx + reference renders.
  const sealRec = bnbReceipt({ mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, status: "confirmed", tx: TX });
  assert.equal(receiptForSeal(sealRec, ENVELOPE, REF), sealRec);
  assert.equal(receiptForSeal(sealRec, FROM, REF), null); // later made seal, different envelope
  assert.equal(receiptForSeal(sealRec, ENVELOPE, null), null);
  assert.equal(receiptForSeal(bnbReceipt(), ENVELOPE, REF), null); // direct receipt under a seal
  const directRec = bnbReceipt({ status: "confirmed", tx: TX });
  assert.equal(receiptForDirect(directRec, `0x${"AB".repeat(32)}`, REF), directRec);
  assert.equal(receiptForDirect(directRec, `0x${"cd".repeat(32)}`, REF), null);

  // Minted reload: exact fields adopt the saved outgoing reference;
  // changed, expired, or deleted records adopt nothing.
  const fields = { asset: "BNB" as const, amount: "0.01", handle: "@friend", note: "bar tab", address: ADDR.toLowerCase() };
  const adopted = mintedFromOutgoing([bnbOutgoing()], fields, NOW);
  assert.equal(adopted?.reference, REF);
  assert.equal(adopted?.expiresAt, EXP);
  assert.equal(mintedFromOutgoing([bnbOutgoing()], { ...fields, amount: "0.02" }, NOW), null);
  assert.equal(mintedFromOutgoing([bnbOutgoing()], fields, EXP + 1), null);
  assert.equal(mintedFromOutgoing([], fields, NOW), null);

  // A spent direct review can never confirm again; fresh review required.
  assert.equal(directReviewConfirmable({ busy: null, ambiguousHash: null, reviewSpent: false }), true);
  assert.equal(directReviewConfirmable({ busy: null, ambiguousHash: null, reviewSpent: true }), false);
  assert.equal(directReviewConfirmable({ busy: "direct-send", ambiguousHash: null, reviewSpent: false }), false);
  assert.equal(directReviewConfirmable({ busy: null, ambiguousHash: TX, reviewSpent: false }), false);
});

test("BNB sender wiring: mint-on-share, prepared pre-broadcast both doors, guards, no BTC wiring", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const sender = read("../../components/vela/bnb-claim-sender.tsx");
  const page = read("../../components/vela/claim-links-page.tsx");
  const practice = read("../../components/vela/practice-claim.tsx");
  const og = read("./claim-request-og.ts");
  // Mint-on-share frozen snapshot + outgoing + paste-match.
  assert.match(sender, /ensureMintedRequest\(mintedForReq \? minted : null,/);
  assert.match(sender, /chain: "bnb-chain", asset: "BNB"/);
  assert.match(sender, /Tap again to share this exact link/);
  assert.match(sender, /data-testid="bnb-request-outgoing"/);
  assert.match(sender, /matchReceiptText\(pasteReceipt, bnbOutgoing\)/);
  assert.doesNotMatch(sender, /verified paid/i);
  // Seal: prepared receipt BEFORE the claim record and before broadcast;
  // envelope hash captured in the signed-legs callback; confirmed on resolve.
  const seal = sender.slice(sender.indexOf("async function seal()"), sender.indexOf("function copyRecord"));
  assert.ok(seal.indexOf("prepareReceipt(") > -1 && seal.indexOf("prepareReceipt(") < seal.indexOf("addBnbClaimRecord(localStorage, pending.record)"));
  assert.ok(seal.indexOf("addBnbClaimRecord(localStorage, pending.record)") < seal.indexOf("signAndSendBnbClaimFund"));
  assert.match(seal, /moveReceipt\(receiptRec, "prepared", h\.envelopeHash\)/);
  assert.match(seal, /moveReceipt\(receiptRec, "confirmed", hashes\.envelopeHash\)/);
  assert.match(seal, /receiptFailureStatus\(stage, envelopeHash\)/);
  // Direct: prepared before the signer call; the signed hash is captured
  // on the prepared receipt in onSigned (pre-broadcast), broadcast moves
  // on onSent, confirmed on resolve. Stage starts pre-broadcast: only
  // onSigned success makes a failure ambiguous.
  const direct = sender.slice(sender.indexOf("async function confirmDirectPay"), sender.indexOf("function signRecall"));
  assert.ok(direct.indexOf("prepareReceipt(") > -1 && direct.indexOf("prepareReceipt(") < direct.indexOf("signAndSendBnb(directReview"));
  assert.match(direct, /let stage: ReceiptAttemptStage = "pre-broadcast";/);
  assert.match(direct, /captureSignedReceiptTx\(localStorage, receiptRec, hash, \{/);
  assert.ok(direct.indexOf("captureSignedReceiptTx") < direct.indexOf('stage = "broadcast-unknown"'));
  assert.match(direct, /setDirectReviewSpent\(true\);\s+const hash = await m\.signAndSendBnb\(directReview, onSent, onSigned\);/);
  assert.match(direct, /moveReceipt\(receiptRec, "broadcast", hash\)/);
  assert.match(direct, /moveReceipt\(receiptRec, "confirmed", hash\)/);
  assert.match(direct, /receiptFailureStatus\(stage, signedHash\)/);
  assert.match(direct, /if \(signedHash\) setDirectAmbiguous\(signedHash\);/);
  assert.doesNotMatch(sender, /reject\|denied\|cancel/);
  // Signer lane: onSigned(hash only) after signing + verifySigned, before
  // broadcast=true and before the raw-transaction RPC; a callback throw
  // aborts pre-broadcast. Only native BNB passes it; BEP-20 passes none.
  const mainnet = read("./mainnet.ts");
  const lane = mainnet.slice(
    mainnet.indexOf("async function signAndSendBnbLane"),
    mainnet.indexOf("export async function signAndSendBnb("),
  );
  assert.ok(lane.indexOf("args.onSigned?.(signed.hash);") > lane.indexOf("args.verifySigned(signed);"));
  assert.ok(lane.indexOf("args.onSigned?.(signed.hash);") < lane.indexOf("broadcast = true;"));
  assert.ok(lane.indexOf("args.onSigned?.(signed.hash);") < lane.indexOf("eth_sendRawTransaction"));
  assert.doesNotMatch(lane, /onSigned\?\.\(signed\.rawTx|onSigned\?\.\(signed\)/);
  const native = mainnet.slice(
    mainnet.indexOf("export async function signAndSendBnb("),
    mainnet.indexOf("export async function signAndSendBep20"),
  );
  assert.match(native, /onSent,\s+onSigned,/);
  const bep20 = mainnet.slice(
    mainnet.indexOf("export async function signAndSendBep20"),
    mainnet.indexOf("/* ---------------- BNB PancakeSwap"),
  );
  assert.doesNotMatch(bep20, /onSigned/);
  // Lows wiring: bound receipt renders, spent-review gate, delete-all,
  // minted adoption from the saved outgoing list.
  assert.match(sender, /receiptForSeal\(activeReceipt, made\.record\.id, requestFrom\?\.reference \?\? null\)/);
  assert.match(sender, /receiptForDirect\(activeReceipt, directPaid, requestFrom\.reference\)/);
  assert.match(sender, /directReviewConfirmable\(\{ busy, ambiguousHash: directAmbiguous, reviewSpent: directReviewSpent \}\)/);
  assert.match(sender, /removeActiveReceiptsForReference\(localStorage, requestFrom\.reference\)/);
  assert.match(sender, /mintedFromOutgoing\(outgoing, \{/);
  assert.match(page, /removeActiveReceiptsForReference\(localStorage, requestFrom\.reference\)/);
  // Guards hide both doors, re-arm, acks consumed once, refresh + reconcile.
  assert.match(sender, /requestDoorGuard\(\{/);
  assert.match(sender, /attemptInFlight = busy === "seal" \|\| busy === "direct-send"/);
  assert.match(sender, /setPayAgainAck\(false\);\s+setExpiredAck\(false\);/);
  assert.match(sender, /data-testid="bnb-request-already-paid"/);
  assert.match(sender, /data-testid="bnb-request-doors-blocked"/);
  assert.match(sender, /data-testid="bnb-request-expired"/);
  assert.match(sender, /Requests are not single-use/);
  assert.match(sender, /reconcileBnbSealReceipts\(localStorage, claimRecs\)/);
  assert.match(sender, /addEventListener\("storage", onStorage\)/);
  assert.match(sender, /DM this receipt with the sealed claim link, never instead of it/);
  assert.doesNotMatch(sender, /removeRequestReceipt\(localStorage, payerReceipts\[0\]/);
  // Fragment scrub for BNB requests; reference never in OG card code.
  assert.match(page, /window\.location\.hash\.startsWith\("#request-bnb&"\)/);
  assert.doesNotMatch(og, /reference|request-reference/);
  // Practice BNB simulated receipt, watermarked.
  assert.match(practice, /practiceReceiptText\(String\(PRACTICE_CLAIM_BNB\), "BNB"/);
  assert.match(practice, /network === "bnb" \? "practice-bnb-request-receipt"/);
  // Scope: BTC sender stays unwired in this sequential slice; explorer is
  // BscScan, never the invented lookalike.
  assert.doesNotMatch(read("../../components/vela/btc-claim-sender.tsx"), /request-reference/);
  assert.match(sender, /https:\/\/bscscan\.com\/tx\//);
  assert.doesNotMatch(sender, /bnberscan/);
});
