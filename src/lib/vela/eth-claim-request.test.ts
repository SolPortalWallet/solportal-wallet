// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeClaimRequestHash } from "@/lib/vela/claim-request";
import {
  buildEthClaimRequestUrl, decodeEthClaimRequestHash, ethClaimRequestPostOnXUrl,
  validateEthClaimRequest,
} from "@/lib/vela/eth-claim-request";

const ADDR = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995";

test("seal and direct requests round-trip, address fragment-only", () => {
  const seal = validateEthClaimRequest({ amount: "0.0010", handle: "solportalwallet", note: "for lunch" })!;
  assert.equal(seal.amount, "0.001");
  const sealUrl = buildEthClaimRequestUrl(seal);
  assert.match(sealUrl, /card=eth\.0_001\.solportalwallet\.seal/);
  assert.doesNotMatch(sealUrl.split("#")[0]!, /lunch/);
  assert.deepEqual(decodeEthClaimRequestHash(new URL(sealUrl).hash), { kind: "ok", request: seal });

  const direct = validateEthClaimRequest({ amount: "0.04", address: ADDR })!;
  const directUrl = buildEthClaimRequestUrl(direct);
  assert.doesNotMatch(directUrl.split("#")[0]!, /0x7b9/);
  assert.deepEqual(decodeEthClaimRequestHash(new URL(directUrl).hash), { kind: "ok", request: direct });
  assert.match(ethClaimRequestPostOnXUrl(direct, directUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
});

test("cross-chain fragments refuse each other", () => {
  assert.equal(decodeClaimRequestHash("#request-eth&amount=0.001").kind, "none");
  assert.equal(decodeEthClaimRequestHash("#request&token=SOL&amount=0.1").kind, "none");
  assert.equal(decodeEthClaimRequestHash("#request-eth&token=SOL&amount=0.001").kind, "invalid");
});

test("adversarial decode rejects whole", () => {
  for (const hash of [
    "#request-eth&amount=0.0009",
    "#request-eth&amount=0.041",
    "#request-eth&amount=-0.001",
    "#request-eth&amount=1e-3",
    "#request-eth&amount=0.001&amount=0.04",
    "#request-eth&amount=0.001&to=0x123",
    "#request-eth&amount=0.001&to=0x0000000000000000000000000000000000000000",
    "#request-eth&amount=0.001&note=see%20evil.com",
    "#request-eth&amount=0.001&handle=a%2Fb",
    "#request-eth",
  ]) assert.equal(decodeEthClaimRequestHash(hash).kind, "invalid", hash);
  assert.throws(() => ethClaimRequestPostOnXUrl(
    validateEthClaimRequest({ amount: "0.001" })!,
    "https://app.solportalwallet.com/claim-eth#e1msecret",
  ), /Not a request link/);
});

test("UI wiring: toggle, payer modes, no new signer", async () => {
  const { readFileSync } = await import("node:fs");
  const sender = readFileSync(new URL("../../components/vela/eth-claim-sender.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(sender, /data-testid="eth-claim-request"/);
  assert.match(sender, /data-testid="eth-claim-request-from"/);
  assert.match(sender, /prepareEthSend/);
  assert.match(sender, /signAndSendEth\(directReview, onSent, onSigned\)/);
  assert.match(sender, /Handle isn't verified/);
  assert.match(sender, /not your SolPortal Ethereum address/);
  assert.match(page, /decodeEthClaimRequestHash/);
  assert.match(page, /setClaimChain\("ethereum"\)/);
});
