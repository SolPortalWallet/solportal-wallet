// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
describe("Joe demo fixes 2026-12-31", () => {
  it("Practice balance never totals fallback prices and names a partial live total", () => {
    const home = read("../../components/vela/home.tsx");
    assert.match(home, /practiceBalanceDisplay\(/);
    assert.match(home, /knownZeroTokens: PRACTICE_KNOWN_ZERO_TOKENS/);
    assert.match(home, /balanceDisplay\.totalUsd === null \? "—" : formatUsd\(balanceDisplay\.totalUsd\)/);
    assert.match(home, /Partial live total/);
    assert.match(home, /Loading live prices/);
  });
  it("More has no stale version and Incinerator naming is neutral", () => {
    const more = read("../../components/vela/more-view.tsx");
    assert.doesNotMatch(more, /0\.2\.2 beta|Incinerator for Phantom|Using Phantom or Solflare/);
    assert.match(more, /APP_VERSION = "Open beta"/);
    assert.match(more, /Incinerator for outside wallets/);
  });
  it("Bronze copy says enabled with proof still being checked, never coming soon", () => {
    for (const src of [read("./solomon-pass.ts"), read("../../components/vela/solomon-pass-view.tsx"), read("../../routes/solomon-pass.tsx")]) {
      assert.doesNotMatch(src, /Bronze Status activation (is )?coming soon|Solomon Pass is coming soon/);
      assert.match(src, /Bronze Status is enabled/);
    }
  });
  it("stake amount resets on mode/token change and clamps to the mode balance", () => {
    const stake = read("../../components/vela/stake-view.tsx");
    assert.ok((stake.match(/setAmount\(""\)/g) ?? []).length >= 5);
    assert.match(stake, /const cap = mode === "lst-unstake" \? lstBalance : solBalance/);
    const mainnet = read("../../components/vela/mainnet-more.tsx");
    assert.match(mainnet, /setSymbol\(r\.symbol\);\s+setAmount\(""\);/);
    assert.match(mainnet, /setDirection\(d\);\s+setAmount\(""\);/);
  });
});
