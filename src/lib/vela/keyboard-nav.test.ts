// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isKeyboardOpen } from "./keyboard-nav.ts";

test("nav comes back when nothing editable is focused, even if the viewport never restored", () => {
  // Joe's stuck More page: keyboard closed, visualViewport left at 500 of 900.
  assert.equal(isKeyboardOpen({ visualHeight: 500, innerHeight: 900, scale: 1, editableFocused: false }), false);
  assert.equal(isKeyboardOpen({ visualHeight: 500, innerHeight: 900, editableFocused: false }), false);
});

test("hides the nav while typing with the keyboard up", () => {
  assert.equal(isKeyboardOpen({ visualHeight: 500, innerHeight: 900, scale: 1, editableFocused: true }), true);
});

test("shows the nav while a field is focused but the keyboard is down", () => {
  assert.equal(isKeyboardOpen({ visualHeight: 880, innerHeight: 900, scale: 1, editableFocused: true }), false);
  assert.equal(isKeyboardOpen({ visualHeight: 675, innerHeight: 900, scale: 1, editableFocused: true }), false);
});

test("pinch zoom is not a keyboard", () => {
  assert.equal(isKeyboardOpen({ visualHeight: 450, innerHeight: 900, scale: 2, editableFocused: true }), false);
});

test("missing viewport numbers fail open to a visible nav", () => {
  assert.equal(isKeyboardOpen({ visualHeight: null, innerHeight: 900, editableFocused: true }), false);
  assert.equal(isKeyboardOpen({ visualHeight: 500, innerHeight: undefined, editableFocused: true }), false);
  assert.equal(isKeyboardOpen({ visualHeight: 500, innerHeight: 0, editableFocused: true }), false);
});
