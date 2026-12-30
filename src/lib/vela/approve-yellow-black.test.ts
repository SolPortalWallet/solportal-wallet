// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

// Joe, 2026-12-29: Practice Approve sheet was ugly (teal banner). He picked
// Option 2 Yellow/Black, then said use it on BOTH mainnet and Practice.
// Visual only: Practice keeps Reject/Approve + no-real-money labels,
// mainnet keeps swipe/sending/success/handlers/caps/fees/signer.

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("Option 2 Yellow/Black approve twins", () => {
  const sheets = source("../../components/vela/sheets.tsx");
  const confirm = source("../../components/vela/mainnet-swap-confirm.tsx");

  it("Practice swap Approve is yellow/black, no teal banner", () => {
    assert.match(sheets, /PRACTICE · NO REAL MONEY/);
    assert.match(sheets, /bg-\[#ffd21f\]/);
    assert.doesNotMatch(sheets, /#5fd4c4|#0b2420/);
  });

  it("Practice handlers and labels preserved", () => {
    assert.match(sheets, /onClick=\{reject\}/);
    assert.match(sheets, /approve\(intent\)/);
    assert.match(sheets, /disabled=\{Boolean\(blocked\)\}/);
    assert.match(sheets, /simulated approval/i);
  });

  it("mainnet confirm is yellow/black twin with real-money pill", () => {
    assert.match(confirm, /MAINNET · REAL SOL/);
    assert.match(confirm, /#ffd21f/);
  });

  it("mainnet swipe/sending/success preserved", () => {
    assert.match(confirm, /<SwipeToConfirm/);
    assert.match(confirm, /onConfirm=\{\(\) => void swap\(\)\}/);
    assert.match(confirm, /MainnetSuccessSheet/);
    assert.match(confirm, /Waiting for confirmation/);
    assert.match(confirm, /betaCapLine/);
  });
});
