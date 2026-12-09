// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldResetShellScroll } from "./shell-scroll.ts";

test("resets a window left scrolled after the keyboard closes", () => {
  assert.equal(shouldResetShellScroll(48, "BODY", false), true);
  assert.equal(shouldResetShellScroll(12, null, false), true);
});

test("leaves the window alone at the top or while typing", () => {
  assert.equal(shouldResetShellScroll(0, "BODY", false), false);
  assert.equal(shouldResetShellScroll(80, "input", false), false);
  assert.equal(shouldResetShellScroll(80, "TEXTAREA", false), false);
  assert.equal(shouldResetShellScroll(80, "DIV", true), false);
});
