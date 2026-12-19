// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import test from "node:test";
import {
  TON_REQUEST_MAX_NANO, TON_REQUEST_MIN_NANO, checkRequestHandle, cleanTonRequestNote,
  decodeTonClaimRequestStartParam, encodeTonClaimRequestPayload, parseRequestGramAmount,
  setTonClaimRequestIntent, takeTonClaimRequestIntent, tonClaimRequestMessage,
  tonClaimRequestUrl, validateTonClaimRequest,
} from "./ton-claim-request.ts";
import { TON_CLAIM_MAX_AMOUNT_NANO, TON_CLAIM_MIN_AMOUNT_NANO } from "./ton-claim-link.ts";
import { addTgClaimLink, checkTgHandle, isReservedTgHandle, readTgClaimState, validTgClaimRecord } from "./ton-claim-store.ts";
import { tonClaimAddress } from "./ton-claim-link.ts";
import { cleanRequestNote } from "./claim-request.ts";
import { formatGram, parseGramAmount } from "./ton-claim-sender.ts";

const b64url = (text: string) =>
  Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const payloadOf = (json: string) => `req1_${b64url(json)}`;

test("mirrored rules stay pinned to the real cap, handle, note and amount rules", () => {
  assert.equal(TON_REQUEST_MIN_NANO, TON_CLAIM_MIN_AMOUNT_NANO);
  assert.equal(TON_REQUEST_MAX_NANO, TON_CLAIM_MAX_AMOUNT_NANO);
  for (const h of ["", "@valid_name", "valid_name", "@telegram", "@solportalwallet", "@ab", "@1abcde", "@a".repeat(40), " @Mixed_Case1 "]) {
    const mine = checkRequestHandle(h);
    const real = checkTgHandle(h);
    assert.equal(mine.ok, real.ok, h);
    if (mine.ok && real.ok) assert.equal(mine.handle, real.handle, h);
  }
  for (const n of ["", "thanks!", "see solportalwallet.com", "dm @me", "a/b", "dot com", "x".repeat(81), "hi\u202ethere", "  spaced   out "]) {
    assert.equal(cleanTonRequestNote(n), cleanRequestNote(n), JSON.stringify(n));
  }
  for (const a of ["0.1", "1", "9.95", ".5", "1.", "0", "1e3", "0x1", "-1", "1.0000000001", " 2.5 ", ""]) {
    assert.equal(parseRequestGramAmount(a), parseGramAmount(a), a);
  }
  assert.equal(formatGram(9_950_000_000n), "9.95");
});

test("round-trip: amount, handle label and note survive exactly", () => {
  const req = validateTonClaimRequest({ amountNano: 1_500_000_000n, handle: "@some_one", note: "for the game" });
  assert.ok(req);
  const url = tonClaimRequestUrl(req);
  assert.match(url, /^https:\/\/t\.me\/SolPortalWalletbot\?startapp=req1_[A-Za-z0-9_-]+$/);
  const decoded = decodeTonClaimRequestStartParam(encodeTonClaimRequestPayload(req));
  assert.deepEqual(decoded, { kind: "ok", request: req });
  const bare = validateTonClaimRequest({ amountNano: TON_REQUEST_MIN_NANO });
  assert.ok(bare);
  assert.deepEqual(decodeTonClaimRequestStartParam(encodeTonClaimRequestPayload(bare)), { kind: "ok", request: bare });
  const max = validateTonClaimRequest({ amountNano: TON_REQUEST_MAX_NANO, handle: "max_user" });
  assert.ok(max);
  assert.equal(decodeTonClaimRequestStartParam(encodeTonClaimRequestPayload(max)).kind, "ok");
});

