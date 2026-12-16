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

  it("the hero icon itself embers on focus, with no delay near the request", () => {
    assert.match(xray, /function DragonIcon/);
    assert.match(xray, /fire=\{addressFocused \? "ember" : "idle"\}/);
    assert.match(xray, /onFocus=\{\(\) => setAddressFocused\(true\)\}/);
    assert.match(xray, /onBlur=\{\(\) => setAddressFocused\(false\)\}/);
    // Fast or slow, the scan path itself has no timer, minimum loading or sleep.
    const scan = xray.slice(xray.indexOf("const scan = useCallback"), xray.indexOf("useEffect(() => {\n    if (initialAddress"));
    assert.doesNotMatch(scan, /setTimeout|setInterval|sleep|REVEAL_MS/);
    assert.match(scan, /setState\(\{ kind: "done", report: body \}\)/);
  });

  it("one non-blocking burst only on a graded result, never errors or no-grade", () => {
    assert.equal(xray.split('fire="burst"').length - 1, 1);
    const report = xray.slice(xray.indexOf("function Report("));
    assert.match(report, /fire="burst"/);
    const noGrade = xray.slice(xray.indexOf("function NoGradeReport"), xray.indexOf("function Report("));
    assert.doesNotMatch(noGrade, /burst/);
    // Absolute + pointer-events none: no layout shift, no tap stealing. Both = ends gone,
    // so re-renders and scroll cannot replay it; only a remount (a new scan) can.
    assert.match(xray, /className="absolute top-4 right-4 z-10 size-14"/);
    assert.match(styles, /\.xray-icon-dragon__flame \{[^}]*position: absolute;[^}]*pointer-events: none;/s);
    assert.match(styles, /animation: xray-icon-burst 1500ms[^;]*both;/);
    assert.match(styles, /@keyframes xray-icon-burst \{[\s\S]*?100% \{[^}]*opacity: 0;/);
    assert.doesNotMatch(styles, /xray-icon-burst[^;]*infinite/);
  });

  it("gold coin medal keeps the live grade and score, hardcodes neither", () => {
    const medal = xray.slice(xray.indexOf("function ScoreMedal"), xray.indexOf("function CopyAddress"));
    assert.match(medal, /xray-coin-rim/);
    assert.match(medal, /\{grade\}/);
    assert.match(medal, /medalTarget\(score\)/);
    assert.doesNotMatch(medal, /A\+|100\/100|#14f195/);
    assert.match(medal, /aria-label=\{`Grade \$\{grade\}, \$\{target\} out of 100/);
    // Passed checks stay gold even on an F; only the failed segment warns.
    assert.match(medal, /check\.ok \? "#e0b86a" : check\.color/);
  });

  it("reduced motion gets a still icon with no flame at all", () => {
    const reduced = styles.slice(styles.indexOf("@media (prefers-reduced-motion: reduce)"));
    assert.match(reduced, /\.xray-icon-dragon__flame \{\s*display: none;/);
  });
});
