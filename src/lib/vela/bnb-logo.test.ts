// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Joe 2026-12-30: Home BNB row showed a yellow circle with tiny black diamonds — wrong and
 * unreadable at row size. The official mark is a black circle with large yellow diamond
 * chevrons. Every BNB surface (Home mainnet/Practice, Swap cross-chain both directions,
 * ECOSYSTEM/Market, coin detail, Telegram Market) reads this one shared asset.
 */
const svg = readFileSync(new URL("../../../public/tokens/bnb-v2.svg", import.meta.url), "utf8");

test("BNB mark: black circle, not a yellow disc", () => {
  assert.match(svg, /<circle[^>]*fill="#0b0e11"/i, "black circle background");
  assert.doesNotMatch(svg, /<rect[^>]*fill="#f3ba2f"/i, "no yellow rounded-rect disc");
  assert.doesNotMatch(svg, /<circle[^>]*fill="#f[03]ba2f"/i, "no yellow circle background");
});

test("BNB mark: large yellow diamond chevrons on top", () => {
  assert.match(svg, /fill="#f0b90b"/i, "BNB yellow foreground");
  // Top + bottom chevrons and center/side diamonds: at least five yellow shapes or one
  // path with at least five subpaths, spanning most of the 32px viewBox (readable at row size).
  const yellowPaths = [...svg.matchAll(/<path[^>]*fill="#f0b90b"[^>]*d="([^"]+)"/gi)].map((m) => m[1]);
  const subpaths = yellowPaths.join(" ").match(/[Mm]/g)?.length ?? 0;
  assert.ok(subpaths >= 5, `expected >=5 diamond/chevron subpaths, got ${subpaths}`);
});

test("BNB mark: versioned URL + SW bump beat stale phone cache (Joe 2026-12-30)", () => {
  const sw = readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /VERSION = "sp-v5"/);
  for (const f of ["mainnet-portfolio.ts","market-networks.ts","xchain-practice.ts","xchain-targets.ts"]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.match(src, /\/tokens\/bnb-v2\.svg/, f);
    assert.doesNotMatch(src, /"\/tokens\/bnb\.svg"/, f);
  }
});
