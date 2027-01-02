// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildClaimRequestUrl,
  claimRequestMessage,
  claimRequestPostOnXUrl,
  decodeClaimRequestHash,
  validateClaimRequest,
} from "@/lib/vela/claim-request";

test("request round-trips through the fragment", () => {
  const req = validateClaimRequest({ token: "SOL", amount: "0.1", handle: "@friend", note: "bar tab" });
  assert.ok(req);
  const url = buildClaimRequestUrl(req);
  assert.ok(url.startsWith("https://app.solportalwallet.com/claim-links?v=5&request=1&card=sol.0_1.friend.seal#request&"));
  const query = url.slice(url.indexOf("?"), url.indexOf("#"));
  assert.equal(query, "?v=5&request=1&card=sol.0_1.friend.seal"); // public card fields only; note stays fragment
  const decoded = decodeClaimRequestHash(new URL(url).hash);
  assert.deepEqual(decoded, { kind: "ok", request: req });
  assert.equal(
    claimRequestMessage(req, url),
    `SolPortal request @friend: 0.1 SOL — bar tab. Seal it in a claim link and DM it back, no address needed 📩 ${url}`,
  );
});

test("USDC request validates; cap equivalence is seal-time", () => {
  assert.ok(validateClaimRequest({ token: "USDC", amount: "25" }));
});

test("adversarial amounts reject whole", () => {
  for (const amount of ["0", "-1", "NaN", "1e9", "0.500000001", "999999999999999999999", "", "0.1.2", " 0.1 SOL", "+0.1", ".1", "0x10"]) {
    assert.equal(validateClaimRequest({ token: "SOL", amount }), null, amount);
  }
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.5" }), null, "reserve makes 0.5 unsealable");
  assert.ok(validateClaimRequest({ token: "SOL", amount: "0.49" }));
});

test("bad token, handle and link-notes reject", () => {
  assert.equal(validateClaimRequest({ token: "BTC", amount: "1" }), null);
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", handle: "@a/b" }), null);
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", handle: "x.com/evil/status/1" }), null);
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", note: "pay at evil.com" }), null);
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", note: "https://phish" }), null);
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", note: "x".repeat(81) }), null);
  for (const note of ["t.me/evil", "discord.gg/evil", "bit.ly/evil", "evil.co", "solportal-support.fun", "verify solportalwallet dot com", "dm @support"]) {
    assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", note }), null, note);
  }
  assert.equal(validateClaimRequest({ token: "USDC", amount: "999999" }), null);
});

test("hash decode: none vs invalid, duplicate keys rejected", () => {
  assert.deepEqual(decodeClaimRequestHash(""), { kind: "none" });
  assert.deepEqual(decodeClaimRequestHash("#something"), { kind: "none" });
  assert.deepEqual(decodeClaimRequestHash("#request&token=SOL&amount=99"), { kind: "invalid" });
  assert.deepEqual(decodeClaimRequestHash("#request&token=SOL&amount=0.1&amount=0.5"), { kind: "invalid" });
  assert.deepEqual(decodeClaimRequestHash("#request"), { kind: "invalid" });
});

test("note control chars stripped, plain text kept", () => {
  const req = validateClaimRequest({ token: "SOL", amount: "0.1", note: "  lunch\u0007 money  " });
  assert.equal(req?.note, "lunch money");
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", note: "pay\u202Eevil" })?.note, "pay evil");
});

const ADDR = "11111111111111111111111111111112";
test("direct-pay address round-trips fragment-only; message says pay directly", () => {
  const req = validateClaimRequest({ token: "SOL", amount: "0.25", handle: "@friend", note: "Support", address: ADDR });
  assert.ok(req); assert.equal(req.address, ADDR);
  const url = buildClaimRequestUrl(req);
  assert.equal(url.slice(url.indexOf("?"), url.indexOf("#")), "?v=5&request=1&card=sol.0_25.friend.direct"); // address/note stay fragment
  assert.deepEqual(decodeClaimRequestHash(new URL(url).hash), { kind: "ok", request: req });
  assert.equal(
    claimRequestMessage(req, url),
    `SolPortal request @friend: 0.25 SOL — Support. Tap to pay me directly 📩 ${url}`,
  );
});
test("adversarial addresses reject whole; USDC direct rejected; duplicate to rejected", () => {
  for (const address of ["abc", "0".repeat(44), ADDR.slice(1), "z".repeat(45), "l".repeat(44), ADDR + "?x=1", " " + ADDR + " x"]) {
    assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1", address }), null, address);
  }
  assert.equal(validateClaimRequest({ token: "USDC", amount: "25", address: ADDR }), null);
  assert.deepEqual(decodeClaimRequestHash(`#request&token=SOL&amount=0.1&to=${ADDR}&to=${ADDR}`), { kind: "invalid" });
  assert.equal(validateClaimRequest({ token: "SOL", amount: "0.1" })?.address, null);
});

test("post on X intent: fixed host, whole message encoded, no secret", () => {
  const req = validateClaimRequest({ token: "SOL", amount: "0.25", handle: "@SolPortalWallet", note: "Support & thanks #1" });
  assert.ok(req);
  const url = buildClaimRequestUrl(req);
  const intent = new URL(claimRequestPostOnXUrl(req, url));
  assert.equal(intent.origin + intent.pathname, "https://x.com/intent/post");
  assert.deepEqual([...intent.searchParams.keys()], ["text"]);
  assert.equal(intent.searchParams.get("text"), claimRequestMessage(req, url));
  assert.ok(intent.searchParams.get("text")!.startsWith("SolPortal request @SolPortalWallet: 0.25 SOL — Support & thanks #1."));
  assert.ok(!intent.searchParams.get("text")!.includes("#claim"));
  assert.throws(() => claimRequestPostOnXUrl(req, "https://app.solportalwallet.com/claim#claim&seed=secret"), /Not a request link/);
});

