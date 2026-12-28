// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

describe("telegram solana twin banner", () => {
  it("no duplicate top banner on Home/Market (Joe phone proof 2026-12-27: crowded)", () => {
    assert.doesNotMatch(read("./ton-home.tsx"), /TelegramTwinBanner/);
    assert.doesNotMatch(read("./telegram-market.tsx"), /TelegramTwinBanner/);
    // One Market header max, wallet card on Home untouched.
    assert.match(read("./telegram-market.tsx"), /data-testid="ton-market-header"/);
    assert.match(read("./ton-home.tsx"), /<BalanceCard/);
  });

  it("Solomon Pass emblem in Telegram tools, door unchanged", () => {
    const assets = read("./telegram-assets.tsx");
    assert.match(assets, /art="solomon-pass-emblem\.svg"/);
    assert.match(assets, /window\.location\.assign\("\/solomon-pass"\)/);
  });
});
