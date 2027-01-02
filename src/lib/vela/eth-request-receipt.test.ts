// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH request references/receipts (mirror of the reviewed Solana slice):
 * fragment-only ref/exp codec, shared device stores generalized to
 * ethereum/ETH, receipt text/match honest states, seal reconcile from the
 * confirmed claim record, and sender wiring guards. No signer/cap/fee
 * surface is touched; BNB/BTC/GRAM stay unwired in this slice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildEthClaimRequestUrl, decodeEthClaimRequestHash, ethClaimRequestPostOnXUrl,
  validateEthClaimRequest,
} from "@/lib/vela/eth-claim-request";
import {
  addOutgoingRequest, addPreparedReceipt, ensureMintedRequest, formatReceiptText,
  matchReceiptText, mintRequestReference, oldRequestFingerprint, parseReceiptText,
  practiceReceiptText, readOutgoingRequests, readRequestReceipts,
  receiptTextFields, reconcileEthSealReceipts, reconcileSealReceipts,
  updateReceiptStatus, validOutgoingRequest, validRequestReceipt,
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
const REF = mintRequestReference("ETH", fixedBytes(9));

function kv(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    map,
  };
}
function ethOutgoing(patch: Partial<OutgoingRequest> = {}): OutgoingRequest {
  return {
    v: 1, reference: REF, chain: "ethereum", asset: "ETH", amount: "0.01", handle: "@friend",
    note: "bar tab", address: ADDR, mode: "direct", createdAt: NOW, expiresAt: EXP, ...patch,
  };
}
function ethReceipt(patch: Partial<RequestReceipt> = {}): RequestReceipt {
  return {
    v: 1, id: "b".repeat(24), reference: REF, chain: "ethereum", asset: "ETH", amount: "0.01",
    mode: "direct", from: FROM, to: ADDR, envelope: null, claimRecordId: null, tx: null,
    status: "prepared", fingerprint: null, createdAt: NOW, updatedAt: NOW, ...patch,
  };
}

