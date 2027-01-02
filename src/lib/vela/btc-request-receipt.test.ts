// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BTC request references/receipts (mirror of the reviewed ETH #596 /
 * BNB #597 slices, adapted to Bitcoin truth): fragment-only ref/exp
 * codec, shared device stores generalized to bitcoin/BTC, receipt
 * text/match honest states with broadcast-accepted NEVER rendered
 * confirmed, seal reconcile only from funding=confirmed, and sender
 * wiring guards. The only signer change is the txid-only onSigned
 * callback on the direct BTC lane (caps/fees/destinations untouched;
 * BTC claim caps min 0.00005, amount+reserve ≤0.002 BTC + 0.5
 * SOL-equiv, reserve ≤5000 sats, fee-free v1 all untouched);
 * GRAM stays unwired (deferred per B).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildBtcClaimRequestUrl, btcClaimRequestPostOnXUrl, decodeBtcClaimRequestHash,
  directReviewConfirmable, validateBtcClaimRequest,
} from "@/lib/vela/btc-claim-request";
import {
  REQUEST_OUTGOING_CAP, REQUEST_OUTGOING_KEY, REQUEST_RECEIPTS_CAP, REQUEST_RECEIPTS_KEY,
  addOutgoingRequest, addPreparedReceipt, captureSignedReceiptTx, ensureMintedRequest, formatReceiptText,
  matchReceiptText, mintRequestReference, mintedFromOutgoing, oldRequestFingerprint, parseReceiptText,
  practiceReceiptText, readOutgoingRequests, readRequestReceipts, receiptFailureStatus,
  receiptForDirect, receiptForSeal, receiptTextFields, reconcileBnbSealReceipts, reconcileBtcSealReceipts,
  reconcileEthSealReceipts, reconcileSealReceipts,
  removeActiveReceiptsForReference, updateReceiptStatus, validOutgoingRequest, validRequestReceipt,
  type OutgoingRequest, type RequestReceipt,
} from "@/lib/vela/request-reference";

const ADDR = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const FROM = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const ENVELOPE = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const LEGACY = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const TAPROOT = "bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297";
const TXID = "ab".repeat(32);
const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);
const EXP = NOW + 7 * 86_400_000;
const fixedBytes = (seed: number) => (n: number) =>
  new Uint8Array(Array.from({ length: n }, (_, i) => (seed + i * 37) & 0xff));
const REF = mintRequestReference("BTC", fixedBytes(9));

