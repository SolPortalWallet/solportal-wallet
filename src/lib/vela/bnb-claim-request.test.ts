// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeClaimRequestHash } from "@/lib/vela/claim-request";
import { decodeEthClaimRequestHash } from "@/lib/vela/eth-claim-request";
import {
  buildBnbClaimRequestUrl, decodeBnbClaimRequestHash, bnbClaimRequestPostOnXUrl,
  validateBnbClaimRequest,
} from "@/lib/vela/bnb-claim-request";

const ADDR = "0x7b9Eb81F9aD8b0E29333183d69e0500fF9BC0995";

test("seal and direct requests round-trip, address fragment-only", () => {
  const seal = validateBnbClaimRequest({ amount: "0.0010", handle: "solportalwallet", note: "for lunch" })!;
  assert.equal(seal.amount, "0.001");
  const sealUrl = buildBnbClaimRequestUrl(seal);
  assert.match(sealUrl, /card=bnb\.0_001\.solportalwallet\.seal/);
  assert.doesNotMatch(sealUrl.split("#")[0]!, /lunch/);
  assert.deepEqual(decodeBnbClaimRequestHash(new URL(sealUrl).hash), { kind: "ok", request: seal });

  const direct = validateBnbClaimRequest({ amount: "0.2", address: ADDR })!;
  const directUrl = buildBnbClaimRequestUrl(direct);
  assert.doesNotMatch(directUrl.split("#")[0]!, /0x7b9/);
  assert.deepEqual(decodeBnbClaimRequestHash(new URL(directUrl).hash), { kind: "ok", request: direct });
  assert.match(bnbClaimRequestPostOnXUrl(direct, directUrl), /^https:\/\/x\.com\/intent\/post\?text=/);
});

test("cross-chain fragments refuse each other", () => {
  assert.equal(decodeClaimRequestHash("#request-bnb&amount=0.001").kind, "none");
  assert.equal(decodeEthClaimRequestHash("#request-bnb&amount=0.001").kind, "none");
  assert.equal(decodeBnbClaimRequestHash("#request-eth&amount=0.001").kind, "none");
  assert.equal(decodeBnbClaimRequestHash("#request&token=SOL&amount=0.1").kind, "none");
  assert.equal(decodeBnbClaimRequestHash("#request-bnb&token=SOL&amount=0.001").kind, "invalid");
});

test("adversarial decode rejects whole", () => {
  for (const hash of [
    "#request-bnb&amount=0.0009",
    "#request-bnb&amount=0.21",
    "#request-bnb&amount=-0.001",
    "#request-bnb&amount=1e-3",
    "#request-bnb&amount=0.001&amount=0.2",
    "#request-bnb&amount=0.001&to=0x123",
    "#request-bnb&amount=0.001&to=0x0000000000000000000000000000000000000000",
    "#request-bnb&amount=0.001&note=see%20evil.com",
    "#request-bnb&amount=0.001&handle=a%2Fb",
    "#request-bnb",
  ]) assert.equal(decodeBnbClaimRequestHash(hash).kind, "invalid", hash);
  assert.throws(() => bnbClaimRequestPostOnXUrl(
    validateBnbClaimRequest({ amount: "0.001" })!,
    "https://app.solportalwallet.com/claim-bnb#b1msecret",
  ), /Not a request link/);
});

test("UI wiring: toggle, payer modes, no new signer", async () => {
  const { readFileSync } = await import("node:fs");
  const sender = readFileSync(new URL("../../components/vela/bnb-claim-sender.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.match(sender, /data-testid="bnb-claim-request"/);
  assert.match(sender, /data-testid="bnb-claim-request-from"/);
  assert.match(sender, /prepareBnbSend/);
  assert.match(sender, /signAndSendBnb\(directReview, onSent, onSigned\)/);
  assert.match(sender, /Handle isn't verified/);
  assert.match(sender, /not your SolPortal BNB Chain address/);
  assert.match(page, /decodeBnbClaimRequestHash/);
  assert.match(page, /setClaimChain\("bnb"\)/);
});
