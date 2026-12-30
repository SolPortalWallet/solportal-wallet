// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("background refuses devnet sign-only at admission and at approve", () => {
  const bg = read("src/background/index.ts");
  assert.match(bg, /devnetSignOnlyRefusal\(params\.method, network\)/);
  assert.match(bg, /devnetSignOnlyRefusal\(p\.params\.method, p\.network\)/);
});

test("x card unverified mint: no green check, no Buy, full mint shown", () => {
  const card = read("src/content/x-coin.ts");
  const unverified = card.slice(card.indexOf('result.state === "unverified-mint"'), card.indexOf('result.state !== "verified"'));
  assert.match(unverified, /Not verified/);
  assert.match(unverified, /Mint: \$\{esc\(t\.mint\)\}/);
  assert.doesNotMatch(unverified, /✓ Token Check|Buy in SolPortal|#4ade80/);
  assert.match(card, /Mint: \$\{esc\(t\.mint\)\}/, "verified card also shows full mint");
});