function kv(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    map,
  };
}
function btcOutgoing(patch: Partial<OutgoingRequest> = {}): OutgoingRequest {
  return {
    v: 1, reference: REF, chain: "bitcoin", asset: "BTC", amount: "0.0001", handle: "@friend",
    note: "bar tab", address: ADDR, mode: "direct", createdAt: NOW, expiresAt: EXP, ...patch,
  };
}
function btcReceipt(patch: Partial<RequestReceipt> = {}): RequestReceipt {
  return {
    v: 1, id: "b".repeat(24), reference: REF, chain: "bitcoin", asset: "BTC", amount: "0.0001",
    mode: "direct", from: FROM, to: ADDR, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

test("BTC codec: ref/exp fragment-only, query/card byte-identical, old links still decode", () => {
  const plain = validateBtcClaimRequest({ amount: "0.0001", handle: "friend", note: "bar tab", address: ADDR })!;
  assert.equal(plain.reference, null);
  assert.equal(plain.expiresAt, null);
  const withRef = validateBtcClaimRequest({
    amount: "0.0001", handle: "friend", note: "bar tab", address: ADDR, reference: REF, expiresAt: EXP, nowMs: NOW,
  })!;
  const plainUrl = buildBtcClaimRequestUrl(plain);
  const refUrl = buildBtcClaimRequestUrl(withRef);
  // Reference never rides the query/card/OG path.
  assert.equal(refUrl.split("#")[0], plainUrl.split("#")[0]);
  assert.doesNotMatch(refUrl.split("#")[0]!, /SP-BTC|ref=/);
  assert.match(refUrl, new RegExp(`#request-btc&.*ref=${REF}&exp=${EXP / 1000}`));
  assert.deepEqual(decodeBtcClaimRequestHash(new URL(refUrl).hash), { kind: "ok", request: withRef });
  // Old no-reference link decodes and pays with an honest no-reference receipt.
  assert.deepEqual(decodeBtcClaimRequestHash(new URL(plainUrl).hash), { kind: "ok", request: plain });
  const sealRef = validateBtcClaimRequest({ amount: "0.00005", reference: REF, expiresAt: EXP, nowMs: NOW })!;
  assert.deepEqual(
    decodeBtcClaimRequestHash(new URL(buildBtcClaimRequestUrl(sealRef)).hash),
    { kind: "ok", request: sealRef },
  );
  // X post intent binds the exact referenced request; a swapped fragment refuses.
  assert.match(btcClaimRequestPostOnXUrl(withRef, refUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
  const otherRef = mintRequestReference("BTC", fixedBytes(21));
  assert.throws(
    () => btcClaimRequestPostOnXUrl(withRef, refUrl.replace(REF, otherRef)),
    /Not a request link/,
  );
});

test("BTC codec adversarial: duplicate/unknown/unpaired/cross-tag/bad-checksum/oversize refuse whole", () => {
  const solRef = mintRequestReference("SOL", fixedBytes(9));
  const ethRef = mintRequestReference("ETH", fixedBytes(9));
  const bnbRef = mintRequestReference("BNB", fixedBytes(9));
  const exp = String(EXP / 1000);
  for (const hash of [
    `#request-btc&amount=0.0001&ref=${REF}&ref=${REF}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${REF}&exp=${exp}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${REF}`, // unpaired: no silent downgrade
    `#request-btc&amount=0.0001&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${solRef}&exp=${exp}`, // cross-asset tag
    `#request-btc&amount=0.0001&ref=${ethRef}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${bnbRef}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${REF.toLowerCase()}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${REF.slice(0, -1)}${REF.endsWith("0") ? "1" : "0"}&exp=${exp}`,
    `#request-btc&amount=0.0001&ref=${REF}&exp=soon`,
    `#request-btc&amount=0.0001&ref=${REF}&exp=${exp}&admin=1`,
    `#request-btc&amount=0.0001&ref=${REF}&exp=999999999999`, // absurd expiry
    `#request-btc&amount=${"0".repeat(2100)}`, // oversize fragment
  ]) assert.equal(decodeBtcClaimRequestHash(hash).kind, "invalid", hash);
  // Builder fail-closed on unpaired / wrong-asset reference.
  const plain = validateBtcClaimRequest({ amount: "0.0001" })!;
  assert.throws(() => buildBtcClaimRequestUrl({ ...plain, reference: REF }), /could not be shared/);
  assert.throws(() => buildBtcClaimRequestUrl({ ...plain, expiresAt: EXP }), /could not be shared/);
  for (const wrong of [solRef, ethRef, bnbRef]) {
    assert.throws(
      () => buildBtcClaimRequestUrl({ ...plain, reference: wrong, expiresAt: EXP }),
      /could not be shared/,
    );
  }
});

test("shared stores: BTC records valid, chain/asset/address/txid tampering untrusted, cross-mode refusal", () => {
  assert.equal(validOutgoingRequest(btcOutgoing()), true);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: LEGACY })), true);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: TAPROOT })), true);
  assert.equal(validOutgoingRequest(btcOutgoing({ chain: "solana" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ chain: "ethereum" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ chain: "bnb-chain" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ asset: "SOL" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ asset: "ETH" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ asset: "BNB" })), false);
  // Checksum-mutated bech32 and legacy addresses are untrusted, never guard inputs.
  assert.equal(validOutgoingRequest(btcOutgoing({ address: `${ADDR.slice(0, -1)}q` })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: `${LEGACY.slice(0, -1)}b` })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: `0x${"11".repeat(20)}` })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: "11111111111111111111111111111112" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ address: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty" })), false);
  assert.equal(validOutgoingRequest(btcOutgoing({ mode: "seal" })), false); // seal carries no address
  assert.equal(validRequestReceipt(btcReceipt()), true);
  assert.equal(validRequestReceipt(btcReceipt({ chain: "solana" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ chain: "ethereum" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ asset: "BNB" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ tx: `0x${"ab".repeat(32)}` })), false); // EVM hash on BTC receipt
  assert.equal(validRequestReceipt(btcReceipt({ tx: "AB".repeat(32) })), false); // txid is canonical lowercase
  assert.equal(validRequestReceipt(btcReceipt({ tx: "5".repeat(88) })), false); // Solana sig
  assert.equal(validRequestReceipt(btcReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: FROM,
  })), false); // claim record id must be the envelope
  assert.equal(validRequestReceipt(btcReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
  })), true);

  const store = kv();
  addOutgoingRequest(store, btcOutgoing());
  const outState = readOutgoingRequests(store);
  assert.equal(outState.kind === "ok" ? outState.records.length : -1, 1);
  addPreparedReceipt(store, btcReceipt());
  // Cross-mode: sealing after a direct prepared receipt for the same
  // reference refuses at write time (stale second tab cannot double-pay).
  assert.throws(
    () => addPreparedReceipt(store, btcReceipt({
      id: "c".repeat(24), mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
    })),
    /already exists/,
  );
  // Pay-again acknowledgement writes the second receipt under the same reference.
  addPreparedReceipt(store, btcReceipt({ id: "c".repeat(24) }), { allowSecond: true });
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records.length : -1, 2);
  // Status moves bind the BTC txid shape; an EVM hash refuses.
  assert.throws(() => updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: `0x${"ab".repeat(32)}` }), /could not be saved/);
  const moved = updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: TXID });
  assert.equal(moved?.status, "broadcast");
  assert.equal(moved?.tx, TXID);
});

