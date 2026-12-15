// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const url = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const read = (name: string) => readFileSync(url(name), "utf8");
const xray = read("./xray-view.tsx");
const radar = read("./survival-radar-view.tsx");
const styles = read("../../styles.css");

describe("dragon X-ray and Radar motion", () => {
  it("uses one optimized dragon scene with fail-soft art and no invented progress", () => {
    assert.match(xray, /function DragonFire/);
    assert.match(xray, /src="\/banners\/xray-dragon\.svg"/);
    assert.match(xray, /onError=\{\(\) => setFailed\(true\)\}/);
    assert.match(xray, /role="status" aria-live="polite" aria-busy="true"/);
    assert.doesNotMatch(xray, /xray-progress|SCAN_LINES/);
    assert.doesNotMatch(styles, /@keyframes xray-progress/);
    // Phone budget: detailed scene plus icon stay well under the 889 KB source art.
    assert.ok(statSync(url("../../../public/banners/xray-dragon.svg")).size < 100_000);
    assert.ok(statSync(url("../../../public/more-art/xray-dragon.svg")).size < 40_000);
    assert.ok(statSync(url("../../../public/brand/xray-dragon-fire.svg")).size < 80_000);
  });

  it("keeps Radar motion decorative, offscreen-paused and separate from data", () => {
    assert.match(radar, /radar-motion__sweep/);
    assert.match(radar, /IntersectionObserver/);
    assert.match(radar, /radar-motion--paused/);
    assert.match(radar, /<ArtBanner src="\/more-art\/survival-radar\.svg" tall radar \/>/);
    assert.match(styles, /animation-play-state: paused/);
  });

  it("stops fire, sweep, rings and blips for reduced motion", () => {
    const reduced = styles.slice(styles.indexOf(".xray-radar-sweep,\n  .xray-ping,"));
    for (const name of [
      ".xray-fire",
      ".radar-motion__sweep",
      ".radar-motion__ring",
      ".radar-motion__blip",
    ]) {
      assert.ok(reduced.includes(name), name);
    }
    assert.match(reduced, /animation: none/);
  });
});