test("ETH codec: ref/exp fragment-only, query/card byte-identical, old links still decode", () => {
  const plain = validateEthClaimRequest({ amount: "0.01", handle: "friend", note: "bar tab", address: ADDR })!;
  assert.equal(plain.reference, null);
  assert.equal(plain.expiresAt, null);
  const withRef = validateEthClaimRequest({
    amount: "0.01", handle: "friend", note: "bar tab", address: ADDR, reference: REF, expiresAt: EXP, nowMs: NOW,
  })!;
  const plainUrl = buildEthClaimRequestUrl(plain);
  const refUrl = buildEthClaimRequestUrl(withRef);
  // Reference never rides the query/card/OG path.
  assert.equal(refUrl.split("#")[0], plainUrl.split("#")[0]);
  assert.doesNotMatch(refUrl.split("#")[0]!, /SP-ETH|ref=/);
  assert.match(refUrl, new RegExp(`#request-eth&.*ref=${REF}&exp=${EXP / 1000}`));
  assert.deepEqual(decodeEthClaimRequestHash(new URL(refUrl).hash), { kind: "ok", request: withRef });
  // Old no-reference link decodes and pays with an honest no-reference receipt.
  assert.deepEqual(decodeEthClaimRequestHash(new URL(plainUrl).hash), { kind: "ok", request: plain });
  const sealRef = validateEthClaimRequest({ amount: "0.001", reference: REF, expiresAt: EXP, nowMs: NOW })!;
  assert.deepEqual(
    decodeEthClaimRequestHash(new URL(buildEthClaimRequestUrl(sealRef)).hash),
    { kind: "ok", request: sealRef },
  );
  // X post intent binds the exact referenced request; a swapped fragment refuses.
  assert.match(ethClaimRequestPostOnXUrl(withRef, refUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
  const otherRef = mintRequestReference("ETH", fixedBytes(21));
  assert.throws(
    () => ethClaimRequestPostOnXUrl(withRef, refUrl.replace(REF, otherRef)),
    /Not a request link/,
  );
});

test("ETH codec adversarial: duplicate/unknown/unpaired/cross-asset/bad-checksum refuse whole", () => {
  const solRef = mintRequestReference("SOL", fixedBytes(9));
  const exp = String(EXP / 1000);
  for (const hash of [
    `#request-eth&amount=0.01&ref=${REF}&ref=${REF}&exp=${exp}`,
    `#request-eth&amount=0.01&ref=${REF}&exp=${exp}&exp=${exp}`,
    `#request-eth&amount=0.01&ref=${REF}`, // unpaired: no silent downgrade
    `#request-eth&amount=0.01&exp=${exp}`,
    `#request-eth&amount=0.01&ref=${solRef}&exp=${exp}`, // cross-asset tag
    `#request-eth&amount=0.01&ref=${REF.toLowerCase()}&exp=${exp}`,
    `#request-eth&amount=0.01&ref=${REF.slice(0, -1)}${REF.endsWith("0") ? "1" : "0"}&exp=${exp}`,
    `#request-eth&amount=0.01&ref=${REF}&exp=soon`,
    `#request-eth&amount=0.01&ref=${REF}&exp=${exp}&admin=1`,
    `#request-eth&amount=0.01&ref=${REF}&exp=999999999999`, // absurd expiry
    `#request-eth&amount=${"0".repeat(2100)}`,
  ]) assert.equal(decodeEthClaimRequestHash(hash).kind, "invalid", hash);
  // Builder fail-closed on unpaired / wrong-asset reference.
  const plain = validateEthClaimRequest({ amount: "0.01" })!;
  assert.throws(() => buildEthClaimRequestUrl({ ...plain, reference: REF }), /could not be shared/);
  assert.throws(() => buildEthClaimRequestUrl({ ...plain, expiresAt: EXP }), /could not be shared/);
  assert.throws(
    () => buildEthClaimRequestUrl({ ...plain, reference: solRef, expiresAt: EXP }),
    /could not be shared/,
  );
});

test("shared stores: ETH records valid, chain/asset/address tampering untrusted, cross-mode refusal", () => {
  assert.equal(validOutgoingRequest(ethOutgoing()), true);
  assert.equal(validOutgoingRequest(ethOutgoing({ chain: "solana" })), false);
  assert.equal(validOutgoingRequest(ethOutgoing({ asset: "SOL" })), false);
  assert.equal(validOutgoingRequest(ethOutgoing({ address: "11111111111111111111111111111112" })), false);
  assert.equal(validOutgoingRequest(ethOutgoing({ address: `0x${"00".repeat(20)}` })), false);
  assert.equal(validOutgoingRequest(ethOutgoing({ mode: "seal" })), false); // seal carries no address
  assert.equal(validRequestReceipt(ethReceipt()), true);
  assert.equal(validRequestReceipt(ethReceipt({ chain: "solana" })), false);
  assert.equal(validRequestReceipt(ethReceipt({ tx: "5".repeat(88) })), false); // Solana sig on ETH receipt
  assert.equal(validRequestReceipt(ethReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: FROM,
  })), false); // claim record id must be the envelope
  assert.equal(validRequestReceipt(ethReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
  })), true);

  const store = kv();
  addOutgoingRequest(store, ethOutgoing());
  const outState = readOutgoingRequests(store);
  assert.equal(outState.kind === "ok" ? outState.records.length : -1, 1);
  addPreparedReceipt(store, ethReceipt());
  // Cross-mode: sealing after a direct prepared receipt for the same
  // reference refuses at write time (stale second tab cannot double-pay).
  assert.throws(
    () => addPreparedReceipt(store, ethReceipt({
      id: "c".repeat(24), mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE,
    })),
    /already exists/,
  );
  // Pay-again acknowledgement writes the second receipt under the same reference.
  addPreparedReceipt(store, ethReceipt({ id: "c".repeat(24) }), { allowSecond: true });
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records.length : -1, 2);
  // Status moves bind the ETH hash shape; a Solana signature refuses.
  assert.throws(() => updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: "5".repeat(88) }), /could not be saved/);
  const moved = updateReceiptStatus(store, "b".repeat(24), "broadcast", { tx: TX });
  assert.equal(moved?.status, "broadcast");
  assert.equal(moved?.tx, TX);
});

