// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("ECOSYSTEM Solomon banner (Joe-approved Option 2, 2026-12-25)", () => {
  it("web live + Practice board carries the exact banner, emblem, Solomon and selector", () => {
    const board = read("./market-board.tsx");
    assert.match(board, /aria-label="Ecosystem"/);
    assert.match(board, /h-\[160px\]/);
    assert.match(board, /src="\/solportal-mark\.jpg"/, "real SolPortal emblem in the left circle");
    assert.match(board, /src="\/ecosystem-solomon\.svg"/, "real Solomon art, full-bleed right");
    assert.match(board, />SOLPORTAL</);
    assert.match(board, />ECOSYSTEM</);
    assert.match(board, /Every coin\. One portal\./);
    assert.match(board, /practice \? \(/, "Practice twin is explicit");
    assert.match(board, />PRACTICE</);
    assert.match(board, /onClick=\{\(\) => setPicker\(true\)\}/, "network selector still opens the picker");
    assert.doesNotMatch(board, />Market</, "old masthead title is gone from the web board");
    assert.doesNotMatch(board, /portal-dragon/, "generic portal dragon is not Solomon");
  });

  it("bottom nav reads ECOSYSTEM on web only; Telegram keeps Market", () => {
    const app = read("./app.tsx");
    assert.match(app, /item\.id === "market" && engraved \? "ECOSYSTEM" : item\.label/);
    assert.match(app, /\{ id: "market", label: "Market", icon: BarChart3 \}/, "Telegram label source unchanged");
    assert.match(app, /telegram \? <TelegramMarketView[^>]*\/> : <MarketView \/>/);
    const telegram = read("./telegram-market.tsx");
    assert.doesNotMatch(telegram, /ECOSYSTEM/);
    // Solomon art in Telegram only on the coin-detail arch (twin-3); no
    // duplicate top banner on Market (Joe phone proof 2026-12-27).
    assert.doesNotMatch(telegram, /TelegramTwinBanner/);
  });

  it("Solomon asset is an inert wrapper around the approved Bronze-card crop", () => {
    const svg = read("../../../public/ecosystem-solomon.svg");
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="320" height="648" viewBox="0 0 320 648"><image width="320" height="648" href="data:image\/webp;base64,[A-Za-z0-9+/=]+"\/><\/svg>\n?$/);
    assert.doesNotMatch(svg, /<script|href="http|onload|onclick/i);
    const encoded = svg.match(/base64,([A-Za-z0-9+/=]+)"/)?.[1] ?? "";
    const bytes = Buffer.from(encoded, "base64");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), "d34bd61d5a5e5a2c5eb25f4c1b8f4c3c3f29610ca4eec24304bc15569148e98a");
  });
});
