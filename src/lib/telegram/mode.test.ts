// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isTelegramMode, telegramVisibility, visibleTab } from "./mode.ts";

describe("telegram mode visibility", () => {
  it("outside Telegram the web app is unchanged: every tab and feature shows, no TON home", () => {
    const v = telegramVisibility(false);
    assert.deepEqual([...v.tabs], ["home", "market", "swap", "explore", "more"]);
    assert.equal(v.tonHome, false);
    for (const k of ["solanaHome", "homeBanners", "dappConnections", "solanaSwap", "solanaEarnBuy", "solanaTools", "practiceMode"] as const) {
      assert.equal(v[k], true, k);
    }
  });

  it("inside Telegram the app is TON-first and hides Solana dapps, swap, earn/buy and tools", () => {
    const v = telegramVisibility(true);
    assert.deepEqual([...v.tabs], ["home", "more"]);
    assert.equal(v.tonHome, true);
    for (const k of ["solanaHome", "homeBanners", "dappConnections", "solanaSwap", "solanaEarnBuy", "solanaTools", "practiceMode"] as const) {
      assert.equal(v[k], false, k);
    }
    assert.ok(!v.tabs.includes("swap") && !v.tabs.includes("explore") && !v.tabs.includes("market"));
  });

  it("a tab hidden in Telegram (Swap, Explore, Market) falls back to Home; visible tabs stay", () => {
    assert.equal(visibleTab("swap", true), "home");
    assert.equal(visibleTab("explore", true), "home");
    assert.equal(visibleTab("market", true), "home");
    assert.equal(visibleTab("more", true), "more");
    for (const t of ["home", "market", "swap", "explore", "more"] as const) assert.equal(visibleTab(t, false), t);
  });

  it("isTelegramMode is false without a window (SSR / node)", () => {
    assert.equal(isTelegramMode(), false);
  });
});