test("amount bounds: under min and 9.95 + 1 nano rejected whole", () => {
  assert.equal(validateTonClaimRequest({ amountNano: TON_REQUEST_MIN_NANO - 1n }), null);
  assert.equal(validateTonClaimRequest({ amountNano: TON_REQUEST_MAX_NANO + 1n }), null);
  assert.equal(validateTonClaimRequest({ amountNano: 0n }), null);
  assert.equal(validateTonClaimRequest({ amountNano: null }), null);
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"9950000001"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"99999999"}')).kind, "invalid");
  // Float/exponent/hex/leading-zero amounts never parse into nano.
  for (const a of ["1.5", "1e9", "0x10", "0100000000", "-100000000", " 100000000", "100000000 "]) {
    assert.equal(decodeTonClaimRequestStartParam(payloadOf(`{"a":"${a}"}`)).kind, "invalid", a);
  }
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":100000000}')).kind, "invalid");
});

test("handle and note attacks rejected whole", () => {
  for (const h of ["ab", "1abcde", "a b c d e", "valid-name"]) {
    assert.equal(decodeTonClaimRequestStartParam(payloadOf(`{"a":"100000000","h":"${h}"}`)).kind, "invalid", h);
  }
  for (const n of ["visit evil.com", "dm @victim", "a/b", "x".repeat(81)]) {
    assert.equal(decodeTonClaimRequestStartParam(payloadOf(JSON.stringify({ a: "100000000", n }))).kind, "invalid", n);
  }
  // Bidi/control in a note would need cleanup — non-canonical, rejected.
  assert.equal(decodeTonClaimRequestStartParam(payloadOf(JSON.stringify({ a: "100000000", n: "hi\u202ethere" }))).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf(JSON.stringify({ a: "100000000", n: "  padded  " }))).kind, "invalid");
});

test("schema attacks: extra, duplicate, secret-shaped and wrong-version payloads rejected", () => {
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"100000000","to":"UQabc"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"100000000","seed":"abc"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"100000000","a":"200000000"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"h":"some_one"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"a":"100000000","h":5}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('[]')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('"req"')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam("req2_" + b64url('{"a":"100000000"}')).kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam("req1_").kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam("req1_!!!").kind, "invalid");
  assert.equal(decodeTonClaimRequestStartParam("req1_" + b64url('{"a":"100000000"}').slice(0, -2)).kind, "invalid");
  // Padded (non-canonical) base64url of the same bytes is rejected.
  const canonical = encodeTonClaimRequestPayload(validateTonClaimRequest({ amountNano: 100_000_000n })!);
  assert.equal(decodeTonClaimRequestStartParam(canonical + "=").kind, "invalid");
  // Key order our encoder never emits is rejected, not normalized.
  assert.equal(decodeTonClaimRequestStartParam(payloadOf('{"h":"some_one","a":"100000000"}')).kind, "invalid");
  // Oversize payload rejected before decode work matters.
  assert.equal(decodeTonClaimRequestStartParam("req1_" + "A".repeat(500)).kind, "invalid");
});

test("non-request start params pass through as none", () => {
  for (const v of [null, undefined, "", "coin_fish", "tonconnect-v__2", "shaq", "request", 42, {}]) {
    assert.equal(decodeTonClaimRequestStartParam(v).kind, "none", String(v));
  }
});

test("share text carries amount/handle and refuses bearer claim URLs", () => {
  const req = validateTonClaimRequest({ amountNano: 1_000_000_000n, handle: "@some_one", note: "thanks" })!;
  const msg = tonClaimRequestMessage(req, tonClaimRequestUrl(req));
  assert.match(msg, /SolPortal request @some_one: 1 GRAM — thanks\. Tap, seal it, DM it back, no address needed 📩 https:\/\/t\.me\/SolPortalWalletbot\?startapp=req1_/);
  assert.throws(() => tonClaimRequestMessage(req, "https://app.solportalwallet.com/claim-ton#t1mSECRET"));
  assert.throws(() => tonClaimRequestMessage(req, "https://t.me/SolPortalWalletbot?startapp=coin_fish"));
  assert.throws(() => tonClaimRequestMessage(req, tonClaimRequestUrl(req) + "&x=https://app.solportalwallet.com/claim-ton#t1mSECRET"));
  assert.throws(() => tonClaimRequestMessage({ amountNano: 1_000_000_000n, handle: "@some_one", note: "see evil.com" }, tonClaimRequestUrl(req)));
});

