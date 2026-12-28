// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
describe("telegram solana twin banner", () => {
  it("GRAM-first banner on TON Home and Market, presentation only", () => {
    const banner = read("./telegram-twin-banner.tsx");
    expect(banner).toContain("ecosystem-solomon.svg");
    expect(banner).not.toMatch(/onClick|fetch\(|75|25 GRAM/);
    expect(read("./ton-home.tsx")).toContain('title="GRAM WALLET"');
    expect(read("./telegram-market.tsx")).toContain('title="MARKET"');
  });
  it("Solomon Pass emblem in Telegram tools, door unchanged", () => {
    const assets = read("./telegram-assets.tsx");
    expect(assets).toContain('art="solomon-pass-emblem.svg"');
    expect(assets).toContain('window.location.assign("/solomon-pass")');
  });
});
