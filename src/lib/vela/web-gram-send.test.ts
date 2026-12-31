// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Joe 2026-12-31: web/Practice TON tab is GRAM only (no gated jetton rows),
// and GRAM plain send works on web through the existing capped signer.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const spl = read("../../components/vela/spl-send-panel.tsx");
const sheets = read("../../components/vela/sheets.tsx");
const webGram = read("../../components/vela/web-gram-send.tsx");
const telegram = read("../../components/vela/ton-send-screen.tsx");

describe("web/Practice TON tab: GRAM only, no jetton clutter", () => {
  it("neither web picker builder maps tradable jettons into rows", () => {
    for (const src of [spl, sheets]) {
      assert.doesNotMatch(src, /TRADABLE_JETTONS/);
      assert.doesNotMatch(src, /ton\.jetton\./);
      assert.doesNotMatch(src, /GRAM sending lives in Telegram/);
    }
  });
  it("web GRAM row carries the real logo and routes to the GRAM panel", () => {
    assert.match(spl, /id: "ton\.gram"[\s\S]{0,300}sendPickerNativeLogo\("ton\.gram"\)/);
    assert.match(spl, /item\.id === "ton\.gram"\) \{ setStage\(\{ kind: "gram" \}\)/);
    assert.match(spl, /<WebGramSendPanel from=\{ton\.address\}/);
  });
  it("private-key wallet without companion is gated to Security, never faked", () => {
    assert.match(spl, /imported from a private key, so it has no TON address yet\. Add companion addresses in Security/);
    assert.match(spl, /Unlock your wallet first, then GRAM sending opens here/);
  });
  it("Practice GRAM is simulated only", () => {
    assert.match(sheets, /practice-gram-done/);
    assert.match(sheets, /Simulate send \{amount\} GRAM on TON/);
    assert.doesNotMatch(sheets, /prepareTonTransfer|executeTonTransfer|signTonTransfer/);
  });
});

describe("web GRAM send reuses the capped signer path", () => {
  it("prepare/execute/lock come from the Telegram-proved modules", () => {
    assert.match(webGram, /prepareTonTransfer/);
    assert.match(webGram, /executeTonTransfer/);
    assert.match(webGram, /tonSendLocks/);
    assert.match(webGram, /runPrepare/);
    assert.match(webGram, /75 GRAM/);
    assert.match(webGram, /Recipient \(full\)/);
    assert.match(webGram, /SolPortal fee/);
  });
  it("jetton deps refuse on web: jettons stay in Telegram", () => {
    assert.match(webGram, /Jetton sending lives in Telegram\. Nothing was sent\./);
    assert.doesNotMatch(webGram, /prepareJettonTransfer|executeJettonTransfer/);
  });
});

describe("Telegram picker: held only unless search", () => {
  it("chips render through visibleSendAssets with a search box", () => {
    assert.match(telegram, /visibleSendAssets\(balances, assetQuery, asset\)\.map/);
    assert.match(telegram, /data-testid="ton-send-asset-search"/);
    assert.doesNotMatch(telegram, /SEND_ASSETS\.map/);
  });
});