test("intent holder is consume-once; invalid never prefills", () => {
  const req = validateTonClaimRequest({ amountNano: 100_000_000n })!;
  setTonClaimRequestIntent({ kind: "ok", request: req });
  assert.deepEqual(takeTonClaimRequestIntent(), { kind: "ok", request: req });
  assert.deepEqual(takeTonClaimRequestIntent(), { kind: "none" });
  setTonClaimRequestIntent({ kind: "invalid" });
  assert.deepEqual(takeTonClaimRequestIntent(), { kind: "invalid" });
  assert.deepEqual(takeTonClaimRequestIntent(), { kind: "none" });
});

test("name release: reserved only for verified owner; decode accepts with flag", () => {
  assert.equal(checkTgHandle("@solportalwallet").ok, false);
  assert.equal(checkTgHandle("@solportalwallet", { verifiedUsername: null }).ok, false);
  assert.equal(checkTgHandle("@solportalwallet", { verifiedUsername: "some_one" }).ok, false);
  assert.deepEqual(checkTgHandle("@SolPortalWallet", { verifiedUsername: "solportalwallet" }), { ok: true, handle: "@SolPortalWallet" });
  assert.equal(checkRequestHandle("@solportalwallet", { verifiedUsername: "@SOLPORTALWALLET" }).ok, true);
  for (const bad of ["solportalwallet!", "a".repeat(40), "1solportalwallet", "sol portalwallet"]) {
    assert.equal(checkTgHandle("@solportalwallet", { verifiedUsername: bad }).ok, false, bad);
  }
  assert.equal(validateTonClaimRequest({ amountNano: 100_000_000n, handle: "@solportalwallet" }), null);
  const req = validateTonClaimRequest({ amountNano: 100_000_000n, handle: "@solportalwallet", verifiedUsername: "solportalwallet" })!;
  assert.ok(req);
  // Payer decode/share accept (policy A); banner flag via isReserved.
  assert.deepEqual(decodeTonClaimRequestStartParam(encodeTonClaimRequestPayload(req)), { kind: "ok", request: req });
  assert.match(tonClaimRequestMessage(req, tonClaimRequestUrl(req)), /@solportalwallet/);
  assert.equal(isReservedTgHandle(req.handle), true);
  assert.equal(isReservedTgHandle("@some_one"), false);
  // Non-owner payer sealing the request-prefilled reserved label passes;
  // editing to a different reserved name stays blocked.
  assert.equal(checkTgHandle("@solportalwallet", { verifiedUsername: "payer_one", allowReservedHandle: "@solportalwallet" }).ok, true);
  assert.equal(checkTgHandle("@support", { verifiedUsername: "payer_one", allowReservedHandle: "@solportalwallet" }).ok, false);
});

test("reserved record round-trips own-device store (Dispatches/take-back visible)", () => {
  const claimAddress = tonClaimAddress(new Uint8Array(32), "mainnet");
  const senderAddress = tonClaimAddress(new Uint8Array(32).fill(7), "mainnet");
  const rec = { v: 1 as const, id: claimAddress, network: "mainnet" as const, amountNano: "100000000",
    handle: "@solportalwallet", note: null, createdAt: 1, claimAddress, senderAddress,
    funding: "confirmed" as const, takenBack: false,
    secret: { kind: "device" as const, blob: { iv: "aXY=", ct: "Y3Q=" } } };
  assert.equal(validTgClaimRecord(rec), true);
  const kv = new Map<string, string>();
  const store = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => { kv.set(k, v); }, removeItem: (k: string) => { kv.delete(k); } };
  addTgClaimLink(store, rec);
  const state = readTgClaimState(store);
  assert.equal(state.kind, "ok");
  if (state.kind === "ok") assert.equal(state.records[0]?.handle, "@solportalwallet");
});
