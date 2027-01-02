// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeClaimRequestHash } from "@/lib/vela/claim-request";
import { decodeEthClaimRequestHash } from "@/lib/vela/eth-claim-request";
import { decodeBnbClaimRequestHash } from "@/lib/vela/bnb-claim-request";
import {
  buildBtcClaimRequestUrl, decodeBtcClaimRequestHash, btcClaimRequestPostOnXUrl,
  validateBtcClaimRequest,
} from "@/lib/vela/btc-claim-request";

const ADDR = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";

test("seal and direct requests round-trip, address fragment-only", () => {
  const seal = validateBtcClaimRequest({ amount: "0.0001000", handle: "solportalwallet", note: "for lunch" })!;
  assert.equal(seal.amount, "0.0001");
  const sealUrl = buildBtcClaimRequestUrl(seal);
  assert.match(sealUrl, /card=btc\.0_0001\.solportalwallet\.seal/);
  assert.doesNotMatch(sealUrl.split("#")[0]!, /lunch/);
  assert.deepEqual(decodeBtcClaimRequestHash(new URL(sealUrl).hash), { kind: "ok", request: seal });

  const direct = validateBtcClaimRequest({ amount: "0.002", address: ADDR })!;
  const directUrl = buildBtcClaimRequestUrl(direct);
  assert.doesNotMatch(directUrl.split("#")[0]!, /bc1qcr8/);
  assert.deepEqual(decodeBtcClaimRequestHash(new URL(directUrl).hash), { kind: "ok", request: direct });
  assert.match(btcClaimRequestPostOnXUrl(direct, directUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
});

test("cross-chain fragments refuse each other", () => {
  assert.equal(decodeClaimRequestHash("#request-btc&amount=0.0001").kind, "none");
  assert.equal(decodeEthClaimRequestHash("#request-btc&amount=0.0001").kind, "none");
  assert.equal(decodeBnbClaimRequestHash("#request-btc&amount=0.0001").kind, "none");
  assert.equal(decodeBtcClaimRequestHash("#request-eth&amount=0.01").kind, "none");
  assert.equal(decodeBtcClaimRequestHash("#request-bnb&amount=0.01").kind, "none");
  assert.equal(decodeBtcClaimRequestHash("#request-btc&amount=0.0001&amount=0.002").kind, "invalid");
});

test("adversarial decode rejects whole: caps, testnet, wrong-network addresses", () => {
  for (const hash of [
    "#request-btc&amount=0.00004",
    "#request-btc&amount=0.0021",
    "#request-btc&amount=-0.0001",
    "#request-btc&amount=1e-4",
    "#request-btc&amount=0.0001&to=tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kg3g4ty",
    "#request-btc&amount=0.0001&to=bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080",
    "#request-btc&amount=0.0001&to=0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995",
    "#request-btc&amount=0.0001&to=11111111111111111111111111111112",
    "#request-btc&amount=0.0001&note=see%20evil.com",
    "#request-btc&amount=0.0001&handle=a%2Fb",
    "#request-btc&amount=0.0001&extra=1",
    "#request-btc",
  ]) assert.equal(decodeBtcClaimRequestHash(hash).kind, "invalid", hash);
  assert.throws(() => btcClaimRequestPostOnXUrl(
    validateBtcClaimRequest({ amount: "0.0001" })!,
    "https://app.solportalwallet.com/claim-btc#x1msecret",
  ), /Not a request link/);
});

test("UI wiring: toggle, payer modes, plain-send reuse for direct pay", async () => {
  const { readFileSync } = await import("node:fs");
  const sender = readFileSync(new URL("../../components/vela/btc-claim-sender.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(sender, /data-testid="btc-claim-request"/);
  assert.match(sender, /data-testid="btc-claim-request-from"/);
  assert.match(sender, /prepareBtcSend/);
  assert.match(sender, /signAndSendBtc\(directReview, onSent, onSigned\)/);
  assert.match(sender, /Handle isn't verified/);
  assert.match(sender, /not your SolPortal Bitcoin address/);
  assert.match(page, /decodeBtcClaimRequestHash/);
  assert.match(page, /setClaimChain\("btc"\)/);
});
