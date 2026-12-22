// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAINNET_PINNED } from "./mainnet-portfolio.ts";
import { POPULAR_TOKENS } from "./token-picker.ts";
import { USDT_MINT } from "./mainnet-swap.ts";

// A typo in a pinned mint sends users to a token that does not exist (USDT shipped as Es9v…tBhq).
test("pinned Home coins use the canonical mints", () => {
  const popular = new Map(POPULAR_TOKENS.map((t) => [t.symbol, t.mint]));
  for (const pin of MAINNET_PINNED) {
    const want = popular.get(pin.symbol);
    if (want) assert.equal(pin.mint, want, `${pin.symbol} mint`);
    assert.match(pin.mint, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  }
  // USDT left the pinned defaults (Joe, 2026-12-22): no zero row on mainnet
  // Home, held USDT still lists as a token row. Its canonical mint stays
  // pinned where swap needs it.
  assert.equal(MAINNET_PINNED.some((p) => p.symbol === "USDT"), false);
  assert.equal(popular.get("USDT"), USDT_MINT);
});

test("pinned coins with bundled logos point at local files", () => {
  for (const pin of MAINNET_PINNED) if (pin.icon) assert.match(pin.icon, /^\/tokens\/[a-z]+\.webp$/);
});
