// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const route = readFileSync("src/routes/claim-links.tsx", "utf8");
const page = readFileSync("src/components/vela/claim-links-page.tsx", "utf8");
const view = readFileSync("src/components/vela/claim-view.tsx", "utf8");

test("sender route indexable generic OG, never reads fragment", () => {
  assert.match(route, /createFileRoute\("\/claim-links"\)/);
  assert.match(route, /claimLinksHead/);
  assert.doesNotMatch(route, /\bCLAIM_OG_PATH\b/);
  assert.doesNotMatch(route, /noindex|location\.hash|takeClaimFragment|decodeClaimFragment/);
});
test("no-wallet CTA", () => {
  assert.match(page, /claim-no-wallet/);
  assert.match(page, /No wallet in this browser yet/);
  assert.match(page, /Create my wallet/);
});
test("bare receiver missing code + door", () => {
  assert.match(view, /missing its claim code/);
  assert.match(view, /href="\/claim-links"/);
});

test("telegram guard: sender refuses in Mini App however reached", () => {
  assert.match(page, /useTelegramMode/);
  assert.match(page, /Claim links aren&apos;t available in Telegram/);
  // Inner sender only mounts outside Telegram.
  assert.match(page, /if \(!telegram\) return <ClaimLinksSender initialChain=\{initialChain\} \/>/);
  assert.doesNotMatch(page, /export default function ClaimLinksSender/);
});
