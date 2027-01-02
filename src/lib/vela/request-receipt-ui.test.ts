// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Request reference/receipt wiring guards (Solana slice): mint-on-share,
 * prepared-before-broadcast on both pay doors, already-paid/expired guards,
 * fragment scrub, and no reference leakage into query/card/OG/server code.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const page = read("../../components/vela/claim-links-page.tsx");
const practice = read("../../components/vela/practice-claim.tsx");
const codec = read("./claim-request.ts");
const og = read("./claim-request-og.ts");

test("mint-on-share: first tap mints+saves+shows, second shares the frozen link", () => {
  assert.match(page, /ensureMintedRequest\(minted/);
  assert.match(page, /addOutgoingRequest\(localStorage/);
  assert.match(page, /Tap again to share this exact link/);
  assert.match(page, /mintThen\(\(r, url\) => window\.open\(claimRequestPostOnXUrl\(r, url\)/);
  assert.match(page, /data-testid="request-outgoing"/);
  assert.match(page, /Saved on this device only — never sent to SolPortal/);
  assert.match(page, /Check a payer receipt/);
  assert.match(page, /matchReceiptText\(pasteReceipt, outgoing\)/);
  assert.doesNotMatch(page, /verified paid/i);
});

test("both pay doors save a prepared receipt before broadcast and refuse referenced failure", () => {
  // Direct: prepareReceipt runs before loadMainnet/signing in confirmDirectPay.
  const direct = page.slice(page.indexOf("async function confirmDirectPay"), page.indexOf("const externalConnect"));
  assert.ok(direct.indexOf("prepareReceipt(") > -1 && direct.indexOf("prepareReceipt(") < direct.indexOf("broadcastStarted = true"));
  assert.match(direct, /moveReceipt\(receiptRec, "broadcast", sig\)/);
  assert.match(direct, /moveReceipt\(receiptRec, "confirmed", signature\)/);
  assert.match(direct, /"ambiguous", sentSig/);
  // Seal: prepared after the claim record is saved, before funding broadcast.
  const seal = page.slice(page.indexOf("async function confirm()"), page.indexOf("function claimNetworkAllowedHere"));
  assert.ok(seal.indexOf("addClaimLink(localStorage, rec)") < seal.indexOf("prepareReceipt("));
  assert.ok(seal.indexOf("prepareReceipt(") < seal.indexOf("broadcastStarted = true"));
  assert.match(seal, /mode: "seal", from: plan\.from, to: null, envelope: plan\.claimAddress/);
  assert.match(page, /receipt for this request could not be saved on this device, so nothing was sent/);
  assert.match(page, /old request link has no reference and its receipt could not be saved/);
});

test("already-paid and expired guards hide both doors; old links warn only", () => {
  assert.match(page, /You already paid this request on this device/);
  assert.match(page, /Requests are not single-use/);
  assert.match(page, /Paying again writes a second receipt under the same reference/);
  assert.match(page, /data-testid="request-doors-blocked"/);
  assert.match(page, /This request expired/);
  assert.match(page, /I checked — proceed anyway/);
  assert.match(page, /You may have paid a request like this before on this device/);
  assert.match(page, /Old request link — it has no reference/);
});

test("reference stays fragment-only: codec, card, OG and server routes never carry it", () => {
  assert.match(codec, /params\.set\("ref", req\.reference\)/);
  assert.doesNotMatch(og, /reference|request-reference/);
  const routesDir = fileURLToPath(new URL("../../routes/", import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]);
  for (const file of walk(routesDir)) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const src = readFileSync(file, "utf8");
    assert.doesNotMatch(src, /request-reference|solportal\.request-(outgoing|receipts)/, file);
  }
  // Address-bar scrub after Solana request decode.
  assert.match(page, /window\.location\.hash\.startsWith\("#request&"\)/);
  assert.match(page, /history\.replaceState\(window\.history\.state, "", window\.location\.pathname \+ window\.location\.search\)/);
});

test("receipt export is a separate tap and practice receipt is watermarked", () => {
  assert.match(page, /data-testid="request-receipt"/);
  assert.match(page, /Copy receipt/);
  assert.match(page, /Download \.txt/);
  assert.match(page, /DM this receipt with the sealed claim link, never instead of it/);
  assert.match(practice, /practiceReceiptText\(String\(PRACTICE_CLAIM_SOL\), "SOL"/);
  assert.match(practice, /Copy PRACTICE receipt/);
  assert.match(practice, /can never pass as a real one/);
});