import { mintRequestReference, requestExpiresAt } from "@/lib/vela/request-reference";

const fixedRefBytes = (seed: number) => (n: number) => new Uint8Array(Array.from({ length: n }, (_, i) => (seed + i * 37) & 0xff));

test("referenced request: ref+exp fragment-only, query/card byte-identical, round-trips", () => {
  const now = Date.UTC(2027, 0, 2) + 123; // non-whole-second mint time must still round-trip
  const reference = mintRequestReference("SOL", fixedRefBytes(3));
  const plain = validateClaimRequest({ token: "SOL", amount: "0.25", handle: "@friend", note: "bar tab", address: ADDR });
  const req = validateClaimRequest({ token: "SOL", amount: "0.25", handle: "@friend", note: "bar tab", address: ADDR, reference, expiresAt: requestExpiresAt(now), nowMs: now });
  assert.ok(plain && req);
  const plainUrl = buildClaimRequestUrl(plain);
  const url = buildClaimRequestUrl(req);
  // Public query + card identical with and without the reference.
  assert.equal(url.slice(url.indexOf("?"), url.indexOf("#")), plainUrl.slice(plainUrl.indexOf("?"), plainUrl.indexOf("#")));
  assert.ok(!url.slice(0, url.indexOf("#")).includes(reference));
  assert.ok(url.slice(url.indexOf("#")).includes(`ref=${reference}`));
  assert.deepEqual(decodeClaimRequestHash(new URL(url).hash), { kind: "ok", request: req });
  // Message text carries the reference only inside the link itself.
  const message = claimRequestMessage(req, url);
  assert.equal(message.split(reference).length - 1, 1);
  const intent = new URL(claimRequestPostOnXUrl(req, url));
  assert.equal(intent.searchParams.get("text"), message);
});

test("referenced request adversarial: cross-asset, malformed, duplicate, unknown key, stripped exp reject whole", () => {
  const now = Date.UTC(2027, 0, 2);
  const solRef = mintRequestReference("SOL", fixedRefBytes(3));
  const usdcRef = mintRequestReference("USDC", fixedRefBytes(3));
  const exp = Math.floor(requestExpiresAt(now) / 1000);
  const base = `#request&token=SOL&amount=0.25&to=${ADDR}`;
  assert.equal(decodeClaimRequestHash(`${base}&ref=${usdcRef}&exp=${exp}`).kind, "invalid", "cross-asset");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef.toLowerCase()}&exp=${exp}`).kind, "invalid", "lowercase");
  const badCheck = solRef.slice(0, -1) + (solRef.endsWith("0") ? "1" : "0");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${badCheck}&exp=${exp}`).kind, "invalid", "bad checksum");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef}&ref=${solRef}&exp=${exp}`).kind, "invalid", "duplicate ref");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef}`).kind, "invalid", "ref without exp");
  assert.equal(decodeClaimRequestHash(`${base}&exp=${exp}`).kind, "invalid", "exp without ref");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef}&exp=soon`).kind, "invalid", "bad exp");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef}&exp=${exp}&evil=1`).kind, "invalid", "unknown key");
  assert.equal(decodeClaimRequestHash(`${base}&evil=1`).kind, "invalid", "unknown key on old link");
  assert.equal(decodeClaimRequestHash(`${base}&note=${"x".repeat(2100)}`).kind, "invalid", "oversize fragment");
  // Expired still decodes (payer screen asks an extra confirm); absurd future refuses.
  const expired = decodeClaimRequestHash(`${base}&ref=${solRef}&exp=${Math.floor(now / 1000) - 60}`);
  assert.equal(expired.kind, "ok");
  assert.equal(decodeClaimRequestHash(`${base}&ref=${solRef}&exp=${Math.floor(now / 1000) + 400 * 86400}`).kind, "invalid");
  // Old no-reference link still decodes with honest nulls.
  const old = decodeClaimRequestHash(base);
  assert.equal(old.kind, "ok");
  if (old.kind === "ok") { assert.equal(old.request.reference, null); assert.equal(old.request.expiresAt, null); }
  // USDC seal-back reference round-trips.
  const usdc = validateClaimRequest({ token: "USDC", amount: "25", reference: usdcRef, expiresAt: requestExpiresAt(now), nowMs: now });
  assert.ok(usdc);
  assert.deepEqual(decodeClaimRequestHash(new URL(buildClaimRequestUrl(usdc)).hash), { kind: "ok", request: usdc });
});

test("L4 builder fails closed on unpaired or invalid reference/expiry", () => {
  const reference = mintRequestReference("SOL", fixedRefBytes(3));
  const plain = validateClaimRequest({ token: "SOL", amount: "0.25", address: ADDR });
  assert.ok(plain);
  assert.throws(() => buildClaimRequestUrl({ ...plain, reference, expiresAt: null }), /reference/i);
  assert.throws(() => buildClaimRequestUrl({ ...plain, reference: null, expiresAt: Date.UTC(2027, 0, 9) }), /reference/i);
  assert.throws(() => buildClaimRequestUrl({ ...plain, reference: reference.slice(0, -1) + (reference.endsWith("0") ? "1" : "0"), expiresAt: Date.UTC(2027, 0, 9) }), /reference/i);
  assert.throws(() => buildClaimRequestUrl({ ...plain, reference: mintRequestReference("USDC", fixedRefBytes(3)), expiresAt: Date.UTC(2027, 0, 9) }), /reference/i);
});
