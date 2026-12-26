// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe 2026-12-25: Option 4 "Big Amount First" Send design, approved still
 * option-4-big-amount.png. Mainnet Send SOL sheet and its Practice twin get
 * the amount hero first (oval portal rings, percent pills), recipient below,
 * Cancel + engraved gold Review. Logic, caps, fees and signer untouched;
 * Practice keeps honest Practice wording, never a fake MAINNET pill.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const mainnet = read("./mainnet-page.tsx");
const sheets = read("./sheets.tsx");

const sendPanel = mainnet.slice(mainnet.indexOf("function SendPanel("));
const sendSheet = sheets.slice(sheets.indexOf("function SendSheet()"), sheets.indexOf("function UrlSheet()"));

describe("Option 4 Big Amount Send design", () => {
  it("mainnet: amount hero with oval rings renders before the recipient field", () => {
    assert.match(sendPanel, /data-send-hero="amount"/);
    assert.match(sendPanel, /rounded-\[50%\][^"]*border-\[#e0b86a\]/);
    const hero = sendPanel.indexOf('data-send-hero="amount"');
    const recipient = sendPanel.indexOf('<Field label="Recipient">');
    assert.ok(hero !== -1 && recipient !== -1 && hero < recipient, "amount hero must come before recipient");
    // Exact still content preserved.
    assert.match(sendPanel, />\s*Send SOL\s*</);
    assert.match(sendPanel, />Mainnet</);
    assert.match(sendPanel, /placeholder="0\.00"/);
    assert.match(sendPanel, /placeholder="Solana address"/);
    assert.match(sendPanel, /Partial sends must leave at least/);
  });

  it("mainnet: percent pills, gold-outlined Saved, engraved Review; handlers unchanged", () => {
    assert.match(sendPanel, /rounded-full border[^`]*\$\{\s*on \? "border-\[#e0b86a\]/);
    assert.match(sendPanel, /engravedGoldButton/);
    assert.match(sendPanel, /percentSendLamports\(balance, DEFAULT_FEE_LAMPORTS, rentMin, pct\)/);
    assert.match(sendPanel, /checkSend\(\{ amountLamports: lamports/);
    assert.match(sendPanel, /overCap\(lamports\)/);
    assert.match(sendPanel, /disabled=\{reviewDisabled\}/);
  });

  it("practice twin: same hero-first design, honest Practice pill, logic preserved", () => {
    assert.match(sendSheet, /data-send-hero="amount"/);
    assert.match(sendSheet, />Practice</);
    assert.doesNotMatch(sendSheet, />Mainnet</);
    const hero = sendSheet.indexOf('data-send-hero="amount"');
    const recipient = sendSheet.indexOf('placeholder="Destination address"');
    assert.ok(hero !== -1 && recipient !== -1 && hero < recipient, "practice amount hero must come before recipient");
    assert.match(sendSheet, /Send an NFT/);
    assert.match(sendSheet, /Balance \{formatAmt\(holdings\[symbol\] \?\? 0\)\}/);
    assert.match(sendSheet, /percentAmount\(bal, symbol === "SOL" \? bal - 0\.01 : bal, pct\)/);
    assert.match(sendSheet, /disabled=\{!enough\}/);
    assert.match(sendSheet, /Review send/);
    assert.match(sendSheet, />\s*Cancel\s*</);
  });
});
