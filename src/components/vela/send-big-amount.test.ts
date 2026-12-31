// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Joe 2026-12-31: Vault Treasury Send amount/review template (JUP still,
 * approved for ALL coins) supersedes Option 4 Big Amount. Mainnet SOL, every
 * Solana registry coin and the Practice twin share SendAmountTemplate /
 * SendReviewTemplate; logic, caps, fees and signer untouched; Practice keeps
 * honest Practice wording, never a fake MAINNET pill.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const mainnet = read("./mainnet-page.tsx");
const sheets = read("./sheets.tsx");
const template = read("./send-amount-review.tsx");

const sendPanel = mainnet.slice(mainnet.indexOf("function SendPanel("));
const sendSheet = sheets.slice(sheets.indexOf("function SendSheet("), sheets.indexOf("function UrlSheet()"));

describe("Vault Treasury Send amount/review template", () => {
  it("template: medallion, big amount, percent/MAX, paste/scan, identity expand", () => {
    assert.match(template, /CoinMedallion/);
    assert.match(template, /Recipient wallet address/);
    assert.match(template, /Paste/);
    assert.match(template, /Scan QR/);
    assert.match(template, /"MAX"/);
    assert.match(template, /aria-expanded=\{open\}/);
    assert.match(template, /placeholder="0\.00"/);
    const amount = template.indexOf("Amount ({coin.symbol})");
    const recipient = template.indexOf("Recipient wallet address");
    assert.ok(amount !== -1 && recipient !== -1 && amount < recipient, "amount before recipient");
  });

  it("mainnet SOL: template form+review, handlers and caps unchanged", () => {
    assert.match(sendPanel, /<SendAmountTemplate/);
    assert.match(sendPanel, /<SendReviewTemplate/);
    assert.match(sendPanel, /mode: "Mainnet"/);
    assert.match(sendPanel, /percentSendLamports\(balance, DEFAULT_FEE_LAMPORTS, rentMin, pct\)/);
    assert.match(sendPanel, /checkSend\(\{ amountLamports: lamports/);
    assert.match(sendPanel, /overCap\(lamports\)/);
    assert.match(sendPanel, /reviewDisabled=\{reviewDisabled\}/);
    assert.match(sendPanel, /Partial sends must leave at least/);
    assert.match(sendPanel, /data-testid="send-review-full-recipient"/);
    assert.match(sendPanel, /Swipe to send \$\{formatSol\(stage\.lamports\)\} SOL on Solana/);
  });

  it("practice twin: same template, honest Practice mode, logic preserved", () => {
    assert.match(sendSheet, /<SendAmountTemplate/);
    assert.match(sendSheet, /mode: "Practice"/);
    assert.doesNotMatch(sendSheet, /mode: "Mainnet"/);
    assert.match(sendSheet, /Send an NFT/);
    assert.match(sendSheet, /percentAmount\(bal, symbol === "SOL" \? bal - 0\.01 : bal, pct\)/);
    assert.match(sendSheet, /reviewDisabled=\{!enough\}/);
    assert.match(sendSheet, /Review send/);
  });
});
