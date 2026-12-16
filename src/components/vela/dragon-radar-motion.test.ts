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
const fire = read("./dragon-fire.tsx");
const video = read("./dragon-video.tsx");
import { dragonVideoAllowed } from "./dragon-video-rules.ts";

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

  it("the landing dragon replaces the square icon, with no delay near the request", () => {
    assert.equal(xray.split('<DragonVideo variant="landing" />').length - 1, 1);
    assert.doesNotMatch(xray, /function DragonIcon|addressFocused|DragonFireCanvas/);
    // Spacing offsets keep Run X-ray on the first phone screen (measured in harness).
    assert.match(xray, /px-5 pt-5 text-center sm:pt-12/);
    assert.match(video, /max-w-\[340px\]/);
    // Landing keeps its reserved frame on poster failure; only result may vanish.
    assert.match(video, /posterFailed && variant === "result"/);
    // Fast or slow, the scan path itself has no timer, minimum loading or sleep.
    const scan = xray.slice(xray.indexOf("const scan = useCallback"), xray.indexOf("useEffect(() => {\n    if (initialAddress"));
    assert.doesNotMatch(scan, /setTimeout|setInterval|sleep|REVEAL_MS/);
    assert.match(scan, /setState\(\{ kind: "done", report: body \}\)/);
  });

  it("realistic video on landing and graded result, never errors or no-grade reports", () => {
    assert.equal(xray.split("<DragonVideo />").length - 1, 1);
    assert.equal(xray.split('mode="burst"').length - 1, 0);
    const report = xray.slice(xray.indexOf("function Report("));
    assert.match(report, /<ResultDragon \/>/);
    const noGrade = xray.slice(xray.indexOf("function NoGradeReport"), xray.indexOf("function Report("));
    assert.doesNotMatch(noGrade, /ResultDragon|DragonVideo|dragon-hero/);
    // Natural aspect, poster under, visible only once playing.
    assert.match(video, /aspect-\[700\/368\]/);
    assert.match(video, /dragon-hero-poster\.svg/);
    assert.match(video, /playing \? "opacity-100" : "opacity-0"/);
    assert.match(video, /preload="none"/);
    assert.match(video, /IntersectionObserver/);
    assert.match(video, /document\.hidden/);
    assert.match(video, /pointer-events-none/);
    assert.doesNotMatch(video, /controls=|autoPlay/);
    // Loading unchanged: still plus sprites, no MP4 during a scan.
    const loading = xray.slice(xray.indexOf("function DragonFire"), xray.indexOf("function ScanningState"));
    assert.doesNotMatch(loading, /dragon-hero|DragonVideo/);
  });

  it("reduced motion or Data Saver never fetches; rejection leaves poster", () => {
    assert.equal(dragonVideoAllowed(false, false), true);
    assert.equal(dragonVideoAllowed(true, false), false);
    assert.equal(dragonVideoAllowed(false, true), false);
    assert.equal(dragonVideoAllowed(true, true), false);
    // Gate returns before any src is set; src exists only inside play().
    assert.ok(video.indexOf("dragonVideoAllowed(reduced, saveData)") < video.indexOf('video.src = "/brand/dragon-hero.mp4"'));
    assert.match(video, /video\.play\(\)\.catch/);
    assert.match(video, /setPlaying\(false\)/);
    assert.ok(statSync(url("../../../public/brand/dragon-hero-poster.svg")).size < 60_000);
  });

  it("fire is living particles from the measured snout, not a scaled sprite", () => {
    // Hero ember canvas retired with the icon; loading keeps its own sprites.
    assert.doesNotMatch(xray, /mode="ember"/);
    assert.doesNotMatch(xray, /xray-icon-dragon__flame/);
    assert.doesNotMatch(styles, /xray-icon-burst|xray-icon-ember/);
    assert.match(fire, /requestAnimationFrame/);
    assert.match(fire, /particles\.push/);
    assert.match(fire, /ember: boolean/);
    assert.match(fire, /prefers-reduced-motion: reduce/);
    // No timer drives the scan; the canvas only animates itself.
    assert.doesNotMatch(fire, /setTimeout|setInterval|fetch/);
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
    assert.match(reduced, /\.xray-dragon-fire-canvas \{\s*display: none;/);
  });
});
