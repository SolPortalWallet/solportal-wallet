// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Joe 2026-12-30: Security page "nothing is clickable" — rows looked tappable, did nothing. */
const src = readFileSync(new URL("../../components/vela/mainnet-more.tsx", import.meta.url), "utf8");

test("Security rows are real buttons with chevrons and actions", () => {
  assert.match(src, /<button type="button" onClick=\{onClick\}/);
  assert.match(src, /ChevronRight/);
  assert.match(src, /min-h-14/);
  for (const action of ["copyWallet", "security-reveal", "security-change-password", "onFaceIdTap", "lockNow"]) {
    assert.match(src, new RegExp(action), action);
  }
  const rows = src.match(/<SecRow[^>]*onClick=/g) ?? [];
  assert.ok(rows.length >= 5, `expected >=5 tappable SecRows, got ${rows.length}`);
});

test("Security Design 3 Solomon Vault arch (Joe pick 2026-12-30)", () => {
  assert.match(src, /SOLOMON VAULT/);
  assert.match(src, /Your keys\. Your control\./);
  assert.match(src, /ecosystem-solomon\.svg/);
  assert.match(src, /Beta caps stay on while SolPortal is in testing/);
});
