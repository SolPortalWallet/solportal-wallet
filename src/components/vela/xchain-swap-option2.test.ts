// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("cross-chain swap Option 2 revised (Joe-approved 2026-12-26, no extra BNB bubble)", () => {
  it("shared Option 2 pieces: real Solomon hero, brand line, yellow/black, 2x2 chain grid", () => {
    const ui = read("./xchain-panel-ui.tsx");
    assert.match(ui, /src="\/ecosystem-solomon\.svg"/, "real approved Solomon art, top-right");
    assert.doesNotMatch(ui, /portal-dragon/, "no generic dragon");
    assert.match(ui, /◆ SOLPORTAL/);
    assert.match(ui, /#ffd21f/, "approved yellow accent");
    assert.match(ui, /grid-cols-2/, "2x2 chain grid, Bitcoin fully visible, no horizontal clipping");
    assert.match(ui, /XCHAIN_CHAIN_IDS\.map/, "all four chains from the one list");
    assert.match(ui, /role="radiogroup" aria-label="Network to receive on"/);
    assert.match(ui, /aria-checked=\{on\}/);
    assert.match(ui, /onPick\(id\)/, "chain selection handler preserved");
  });

  it("Practice twin uses Option 2 and drops the standalone coin bubble", () => {
    const practice = read("./practice-xchain.tsx");
    assert.match(practice, /XchainOption2Header/);
    assert.match(practice, /XchainChainGrid/);
    assert.doesNotMatch(practice, /HScrollFade/, "horizontal pills that clipped Bitcoin are gone");
    assert.doesNotMatch(practice, /Coin to receive on/, "extra standalone BNB/coin bubble removed");
    assert.doesNotMatch(practice, /chipDests/, "redundant single-native chip row removed");
    // Selection + honesty preserved: chain pick, YOU RECEIVE row, cap, simulated wording.
    assert.match(practice, /onPick=\{pickChain\}/);
    assert.match(practice, /on \$\{net\.name\}/, "YOU RECEIVE coin row kept");
    assert.match(practice, /beta cap \$\{XCHAIN_MAX_SOL\} SOL/);
    assert.match(practice, /simulated estimate, not a live quote/);
    assert.match(practice, /PRACTICE_LABEL|Practice — no real coins move/);
  });

  it("mainnet web twin uses Option 2; Telegram (tonOnly) keeps its own panel", () => {
    const mainnet = read("./mainnet-sol-to-gram.tsx");
    assert.match(mainnet, /XchainOption2Header/);
    assert.match(mainnet, /XchainChainGrid/);
    assert.doesNotMatch(mainnet, /HScrollFade/, "horizontal pills that clipped Bitcoin are gone");
    assert.doesNotMatch(mainnet, /Coin to receive on/, "extra standalone BNB/coin bubble removed on web");
    assert.match(mainnet, /tonOnly \? \(/, "Telegram header branch kept separate");
    assert.match(mainnet, /sol-to-ton\.webp/, "Telegram art untouched");
    assert.match(mainnet, /on \{net\.name\}/, "YOU RECEIVE coin row kept");
    assert.match(mainnet, /Estimated, not guaranteed · live Instaswap quote/);
    assert.match(mainnet, /up to \$\{XCHAIN_MAX_SOL\} SOL per swap/);
  });
});
