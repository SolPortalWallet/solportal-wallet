// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const controls = read("../../components/vela/claim-stamp-controls.tsx");
const page = read("../../components/vela/claim-links-page.tsx");
const eth = read("../../components/vela/eth-claim-sender.tsx");
const bnb = read("../../components/vela/bnb-claim-sender.tsx");

test("Design 5 stamp rail: five networks, BNB live, BTC gated SOON tap-why", () => {
  for (const t of ['ticker: "SOL"', 'ticker: "ETH"', 'ticker: "BNB"', 'ticker: "BTC"', 'ticker: "GRAM"']) {
    assert.ok(controls.includes(t), t);
  }
  assert.match(controls, /coming soon — not live yet/);
  assert.ok(controls.includes('{ id: "bnb", ticker: "BNB", name: "BNB Chain", soon: false }'), "BNB stamp live");
  assert.ok(controls.includes('{ id: "btc", ticker: "BTC", name: "Bitcoin", soon: true }'), "BTC stamp still SOON");
  assert.match(controls, /SOL, ETH, BNB and GRAM work today/);
  assert.match(controls, /min-h-\[58px\]/);
  assert.ok(page.includes("<ClaimStampRail"));
  assert.ok(!page.includes("GRAM · Telegram</button>"), "old clunky slider gone");
});

test("amount/day engraved tickets on Solana, request, ETH and BNB twins", () => {
  assert.match(controls, /min-h-\[52px\]/);
  assert.ok((page.match(/<ClaimTicketButton/g) ?? []).length >= 3, "request + send + days");
  assert.ok((eth.match(/<ClaimTicketButton/g) ?? []).length >= 3, "ETH presets + custom + days");
  assert.ok(eth.includes('secondary="Enter"'));
  assert.ok((bnb.match(/<ClaimTicketButton/g) ?? []).length >= 3, "BNB presets + custom + days");
  assert.ok(bnb.includes('secondary="Enter"'));
});
