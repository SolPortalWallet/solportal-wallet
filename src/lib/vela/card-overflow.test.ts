// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// Cathedral Guard (light, huge gold coin in the art) read as a page-wide gold
// circle on More/Stake live checks. Every card-art surface must paint-contain
// its art inside its own rounded card; no card image may opt out of max-width.
describe("card artwork containment on every surface", () => {
  const balance = read("../../components/vela/balance-card.tsx");
  const more = read("../../components/vela/more-view.tsx");
  const home = read("../../components/vela/home.tsx");
  const mainnetUi = read("../../components/vela/mainnet-ui.tsx");
  const stake = read("../../components/vela/stake-view.tsx");

  it("balance card and skin-picker thumbnails are paint-contained", () => {
    assert.match(balance, /relative isolate overflow-hidden rounded-\[28px\] border \[contain:paint\]/);
    assert.match(balance, /data-card-art[^>]*overflow-hidden rounded-\[inherit\] \[contain:paint\]/);
    assert.match(balance, /relative isolate block aspect-\[16\/10\] overflow-hidden[^"]*\[contain:paint\]/);
  });

  it("More profile/tool cards are paint-contained with a contrast scrim", () => {
    assert.match(more, /relative isolate mt-1 overflow-hidden rounded-card[^"]*\[contain:paint\]/);
    assert.match(more, /data-profile-card-art[^>]*overflow-hidden rounded-\[inherit\] \[contain:paint\]/);
    assert.match(more, /object-\[72%_18%\] opacity-80/);
    // Scrim strong under the left text, clear on the right so the art actually shows
    // (Joe 2027-01-02: opacity-40 under the old 0.62-0.97 scrim hid the picture).
    assert.match(more, /rgb\(9 9 11 \/ 0\.96\) 0%/);
    assert.match(more, /rgb\(9 9 11 \/ 0\.15\) 100%/);
    assert.equal((more.match(/\[contain:paint\]/g) ?? []).length >= 4, true);
  });

  it("HeroFrame, Engraved and Stake marks contain their art", () => {
    assert.match(home, /relative isolate overflow-hidden rounded-\[32px\][^"]*\[contain:paint\]/);
    assert.match(mainnetUi, /relative isolate overflow-hidden rounded-card[^"]*\[contain:paint\]/);
    assert.match(stake, /overflow-x-clip px-5/);
    assert.match(stake, /overflow-hidden rounded-full border border-line bg-surface-2 \[contain:paint\]/);
  });

  it("no card-art image opts out of its card width", () => {
    for (const src of [balance, more]) assert.equal(src.includes("max-w-none"), false);
  });
});