test("ETH receipt text round-trips; secret-shaped and cross-chain text refuses; match states honest", () => {
  const confirmed = ethReceipt({ status: "confirmed", tx: TX, updatedAt: NOW + 1000 });
  const text = formatReceiptText(receiptTextFields(confirmed));
  assert.match(text, /Chain: Ethereum/);
  assert.match(text, /Amount: 0\.01 ETH/);
  assert.doesNotMatch(text, /bar tab|https?:|#request|#claim|e1m[A-Za-z0-9_-]{43}|SPE1-/);
  const parsed = parseReceiptText(text);
  assert.equal(parsed?.chain, "ethereum");
  assert.equal(parsed?.asset, "ETH");
  assert.equal(parsed?.tx, TX);
  // Cross-chain label/amount pairings refuse whole.
  assert.equal(parseReceiptText(text.replace("Chain: Ethereum", "Chain: Solana")), null);
  assert.equal(parseReceiptText(text.replace("Amount: 0.01 ETH", "Amount: 0.01 SOL")), null);
  assert.equal(parseReceiptText(text.replace(TX, "5".repeat(88))), null);
  assert.equal(parseReceiptText(`${text}\ne1m${"A".repeat(43)}`), null);
  assert.equal(parseReceiptText(text.replace("From:", "From: SPE1-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX #")), null);

  const saved = [ethOutgoing()];
  assert.equal(matchReceiptText(text, saved).kind, "matches");
  // Destination case-fold: checksummed vs lowercase 0x is the same address.
  const lower = formatReceiptText(receiptTextFields(ethReceipt({
    status: "confirmed", tx: TX, to: ADDR.toLowerCase(),
  })));
  assert.equal(matchReceiptText(lower, saved).kind, "matches");
  // Status-blind matching is refused: prepared/ambiguous/failed-known are
  // named non-match states, never "matches".
  for (const status of ["prepared", "ambiguous", "failed-known"] as const) {
    const t = formatReceiptText(receiptTextFields(ethReceipt({
      status, tx: status === "prepared" ? null : TX,
    })));
    assert.equal(matchReceiptText(t, saved).kind, status, status);
  }
  const wrongAmount = formatReceiptText(receiptTextFields(ethReceipt({
    status: "confirmed", tx: TX, amount: "0.02",
  })));
  assert.equal(matchReceiptText(wrongAmount, saved).kind, "fields-mismatch");
  const wrongTo = formatReceiptText(receiptTextFields(ethReceipt({
    status: "confirmed", tx: TX, to: FROM,
  })));
  assert.equal(matchReceiptText(wrongTo, saved).kind, "fields-mismatch");
  assert.equal(matchReceiptText(text, []).kind, "no-saved");
  // Seal-back receipt matches a direct-offered request (both doors offered).
  const sealText = formatReceiptText(receiptTextFields(ethReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, status: "confirmed", tx: TX,
  })));
  assert.equal(matchReceiptText(sealText, saved).kind, "matches");
  // Practice ETH receipt is watermarked and never parses as real.
  const practice = practiceReceiptText("0.01", "ETH", NOW, fixedBytes(4));
  assert.match(practice, /PRACTICE Chain: Ethereum/);
  assert.equal(parseReceiptText(practice), null);
});

test("ETH seal reconcile: envelope hash alone never upgrades; confirmed funding does", () => {
  const store = kv();
  addPreparedReceipt(store, ethReceipt({
    mode: "seal", to: null, envelope: ENVELOPE, claimRecordId: ENVELOPE, tx: TX,
  }));
  // Hash saved pre-broadcast + funding pending: still prepared.
  assert.equal(reconcileEthSealReceipts(store, [{ id: ENVELOPE, funding: "pending", envelopeHash: TX }], NOW + 1), 0);
  const pendingState = readRequestReceipts(store);
  assert.equal(pendingState.kind === "ok" ? pendingState.records[0]?.status : null, "prepared");
  // Wrong envelope / mismatched hash never upgrade.
  assert.equal(reconcileEthSealReceipts(store, [{ id: FROM, funding: "confirmed", envelopeHash: TX }], NOW + 2), 0);
  assert.equal(reconcileEthSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: `0x${"cd".repeat(32)}` }], NOW + 3), 0);
  // Solana reconcile ignores ETH receipts entirely.
  assert.equal(reconcileSealReceipts(store, [{ id: ENVELOPE, fundingSignature: "5".repeat(88) }], NOW + 4), 0);
  // Both legs confirmed on the claim record: upgrades with the envelope hash.
  assert.equal(reconcileEthSealReceipts(store, [{ id: ENVELOPE, funding: "confirmed", envelopeHash: TX }], NOW + 5), 1);
  const recs = readRequestReceipts(store);
  assert.equal(recs.kind === "ok" ? recs.records[0]?.status : null, "confirmed");
  assert.equal(recs.kind === "ok" ? recs.records[0]?.tx : null, TX);
});

test("mint snapshot + old-link fingerprint are chain-bound", () => {
  const fields = { asset: "ETH" as const, amount: "0.01", handle: "@friend", note: null, address: ADDR };
  const minted = ensureMintedRequest(null, fields, { nowMs: NOW, takenReferences: new Set() });
  assert.match(minted.reference, /^SP-ETH-/);
  assert.equal(ensureMintedRequest(minted, fields, { nowMs: NOW, takenReferences: new Set() }), minted);
  const changed = ensureMintedRequest(minted, { ...fields, amount: "0.02" }, { nowMs: NOW, takenReferences: new Set() });
  assert.notEqual(changed.snapshot, minted.snapshot);
  const ethFp = oldRequestFingerprint({
    chain: "ethereum", asset: "ETH", amount: "0.01", address: ADDR, handle: "@friend", note: null,
  });
  // Same fields, lowercase address: same fingerprint. Solana chain: different.
  assert.equal(ethFp, oldRequestFingerprint({
    chain: "ethereum", asset: "ETH", amount: "0.01", address: ADDR.toLowerCase(), handle: "@friend", note: null,
  }));
  assert.notEqual(ethFp, oldRequestFingerprint({
    asset: "ETH", amount: "0.01", address: ADDR, handle: "@friend", note: null,
  }));
});

