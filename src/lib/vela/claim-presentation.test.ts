// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { claimAskHeadline, claimBrowserRoom, claimReturnSlipMessage } from "./claim-presentation.ts";

describe("claim presentation helpers", () => {
  it("names the browser room so partitioned storage is not read as loss", () => {
    assert.equal(claimBrowserRoom("Mozilla/5.0 Twitter for iPhone"), "X's browser");
    assert.equal(claimBrowserRoom("Mozilla/5.0", true), "Telegram's browser");
    assert.equal(claimBrowserRoom("Mozilla/5.0 (iPhone) AppleWebKit Safari/604.1"), "Safari on this device");
    assert.equal(claimBrowserRoom("Mozilla/5.0 FBAN/FBIOS"), "Facebook's browser");
    assert.equal(claimBrowserRoom("Mozilla/5.0 Instagram 300"), "Instagram's browser");
    assert.equal(claimBrowserRoom(""), "this browser");
  });

  it("return slip carries no fragment or secret shape", () => {
    const slip = claimReturnSlipMessage();
    assert.ok(!slip.includes("#"), "no fragment marker");
    assert.ok(!/[1-9A-HJ-NP-Za-km-z]{32,}/.test(slip), "no base58 secret-length run");
    assert.match(slip, /app\.solportalwallet\.com\/claim-links$/);
  });

  it("ask headline is plain validated text", () => {
    assert.equal(claimAskHeadline("@friend", "0.1", "SOL"), "@friend asks for 0.1 SOL");
    assert.equal(claimAskHeadline(null, "5", "USDC"), "Someone asks for 5 USDC");
  });
});
