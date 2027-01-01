// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bnbClaimCardElement, claimRequestCardElement, ethClaimCardElement } from "@/lib/vela/claim-og.server";
import { ETH_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-og-asset";
import { BNB_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/bnb-claim-og-asset";
import {
  claimRequestCardDescription,
  claimRequestCardTitle,
  claimRequestOgPath,
  parseClaimRequestCard,
} from "@/lib/vela/claim-request-og";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("sanitized public request fields parse and build a versioned OG path", () => {
  const card = parseClaimRequestCard("?v=1&card=sol.0_25.solportalwallet.direct");
  assert.deepEqual(card, { token: "SOL", amount: "0.25", handle: "@solportalwallet", direct: true });
  assert.equal(claimRequestOgPath(card!), "/api/claim-request/og?v=2&card=sol.0_25.solportalwallet.direct");
  assert.equal(claimRequestCardTitle(card!), "Request 0.25 SOL — @solportalwallet · SolPortal");
  assert.match(claimRequestCardDescription(card!), /Tap to pay @solportalwallet 0\.25 SOL directly/);
});

test("adversarial OG fields reject whole", () => {
  for (const query of [
    "?v=1&card=sol.99.-.seal",
    "?v=1&card=btc.1.-.seal",
    "?v=1&card=eth.0_041.-.seal",
    "?v=1&card=eth.0_0009.-.direct",
    "?v=1&card=sol.0_25.a%2Fb.direct",
    "?v=1&card=sol.0_25.-.seal&card=sol.0_5.-.seal",
    "?v=1&card=sol.0_25.-.seal&note=secret",
    "?v=1&card=sol.0_25.-.seal&to=11111111111111111111111111111112",
    "?v=1&card=usdc.25.-.direct",
    "?v=3&card=sol.0_25.-.seal",
    "?card=sol.0_25.-.seal",
  ]) assert.equal(parseClaimRequestCard(query), null, query);
});

test("request card says request and direct; bearer claim card stays generic", () => {
  const card = parseClaimRequestCard("?v=1&card=sol.0_25.solportalwallet.direct")!;
  const rendered = JSON.stringify(claimRequestCardElement(card));
  assert.match(rendered, /Request/);
  assert.match(rendered, /0\.25 SOL/);
  assert.match(rendered, /Tap to pay directly/);
  assert.doesNotMatch(rendered, /Send SOL by DM|11111111111111111111111111111112/);
  const route = read("../../routes/claim-links.tsx");
  assert.match(route, /claimRequestOgPath\(card\)/);
  assert.match(route, /claimLinksHead\(\{ request: isRequest, hasCard: Boolean\(card\)/);
  const api = read("../../routes/api/claim-request_.og.ts");
  assert.match(api, /parseClaimRequestCard/);
  assert.match(api, /renderClaimLinksOg\(\)/);
});

test("eth request card parses with eth caps, no address", () => {
  const card = parseClaimRequestCard("?v=1&card=eth.0_001.solportalwallet.direct");
  assert.deepEqual(card, { token: "ETH", amount: "0.001", handle: "@solportalwallet", direct: true });
  assert.match(claimRequestCardDescription(card!), /on Ethereum directly.*1 SOL of value/);
  assert.match(JSON.stringify(claimRequestCardElement(card!)), /0\.001 ETH/);
});

test("eth claim banner is generic stamp art, nothing personal rides it", () => {
  const rendered = JSON.stringify(ethClaimCardElement());
  assert.match(rendered, /Seal ETH/);
  assert.match(rendered, /Beta cap 0\.04 ETH/);
  assert.ok(rendered.includes(ETH_CLAIM_OG_ENVELOPE_DATA_URL.slice(0, 64)));
  assert.doesNotMatch(rendered.replace(ETH_CLAIM_OG_ENVELOPE_DATA_URL, ""), /0x[0-9a-fA-F]{40}|@solportalwallet|#e1m/);
  const ethReq = parseClaimRequestCard("?v=2&card=eth.0_001.-.seal")!;
  assert.ok(JSON.stringify(claimRequestCardElement(ethReq)).includes(ETH_CLAIM_OG_ENVELOPE_DATA_URL.slice(0, 64)));
});

test("bnb request card parses with bnb caps, no address", () => {
  const card = parseClaimRequestCard("?v=1&card=bnb.0_01.solportalwallet.direct");
  assert.deepEqual(card, { token: "BNB", amount: "0.01", handle: "@solportalwallet", direct: true });
  assert.match(claimRequestCardDescription(card!), /on BNB Chain directly.*1 SOL of value/);
  assert.match(JSON.stringify(claimRequestCardElement(card!)), /0\.01 BNB/);
  assert.equal(parseClaimRequestCard("?v=1&card=bnb.0_21.-.seal"), null, "over 0.2 BNB cap");
  const seal = parseClaimRequestCard("?v=2&card=bnb.0_01.-.seal")!;
  assert.match(claimRequestCardDescription(seal), /0\.2 BNB and 0\.5 SOL of value/);
});

test("bnb claim banner is generic stamp art, nothing personal rides it", () => {
  const rendered = JSON.stringify(bnbClaimCardElement());
  assert.match(rendered, /Seal BNB/);
  assert.match(rendered, /Beta cap 0\.2 BNB/);
  assert.ok(rendered.includes(BNB_CLAIM_OG_ENVELOPE_DATA_URL.slice(0, 64)));
  assert.doesNotMatch(rendered.replace(BNB_CLAIM_OG_ENVELOPE_DATA_URL, ""), /0x[0-9a-fA-F]{40}|@solportalwallet|#b1m/);
  const bnbReq = parseClaimRequestCard("?v=2&card=bnb.0_01.-.seal")!;
  assert.ok(JSON.stringify(claimRequestCardElement(bnbReq)).includes(BNB_CLAIM_OG_ENVELOPE_DATA_URL.slice(0, 64)));
});
