// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { XRAY_SCROLL_OFFSET, xrayScrollBehavior, xrayScrollTarget, xrayScrollTop } from "@/lib/vela/xray-scroll";

const view = readFileSync(fileURLToPath(new URL("../../components/vela/xray-view.tsx", import.meta.url)), "utf8");

describe("xray auto-scroll", () => {
  it("takes loading and done to the scan, request errors back to the form", () => {
    assert.equal(xrayScrollTarget({ kind: "loading" }), "results");
    assert.equal(xrayScrollTarget({ kind: "done" }), "results");
    assert.equal(xrayScrollTarget({ kind: "error", address: "some-address" }), "form");
  });

  it("never jumps for idle or a locally invalid address", () => {
    assert.equal(xrayScrollTarget({ kind: "idle" }), null);
    assert.equal(xrayScrollTarget({ kind: "error" }), null);
    assert.equal(xrayScrollTarget({ kind: "error", address: "" }), null);
  });

  it("measures below the sticky header and clamps at the page top", () => {
    assert.equal(XRAY_SCROLL_OFFSET, 80);
    assert.equal(xrayScrollTop(700, 0), 620);
    assert.equal(xrayScrollTop(-200, 900), 620);
    assert.equal(xrayScrollTop(40, 0), 0);
    assert.equal(xrayScrollTop(0, 0), 0);
  });

  it("respects reduced motion", () => {
    assert.equal(xrayScrollBehavior(true), "auto");
    assert.equal(xrayScrollBehavior(false), "smooth");
  });

  it("view defers two frames, cancels on touch/wheel, and blurs only valid submits", () => {
    assert.doesNotMatch(view, /\.scrollIntoView\(/);
    assert.match(view, /requestAnimationFrame\(\(\) => \{\s+raf = window\.requestAnimationFrame/);
    assert.match(view, /addEventListener\("touchstart", cancel/);
    assert.match(view, /addEventListener\("wheel", cancel/);
    assert.match(view, /if \(isSolanaAddress\(input\.trim\(\)\)\) inputRef\.current\?\.blur\(\);/);
    assert.doesNotMatch(view, /behavior: "smooth"/);
  });
});
