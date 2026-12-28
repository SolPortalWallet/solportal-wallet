// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

describe("telegram solana twin banner", () => {
  it("GRAM-first banner on TON Home and Market, presentation only", () => {
    const banner = read("./telegram-twin-banner.tsx");
    assert.match(banner, /ecosystem-solomon\.svg/);
    assert.doesNotMatch(banner, /onClick|fetch\(|75|25 GRAM/);
    assert.match(read("./ton-home.tsx"), /title="GRAM WALLET"/);
    assert.match(read("./telegram-market.tsx"), /title="MARKET"/);
  });

  it("Solomon Pass emblem in Telegram tools, door unchanged", () => {
    const assets = read("./telegram-assets.tsx");
    assert.match(assets, /art="solomon-pass-emblem\.svg"/);
    assert.match(assets, /window\.location\.assign\("\/solomon-pass"\)/);
  });
});
