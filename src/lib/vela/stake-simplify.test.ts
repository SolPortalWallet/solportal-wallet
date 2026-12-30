// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { visibleStakeOptions } from "@/lib/vela/stake";

/**
 * Joe 2026-12-30: simplify staking on both twins — Jito first, a few liquid options
 * visible, the rest (and Practice native validators) behind a tap. Presentation only:
 * same options, same order after Jito, selection never hidden.
 */
const rows = ["mSOL", "bSOL", "INF", "JupSOL", "JitoSOL"].map((symbol) => ({ symbol }));

test("Jito first, three visible when collapsed", () => {
  assert.deepEqual(visibleStakeOptions(rows, "JitoSOL", false).map((r) => r.symbol), ["JitoSOL", "mSOL", "bSOL"]);
});

test("expanded shows every option, Jito still first, rest in original order", () => {
  assert.deepEqual(visibleStakeOptions(rows, "JitoSOL", true).map((r) => r.symbol), ["JitoSOL", "mSOL", "bSOL", "INF", "JupSOL"]);
});

test("a selected option beyond the fold stays visible when collapsed", () => {
  assert.deepEqual(visibleStakeOptions(rows, "INF", false).map((r) => r.symbol), ["JitoSOL", "mSOL", "bSOL", "INF"]);
});

test("short lists pass through untouched apart from Jito-first", () => {
  assert.deepEqual(visibleStakeOptions([{ symbol: "mSOL" }], "mSOL", false).map((r) => r.symbol), ["mSOL"]);
  assert.deepEqual(visibleStakeOptions([], null, false), []);
});

test("both twins collapse behind a tap; Practice native validators start closed", () => {
  const practice = readFileSync(new URL("../../components/vela/stake-view.tsx", import.meta.url), "utf8");
  const mainnet = readFileSync(new URL("../../components/vela/mainnet-more.tsx", import.meta.url), "utf8");
  assert.match(practice, /visibleStakeOptions\(/);
  assert.match(practice, /More liquid staking options/);
  assert.match(practice, /Advanced: native validators/);
  assert.match(practice, /useState\(false\)/);
  assert.match(mainnet, /visibleStakeOptions\(/);
  assert.match(mainnet, /More liquid staking options/);
});