test("ETH sender wiring: mint-on-share, prepared pre-broadcast both doors, guards, no BNB/BTC wiring", () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const sender = read("../../components/vela/eth-claim-sender.tsx");
  const page = read("../../components/vela/claim-links-page.tsx");
  const practice = read("../../components/vela/practice-claim.tsx");
  const og = read("./claim-request-og.ts");
  // Mint-on-share frozen snapshot + outgoing + paste-match.
  assert.match(sender, /ensureMintedRequest\(mintedForReq \? minted : null,/);
  assert.match(sender, /chain: "ethereum", asset: "ETH"/);
  assert.match(sender, /Tap again to share this exact link/);
  assert.match(sender, /data-testid="eth-request-outgoing"/);
  assert.match(sender, /matchReceiptText\(pasteReceipt, ethOutgoing\)/);
  assert.doesNotMatch(sender, /verified paid/i);
  // Seal: prepared receipt BEFORE the claim record and before broadcast;
  // envelope hash captured in the signed-legs callback; confirmed on resolve.
  const seal = sender.slice(sender.indexOf("async function seal()"), sender.indexOf("function copyRecord"));
  assert.ok(seal.indexOf("prepareReceipt(") > -1 && seal.indexOf("prepareReceipt(") < seal.indexOf("addEthClaimRecord(localStorage, pending.record)"));
  assert.ok(seal.indexOf("addEthClaimRecord(localStorage, pending.record)") < seal.indexOf("signAndSendEthClaimFund"));
  assert.match(seal, /moveReceipt\(receiptRec, "prepared", h\.envelopeHash\)/);
  assert.match(seal, /moveReceipt\(receiptRec, "confirmed", hashes\.envelopeHash\)/);
  assert.match(seal, /receiptFailureStatus\(stage, envelopeHash\)/);
  // Direct: prepared before the signer call, broadcast on onSent, confirmed on resolve.
  const direct = sender.slice(sender.indexOf("async function confirmDirectPay"), sender.indexOf("function signRecall"));
  assert.ok(direct.indexOf("prepareReceipt(") > -1 && direct.indexOf("prepareReceipt(") < direct.indexOf('stage = "broadcast-unknown"'));
  assert.match(direct, /signAndSendEth\(directReview, onSent\)/);
  assert.match(direct, /moveReceipt\(receiptRec, "broadcast", hash\)/);
  assert.match(direct, /moveReceipt\(receiptRec, "confirmed", hash\)/);
  assert.match(direct, /receiptFailureStatus\(stage, sentHash\)/);
  assert.doesNotMatch(sender, /reject\|denied\|cancel/);
  // Guards hide both doors, re-arm, acks consumed once, refresh + reconcile.
  assert.match(sender, /requestDoorGuard\(\{/);
  assert.match(sender, /attemptInFlight = busy === "seal" \|\| busy === "direct-send"/);
  assert.match(sender, /setPayAgainAck\(false\);\s+setExpiredAck\(false\);/);
  assert.match(sender, /data-testid="eth-request-already-paid"/);
  assert.match(sender, /data-testid="eth-request-doors-blocked"/);
  assert.match(sender, /data-testid="eth-request-expired"/);
  assert.match(sender, /Requests are not single-use/);
  assert.match(sender, /reconcileEthSealReceipts\(localStorage, claimRecs\)/);
  assert.match(sender, /addEventListener\("storage", onStorage\)/);
  assert.match(sender, /DM this receipt with the sealed claim link, never instead of it/);
  assert.match(sender, /removeRequestReceipt\(localStorage, payerReceipts\[0\]\.id\)/);
  // Fragment scrub for ETH requests; reference never in OG card code.
  assert.match(page, /window\.location\.hash\.startsWith\("#request-eth&"\)/);
  assert.doesNotMatch(og, /reference|request-reference/);
  // Practice ETH simulated receipt, watermarked.
  assert.match(practice, /practiceReceiptText\(String\(PRACTICE_CLAIM_ETH\), "ETH"/);
  assert.match(practice, /data-testid=\{network === "ethereum" \? "practice-eth-request-receipt"/);
  // Scope: BNB/BTC senders stay unwired in this sequential slice.
  assert.doesNotMatch(read("../../components/vela/bnb-claim-sender.tsx"), /request-reference/);
  assert.doesNotMatch(read("../../components/vela/btc-claim-sender.tsx"), /request-reference/);
});
