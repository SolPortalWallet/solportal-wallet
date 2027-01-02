// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe 2027-01-02: the Home carousel's Token Check banner is replaced by the
 * Claim Links mail banner, same slide size as the others. Explore keeps its
 * Token Check banner; destinations stay secret-free.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const banners = readFileSync(fileURLToPath(new URL("./explore-banners.tsx", import.meta.url)), "utf8");
const home = banners.slice(banners.indexOf("function useHomeBanners"), banners.indexOf("function useBanners"));
const explore = banners.slice(banners.indexOf("function useBanners"), banners.indexOf("/** Home banners"));

describe("Home mail banner replaces Token Check", () => {
  it("Home slide is the approved mail copy, art and claim-links destination", () => {
    assert.match(home, /id: "claim-links-mail"/);
    assert.match(home, /kicker: "Claim Links"/);
    assert.match(home, /title: "Seal it\. DM it\. Take it back\."/);
    assert.match(home, /body: "SOL · ETH · BNB · BTC · GRAM"/);
    assert.match(home, /image: "\/banners\/claim-links-mail\.svg"/);
    // Practice door is the simulated in-app page; mainnet is the real route.
    assert.match(home, /go: practice \? \(\) => setMore\("claim-links"\) : \(\) => window\.location\.assign\("\/claim-links"\)/);
    assert.doesNotMatch(home, /practice=1/);
    assert.doesNotMatch(home, /token-check|Check any token/);
  });

  it("Explore keeps Token Check and the shared slide size is unchanged", () => {
    assert.match(explore, /id: "token-check"/);
    assert.match(banners, /aspect-\[1000\/558\] min-h-\[11\.75rem\]/);
  });

  it("mail art asset ships at the other banners' 1000x558 size", () => {
    const path = fileURLToPath(new URL("../../../public/banners/claim-links-mail.svg", import.meta.url));
    const svg = readFileSync(path, "utf8");
    assert.ok(statSync(path).size > 10_000, "asset is a real image, not a stub");
    assert.match(svg, /width="1000" height="558"/);
    // Same SVG-wrapped webp pattern as xray-dragon.svg.
    const encoded = svg.match(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/)?.[1];
    assert.ok(encoded, "embedded webp present");
    const buf = Buffer.from(encoded, "base64");
    // WebP VP8X/VP8L/VP8 dimension fields all encode width-1/height-1; the
    // generated asset is lossy VP8: frame tag(3) + magic(3) + scale/dims(4).
    const riff = buf.toString("ascii", 0, 4);
    assert.equal(riff, "RIFF");
    const chunk = buf.toString("ascii", 12, 16);
    let width = 0;
    let height = 0;
    if (chunk === "VP8 ") {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === "VP8X") {
      width = 1 + buf.readUIntLE(24, 3);
      height = 1 + buf.readUIntLE(27, 3);
    } else if (chunk === "VP8L") {
      const bits = buf.readUInt32LE(21);
      width = 1 + (bits & 0x3fff);
      height = 1 + ((bits >> 14) & 0x3fff);
    }
    assert.equal(width, 1000);
    assert.equal(height, 558);
  });
});
