// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// iOS safe-area guard: with viewport-fit=cover the page draws under the status bar, so every top bar
// that touches the top edge must pad itself by the inset (the shared `safe-header` utility).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const V = "src/components/vela/";

test("root meta draws edge to edge with a translucent iOS status bar", () => {
  const root = read("src/routes/__root.tsx");
  assert.match(root, /viewport-fit=cover/);
  assert.match(root, /apple-mobile-web-app-status-bar-style", content: "black-translucent"/);
});

test("styles define the shared safe-area utilities", () => {
  const css = read("src/styles.css");
  assert.match(css, /@utility safe-header\s*\{[^}]*padding-top: env\(safe-area-inset-top/);
  assert.match(css, /@utility safe-header\s*\{[^}]*safe-area-inset-left[^}]*safe-area-inset-right/);
  assert.match(css, /@utility safe-page-top\s*\{[^}]*safe-area-inset-top/);
});

test("standalone page headers pad below the status bar", () => {
  for (const f of ["token-check-view.tsx", "xray-view.tsx", "wrapped-view.tsx", "external-incinerator-view.tsx"]) {
    const src = read(V + f);
    const headers = src.match(/<header className="[^"]*"/g) ?? [];
    assert.ok(headers.length > 0, `${f} has a header`);
    for (const h of headers) {
      if (/sticky|fixed/.test(h)) assert.match(h, /\bsafe-header\b/, `${f}: ${h}`);
    }
  }
});

test("headerless standalone pages start below the status bar", () => {
  assert.match(read(V + "claim-view.tsx"), /<main className="safe-page-top /);
  assert.match(read(V + "partner-view.tsx"), /safe-page-top/);
});

test("in-app shell pads the top, and full-screen overlays that cover it pad themselves", () => {
  assert.match(read(V + "app.tsx"), /<section className="[^"]*pt-\[env\(safe-area-inset-top\)\]/);
  for (const f of ["browser-view.tsx", "token-picker.tsx", "mainnet-success.tsx"]) {
    const src = read(V + f);
    const overlays = src.match(/className="[^"]*absolute inset-0 z-[^"]*flex flex-col[^"]*"/g) ?? [];
    assert.ok(overlays.length > 0, `${f} has a full-screen overlay`);
    for (const o of overlays) assert.match(o, /\bsafe-header\b/, `${f}: ${o}`);
  }
});

test("back / Wallet / close controls are at least 44px tap targets", () => {
  for (const f of ["token-check-view.tsx", "survival-radar-view.tsx", "xray-view.tsx", "wrapped-view.tsx", "external-incinerator-view.tsx"]) {
    assert.match(read(V + f), /<ToolWalletBack[\s/>]/, `${f} has the shared Wallet control`);
  }
  const wallet = read(V + "tool-wallet-back.tsx");
  assert.match(wallet, /href="\/"[\s\S]{0,240}\bh-11 min-h-11\b/);
  assert.match(read(V + "more-ui.tsx"), /aria-label="Back"[\s\S]{0,120}size-11/);
  for (const m of read(V + "browser-view.tsx").match(/aria-label="Close browser" className="[^"]*"/g)) assert.match(m, /size-11/);
});

test("sticky tool headers are not trapped by an overflow scroll container", () => {
  // overflow-x:hidden makes the other axis compute to auto, so a sticky
  // header sticks to that non-scrolling wrapper and scrolls away (Joe's
  // 2026-12-16 iPhone Token Check). Clip contains x without that container.
  for (const f of ["token-check-view.tsx", "xray-view.tsx", "wrapped-view.tsx", "survival-radar-view.tsx", "external-incinerator-view.tsx"]) {
    const src = read(V + f);
    assert.match(src, /app-frame[^"]*\boverflow-x-clip\b/, f);
    assert.doesNotMatch(src, /\boverflow-x-hidden\b/, f);
  }
});