test("BTC receipt text round-trips; secret-shaped and cross-chain text refuses; broadcast is not confirmed", () => {
  const broadcast = btcReceipt({ status: "broadcast", tx: TXID, updatedAt: NOW + 1000 });
  const text = formatReceiptText(receiptTextFields(broadcast));
  assert.match(text, /Chain: Bitcoin/);
  assert.match(text, /Amount: 0\.0001 BTC/);
  assert.match(text, /Status: broadcast/);
  assert.doesNotMatch(text, /bar tab|https?:|#request|#claim|x1m[A-Za-z0-9_-]{43}|SPT1-/);
  const parsed = parseReceiptText(text);
  assert.equal(parsed?.chain, "bitcoin");
  assert.equal(parsed?.asset, "BTC");
  assert.equal(parsed?.tx, TXID);
  assert.equal(parsed?.status, "broadcast");
  // Cross-chain label/amount pairings refuse whole.
  assert.equal(parseReceiptText(text.replace("Chain: Bitcoin", "Chain: Solana")), null);
  assert.equal(parseReceiptText(text.replace("Amount: 0.0001 BTC", "Amount: 0.0001 SOL")), null);
  assert.equal(parseReceiptText(text.replace("Chain: Bitcoin", "Chain: Ethereum")), null);
  assert.equal(parseReceiptText(text.replace("Amount: 0.0001 BTC", "Amount: 0.0001 ETH")), null);
  assert.equal(parseReceiptText(text.replace("Chain: Bitcoin", "Chain: BNB Chain")), null);
  assert.equal(parseReceiptText(text.replace(TXID, `0x${TXID}`)), null);
  assert.equal(parseReceiptText(text.replace(ADDR, `${ADDR.slice(0, -1)}q`)), null); // bad checksum destination
  // Claim secrets refuse whole: BTC x1m fragment, SPT1 take-back code,
  // and the ETH/BNB twins.
  assert.equal(parseReceiptText(`${text}\nx1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(`${text}\ne1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(`${text}\nb1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(text.replace("From:", "From: SPT1-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX #")), null);

  const saved = [btcOutgoing()];
  // Broadcast matches as broadcast, confirmed matches as confirmed: the
  // two states are never blurred into one "paid".
  const broadcastMatch = matchReceiptText(text, saved);
  assert.equal(broadcastMatch.kind, "matches");
  assert.equal(broadcastMatch.kind === "matches" ? broadcastMatch.status : null, "broadcast");
  const confirmedText = formatReceiptText(receiptTextFields(
    btcReceipt({ status: "confirmed", tx: TXID }),
  ));
  const confirmedMatch = matchReceiptText(confirmedText, saved);
  assert.equal(confirmedMatch.kind, "matches");
  assert.equal(confirmedMatch.kind === "matches" ? confirmedMatch.status : null, "confirmed");
  // Bech32 destination case-fold: uppercase bc1 is the same address.
  const upper = formatReceiptText(receiptTextFields(btcReceipt({
    status: "confirmed", tx: TXID, to: ADDR.toUpperCase(),
  })));
  assert.equal(matchReceiptText(upper, saved).kind, "matches");
  // Status-blind matching is refused: prepared/ambiguous/failed-known are
  // named non-match states, never "matches".
  for (const status of ["prepared", "ambiguous", "failed-known"] as const) {
    const t = formatReceiptText(receiptTextFields(btcReceipt({
      status, tx: status === "prepared" ? null : TXID,
    })));
    assert.equal(matchReceiptText(t, saved).kind, status, status);
  }
  const wrongAmount = formatReceiptText(receiptTextFields(btcReceipt({
    status: "confirmed", tx: TXID, amount: "0.0002",
  })));
  assert.equal(matchReceiptText(wrongAmount, saved).kind, "fields-mismatch");
  const wrongTo = formatReceiptText(receiptTextFields(btcReceipt({
    status: "confirmed", tx: TXID, to: FROM,
  })));
  assert.equal(matchReceiptText(wrongTo, saved).kind, "fields-mismatch");
  assert.equal(matchReceiptText(text, []).kind, "no-saved");
  // Seal-back receipt (broadcast) matches a direct-offered request as
  // broadcast, never upgraded to confirmed by matching.
  const sealText = formatReceiptText(receiptTextFields(btcReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, status: "broadcast", tx: TXID,
  })));
  const sealMatch = matchReceiptText(sealText, saved);
  assert.equal(sealMatch.kind, "matches");
  assert.equal(sealMatch.kind === "matches" ? sealMatch.status : null, "broadcast");
  // Practice BTC receipt is watermarked and never parses as real.
  const practice = practiceReceiptText("0.0001", "BTC", NOW, fixedBytes(4));
  assert.match(practice, /PRACTICE Chain: Bitcoin/);
  assert.match(practice, /SP-BTC-/);
  assert.equal(parseReceiptText(practice), null);
});

test("BTC seal reconcile: only funding=confirmed upgrades; broadcast/pending/other chains never do", () => {
  const store = kv();
  addPreparedReceipt(store, btcReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, tx: TXID,
  }));
  // Txid saved pre-broadcast + funding pending: still prepared.
  assert.equal(reconcileBtcSealReceipts(store, [{ id: ENVELOPE, funding: "pending", fundingTxid: TXID }], NOW + 1), 0);
  // Broadcast-accepted is NOT confirmed: funding broadcast never upgrades.
  assert.equal(reconcileBtcSealReceipts(store, [{ id: ENVELOPE, funding: "broadcast", fundingTxid: TXID }], NOW + 2), 0);
  const broadcastState = readRequestReceipts(store);
  assert.equal(broadcastState.kind === "ok" ? broadcastState.records[0]?.status : null, "prepared");
  // Wrong envelope / mismatched txid never upgrade.
  assert.equal(reconcileBtcSealReceipts(store, [{ id: FROM, funding: "confirmed", fundingTxid: TXID }], NOW + 3), 0);
  assert.equal(reconcileBtcSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", fundingTxid: "cd".repeat(32) }], NOW + 4), 0);
  // ETH/BNB/Solana reconcile ignore BTC receipts entirely.
  assert.equal(reconcileEthSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: `0x${TXID}` }], NOW + 5), 0);
  assert.equal(reconcileBnbSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: `0x${TXID}` }], NOW + 5), 0);
  assert.equal(reconcileSealReceipts(store, [{ id: ENVELOPE, fundingSignature: "5".repeat(88) }], NOW + 5), 0);
  // Confirmed funding on the claim record: upgrades with the funding txid.
  assert.equal(reconcileBtcSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", fundingTxid: TXID }], NOW + 6), 1);
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records[0]?.status : null, "confirmed");
  assert.equal(recs.kind === "ok" ? recs.records[0]?.tx : null, TXID);
  // BTC reconcile ignores an ETH receipt even with a confirmed BTC record.
  const ethStore = kv();
  const ethEnvelope = `0x${"11".repeat(20)}`;
  addPreparedReceipt(ethStore, {
    v: 1, id: "e".repeat(24), reference: mintRequestReference("ETH", fixedBytes(4)), chain: "ethereum",
    asset: "ETH", amount: "0.01", mode: "seal", from: `0x${"22".repeat(20)}`, to: null,
    envelope: ethEnvelope, claimRecordId: ethEnvelope, tx: `0x${TXID}`,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  assert.equal(reconcileBtcSealReceipts(ethStore, [{ id: ENVELOPE, funding: "confirmed", fundingTxid: TXID }], NOW + 7), 0);
});

test("mint snapshot + old-link fingerprint are chain-bound", () => {
  const fields = { asset: "BTC" as const, amount: "0.0001", handle: "@friend", note: null, address: ADDR };
  const minted = ensureMintedRequest(null, fields, { nowMs: NOW, takenReferences: new Set() });
  assert.match(minted.reference, /^SP-BTC-/);
  assert.equal(ensureMintedRequest(minted, fields, { nowMs: NOW, takenReferences: new Set() }), minted);
  const changed = ensureMintedRequest(minted, { ...fields, amount: "0.0002" }, { nowMs: NOW, takenReferences: new Set() });
  assert.notEqual(changed.snapshot, minted.snapshot);
  const btcFp = oldRequestFingerprint({
    chain: "bitcoin", asset: "BTC", amount: "0.0001", address: ADDR, handle: "@friend", note: null,
  });
  // Bech32 case folds; Solana chain and legacy case do not.
  assert.equal(btcFp, oldRequestFingerprint({
    chain: "bitcoin", asset: "BTC", amount: "0.0001", address: ADDR.toUpperCase(), handle: "@friend", note: null,
  }));
  assert.notEqual(btcFp, oldRequestFingerprint({
    asset: "BTC", amount: "0.0001", address: ADDR, handle: "@friend", note: null,
  }));
  assert.notEqual(
    oldRequestFingerprint({ chain: "bitcoin", asset: "BTC", amount: "0.0001", address: LEGACY, handle: null, note: null }),
    oldRequestFingerprint({ chain: "bitcoin", asset: "BTC", amount: "0.0001", address: LEGACY.toLowerCase(), handle: null, note: null }),
  );
});

test("direct txid capture: signed txid lands on the prepared receipt before broadcast", () => {
  const store = kv();
  const rec = btcReceipt();
  addPreparedReceipt(store, rec);
  // Capture at signing: status stays prepared (signed is not broadcast),
  // but the txid is saved, so a tab close or unknown broadcast outcome
  // still pairs the receipt with its transaction.
  const captured = captureSignedReceiptTx(store, rec, TXID, { referenced: true });
  assert.equal(captured?.status, "prepared");
  assert.equal(captured?.tx, TXID);
  const read = readRequestReceipts(store);
  assert.equal(read.kind === "ok" ? read.records[0]?.tx : null, TXID);
  // Broadcast-unknown after capture: ambiguous WITH its txid, never bare.
  assert.deepEqual(receiptFailureStatus("broadcast-unknown", TXID), { status: "ambiguous", tx: TXID });
  const ambiguous = updateReceiptStatus(store, rec.id, "ambiguous", { tx: TXID });
  assert.equal(ambiguous?.tx, TXID);
  // A genuinely different txid still refuses; uppercase is not canonical.
  assert.throws(
    () => updateReceiptStatus(store, rec.id, "confirmed", { tx: "cd".repeat(32) }),
    /different transaction/,
  );
  assert.throws(
    () => captureSignedReceiptTx(store, rec, "AB".repeat(32), { referenced: true }),
    /nothing was sent/,
  );
  // Referenced capture failure throws so the signer aborts pre-broadcast;
  // the attempt is then failed-known with no tx (nothing was sent).
  const corrupt = kv({ [REQUEST_RECEIPTS_KEY]: "{corrupt" });
  assert.throws(() => captureSignedReceiptTx(corrupt, rec, TXID, { referenced: true }), /nothing was sent/);
  assert.deepEqual(receiptFailureStatus("pre-broadcast", null), { status: "failed-known" });
  // Old no-reference link: capture failure returns null, payment may proceed.
  assert.equal(captureSignedReceiptTx(corrupt, btcReceipt({ reference: null }), TXID, { referenced: false }), null);
  // A receipt deleted between prepare and signing refuses referenced capture.
  assert.throws(() => captureSignedReceiptTx(kv(), rec, TXID, { referenced: true }), /nothing was sent/);
});

test("amount bounds, delete-all-active, per-chain caps, binding, minted reload, fresh review", () => {
  // Tampered amounts outside the codec bounds (0.00005–0.002 BTC) are untrusted.
  assert.equal(validRequestReceipt(btcReceipt({ amount: "999999" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ amount: "0.0021" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ amount: "0.00004" })), false);
  assert.equal(validRequestReceipt(btcReceipt({ amount: "0.002" })), true);
  assert.equal(validRequestReceipt(btcReceipt({ amount: "0.00005" })), true);
  assert.equal(validOutgoingRequest(btcOutgoing({ amount: "999999" })), false);
  assert.equal(parseReceiptText(formatReceiptText(receiptTextFields(
    btcReceipt({ status: "confirmed", tx: TXID, amount: "999999" }),
  ))), null);

  // Delete removes every active receipt for the reference (guard clears),
  // leaving failed-known history and other references alone.
  const store = kv();
  addPreparedReceipt(store, btcReceipt({ id: "a".repeat(24) }));
  updateReceiptStatus(store, "a".repeat(24), "broadcast", { tx: TXID });
  addPreparedReceipt(store, btcReceipt({ id: "c".repeat(24) }), { allowSecond: true });
  const otherRef = mintRequestReference("BTC", fixedBytes(31));
  addPreparedReceipt(store, btcReceipt({ id: "d".repeat(24), reference: otherRef }));
  assert.equal(removeActiveReceiptsForReference(store, REF), 2);
  const left = readRequestReceipts(store);
  assert.equal(left.kind === "ok" ? left.records.length : -1, 1);
  assert.equal(left.kind === "ok" ? left.records[0]?.reference : null, otherRef);

  // Caps are per chain: a full BTC store never evicts Solana/ETH/BNB records.
  const btcReceipts = Array.from({ length: REQUEST_RECEIPTS_CAP }, (_, i) =>
    btcReceipt({ id: i.toString(16).padStart(24, "0"), reference: mintRequestReference("BTC", fixedBytes(i + 60)) }));
  const capStore = kv({ [REQUEST_RECEIPTS_KEY]: JSON.stringify(btcReceipts) });
  addPreparedReceipt(capStore, {
    v: 1, id: "f".repeat(24), reference: mintRequestReference("SOL", fixedBytes(3)), chain: "solana",
    asset: "SOL", amount: "0.25", mode: "direct", from: "11111111111111111111111111111113",
    to: "11111111111111111111111111111112", envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  addPreparedReceipt(capStore, {
    v: 1, id: "e".repeat(24), reference: mintRequestReference("ETH", fixedBytes(4)), chain: "ethereum",
    asset: "ETH", amount: "0.01", mode: "direct", from: `0x${"22".repeat(20)}`,
    to: `0x${"33".repeat(20)}`, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  addPreparedReceipt(capStore, {
    v: 1, id: "d".repeat(24), reference: mintRequestReference("BNB", fixedBytes(5)), chain: "bnb-chain",
    asset: "BNB", amount: "0.01", mode: "direct", from: `0x${"22".repeat(20)}`,
    to: `0x${"33".repeat(20)}`, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW,
  });
  const capRead = readRequestReceipts(capStore);
  const capRecs = capRead.kind === "corrupt" ? [] : capRead.records;
  assert.equal(capRecs.filter((r) => r.chain === "bitcoin").length, REQUEST_RECEIPTS_CAP);
  assert.equal(capRecs.filter((r) => r.chain === "solana").length, 1);
  assert.equal(capRecs.filter((r) => r.chain === "ethereum").length, 1);
  assert.equal(capRecs.filter((r) => r.chain === "bnb-chain").length, 1);
  const btcOutList = Array.from({ length: REQUEST_OUTGOING_CAP }, (_, i) =>
    btcOutgoing({ reference: mintRequestReference("BTC", fixedBytes(i + 120)) }));
  const outStore = kv({ [REQUEST_OUTGOING_KEY]: JSON.stringify(btcOutList) });
  addOutgoingRequest(outStore, {
    v: 1, reference: mintRequestReference("BNB", fixedBytes(3)), chain: "bnb-chain", asset: "BNB",
    amount: "0.01", handle: null, note: null, address: `0x${"33".repeat(20)}`,
    mode: "direct", createdAt: NOW, expiresAt: EXP,
  });
  const outRead = readOutgoingRequests(outStore);
  const outRecs = outRead.kind === "corrupt" ? [] : outRead.records;
  assert.equal(outRecs.filter((r) => r.chain === "bitcoin").length, REQUEST_OUTGOING_CAP);
  assert.equal(outRecs.filter((r) => r.chain === "bnb-chain").length, 1);

  // Stale receipt binding: only the same envelope/txid + reference renders.
  const sealRec = btcReceipt({ mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, status: "broadcast", tx: TXID });
  assert.equal(receiptForSeal(sealRec, ENVELOPE, REF), sealRec);
  assert.equal(receiptForSeal(sealRec, FROM, REF), null);
  assert.equal(receiptForSeal(sealRec, ENVELOPE, null), null);
  assert.equal(receiptForSeal(btcReceipt(), ENVELOPE, REF), null);
  const directRec = btcReceipt({ status: "broadcast", tx: TXID });
  assert.equal(receiptForDirect(directRec, TXID, REF), directRec);
  assert.equal(receiptForDirect(directRec, "cd".repeat(32), REF), null);

  // Minted reload: exact fields adopt the saved outgoing reference;
  // changed, expired, or deleted records adopt nothing.
  const fields = { asset: "BTC" as const, amount: "0.0001", handle: "@friend", note: "bar tab", address: ADDR.toUpperCase() };
  const adopted = mintedFromOutgoing([btcOutgoing()], fields, NOW);
  assert.equal(adopted?.reference, REF);
  assert.equal(adopted?.expiresAt, EXP);
  assert.equal(mintedFromOutgoing([btcOutgoing()], { ...fields, amount: "0.0002" }, NOW), null);
  assert.equal(mintedFromOutgoing([btcOutgoing()], fields, EXP + 1), null);
  assert.equal(mintedFromOutgoing([], fields, NOW), null);

  // A spent direct review can never confirm again; fresh review required.
  assert.equal(directReviewConfirmable({ busy: null, ambiguousTxid: null, reviewSpent: false }), true);
  assert.equal(directReviewConfirmable({ busy: null, ambiguousTxid: null, reviewSpent: true }), false);
  assert.equal(directReviewConfirmable({ busy: "direct-send", ambiguousTxid: null, reviewSpent: false }), false);
  assert.equal(directReviewConfirmable({ busy: null, ambiguousTxid: TXID, reviewSpent: false }), false);
});

test("BTC sender wiring: mint-on-share, prepared pre-broadcast both doors, broadcast never confirmed, guards", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const sender = read("../../components/vela/btc-claim-sender.tsx");
  const page = read("../../components/vela/claim-links-page.tsx");
  const practice = read("../../components/vela/practice-claim.tsx");
  const og = read("./claim-request-og.ts");
  // Mint-on-share frozen snapshot + outgoing + paste-match.
  assert.match(sender, /ensureMintedRequest\(mintedForReq \? minted : null,/);
  assert.match(sender, /chain: "bitcoin", asset: "BTC"/);
  assert.match(sender, /Tap again to share this exact link/);
  assert.match(sender, /data-testid="btc-request-outgoing"/);
  assert.match(sender, /matchReceiptText\(pasteReceipt, btcOutgoing\)/);
  assert.match(sender, /matchResult\.status === "broadcast"/);
  assert.match(sender, /broadcast — not yet confirmed on Bitcoin/);
  assert.doesNotMatch(sender, /verified paid/i);
  // Seal: prepared receipt BEFORE the claim record and before broadcast;
  // funding txid captured in the signed callback (capture failure aborts
  // pre-broadcast); success moves to broadcast, NEVER confirmed.
  const seal = sender.slice(sender.indexOf("async function seal()"), sender.indexOf("function copyRecord"));
  assert.ok(seal.indexOf("prepareReceipt(") > -1 && seal.indexOf("prepareReceipt(") < seal.indexOf("addBtcClaimRecord(localStorage, pending.record)"));
  assert.ok(seal.indexOf("addBtcClaimRecord(localStorage, pending.record)") < seal.indexOf("signAndSendBtcClaimFund"));
  assert.match(seal, /captureSignedReceiptTx\(localStorage, receiptRec, h\.fundingTxid, \{/);
  assert.ok(seal.indexOf("captureSignedReceiptTx") < seal.indexOf('stage = "broadcast-unknown"'));
  assert.match(seal, /moveReceipt\(receiptRec, "broadcast", result\.txid\)/);
  assert.doesNotMatch(seal, /moveReceipt\(receiptRec, "confirmed"/);
  assert.match(seal, /receiptFailureStatus\(stage, fundingTxid\)/);
  // Direct: prepared before the signer call; the signed txid is captured
  // on the prepared receipt in onSigned (pre-broadcast), broadcast moves
  // on onSent, and confirmed only on the signer's confirmed flag.
  const direct = sender.slice(sender.indexOf("async function confirmDirectPay"), sender.indexOf("function signRecall"));
  assert.ok(direct.indexOf("prepareReceipt(") > -1 && direct.indexOf("prepareReceipt(") < direct.indexOf("signAndSendBtc(directReview"));
  assert.match(direct, /let stage: ReceiptAttemptStage = "pre-broadcast";/);
  assert.match(direct, /captureSignedReceiptTx\(localStorage, receiptRec, txid, \{/);
  assert.ok(direct.indexOf("captureSignedReceiptTx") < direct.indexOf('stage = "broadcast-unknown"'));
  assert.match(direct, /setDirectReviewSpent\(true\);\s+const result = await m\.signAndSendBtc\(directReview, onSent, onSigned\);/);
  assert.match(direct, /moveReceipt\(receiptRec, "broadcast", txid\)/);
  assert.match(direct, /moveReceipt\(receiptRec, result\.confirmed \? "confirmed" : "broadcast", result\.txid\)/);
  assert.match(direct, /receiptFailureStatus\(stage, signedTxid\)/);
  assert.match(direct, /if \(signedTxid\) setDirectAmbiguous\(signedTxid\);/);
  assert.doesNotMatch(sender, /reject\|denied\|cancel/);
  // Signer lane: onSigned(txid only) after signing, before broadcast=true
  // and before the broadcast RPC; a callback throw aborts pre-broadcast
  // (catch clears the armed lock + intent while broadcast is false).
  const mainnet = read("./mainnet.ts");
  const lane = mainnet.slice(
    mainnet.indexOf("export async function signAndSendBtc("),
    mainnet.indexOf("/* ---------------- BTC claim link funding"),
  );
  assert.ok(lane.indexOf("onSigned?.(signed.txid);") > lane.indexOf("const signed = await signBtcTransfer({"));
  assert.ok(lane.indexOf("onSigned?.(signed.txid);") < lane.indexOf("broadcast = true;"));
  assert.ok(lane.indexOf("onSigned?.(signed.txid);") < lane.indexOf('btcApi("primary", "broadcast"'));
  assert.doesNotMatch(lane, /onSigned\?\.\(signed\.rawTx|onSigned\?\.\(signed\)/);
  assert.match(lane, /if \(!broadcast\) \{\s+writeBtcLockFor\(p\.intentId, \{ kind: "idle" \}\);\s+usedBtcIntents\.delete\(p\.intentId\);/);
  // Lows wiring: bound receipt renders, spent-review gate, delete-all,
  // minted adoption from the saved outgoing list.
  assert.match(sender, /receiptForSeal\(activeReceipt, made\.record\.id, requestFrom\?\.reference \?\? null\)/);
  assert.match(sender, /receiptForDirect\(activeReceipt, directPaid\.txid, requestFrom\.reference\)/);
  assert.match(sender, /directReviewConfirmable\(\{ busy, ambiguousTxid: directAmbiguous, reviewSpent: directReviewSpent \}\)/);
  assert.match(sender, /removeActiveReceiptsForReference\(localStorage, requestFrom\.reference\)/);
  assert.match(sender, /mintedFromOutgoing\(outgoing, \{/);
  // Guards hide both doors, re-arm, acks consumed once, refresh + reconcile.
  assert.match(sender, /requestDoorGuard\(\{/);
  assert.match(sender, /attemptInFlight = busy === "seal" \|\| busy === "direct-send"/);
  assert.match(sender, /setPayAgainAck\(false\);\s+setExpiredAck\(false\);/);
  assert.match(sender, /data-testid="btc-request-already-paid"/);
  assert.match(sender, /data-testid="btc-request-doors-blocked"/);
  assert.match(sender, /data-testid="btc-request-expired"/);
  assert.match(sender, /Requests are not single-use/);
  assert.match(sender, /Broadcast accepted is not confirmed yet/);
  assert.match(sender, /reconcileBtcSealReceipts\(localStorage, claimRecs\)/);
  assert.match(sender, /addEventListener\("storage", onStorage\)/);
  assert.match(sender, /DM this receipt with the sealed claim link, never instead of it/);
  assert.doesNotMatch(sender, /removeRequestReceipt\(localStorage, payerReceipts\[0\]/);
  // Fragment scrub for BTC requests (incl. invalid); reference never in OG.
  assert.match(page, /window\.location\.hash\.startsWith\("#request-btc&"\)/);
  assert.doesNotMatch(og, /reference|request-reference/);
  // Practice BTC simulated receipt, watermarked.
  assert.match(practice, /practiceReceiptText\(String\(PRACTICE_CLAIM_BTC\), "BTC"/);
  assert.match(practice, /network === "btc" \? "practice-btc-request-receipt"/);
  // Explorer is mempool.space, pinned from the BTC receiver/receive surface.
  assert.match(sender, /https:\/\/mempool\.space\/tx\//);
});
