// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mainnetFeesEnabled } from "./mainnet-fees.ts";

const KEYS = ["VITE_MAINNET_FEES_ENABLED", "MAINNET_FEES_ENABLED"];
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

test("mainnet fees are off by default", () => {
  assert.equal(mainnetFeesEnabled(), false);
});

test("mainnet fees turn on only with an explicit true", () => {
  process.env.MAINNET_FEES_ENABLED = "true";
  assert.equal(mainnetFeesEnabled(), true);
  process.env.MAINNET_FEES_ENABLED = "1";
  assert.equal(mainnetFeesEnabled(), false);
  process.env.VITE_MAINNET_FEES_ENABLED = "TRUE";
  assert.equal(mainnetFeesEnabled(), true);
});
