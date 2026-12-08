// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatAmt, formatTiny } from "@/lib/vela/format";
import { amountAfterTokenChange, isDustOutput } from "@/lib/vela/swap-quote";

test("format: tiny amounts are plain decimals, never scientific notation", () => {
  assert.equal(formatAmt(1e-9, 6), "0.000000001"); // Joe's "1.00e-9" SOL
  assert.equal(formatAmt(0.000042, 6), "0.000042");
  assert.equal(formatAmt(-3e-7, 6), "-0.0000003");
  assert.equal(formatAmt(0.00009999, 6), "0.0001");
  assert.equal(formatAmt(1.5e-10, 6), "< 0.000000001");
  assert.equal(formatAmt(1e-15), "< 0.000000001");
  assert.equal(formatAmt(0), "0");
  assert.equal(formatAmt(0.06, 6), "0.06");
  assert.equal(formatAmt(1234.567), "1,234.57");
  assert.equal(formatTiny(Number.NaN), "—");
  for (let e = -4; e >= -20; e--) {
    for (const m of [1, 2.5, 9.99]) {
      const text = formatAmt(m * 10 ** e, 6);
      assert.doesNotMatch(text, /e[-+]?\d/i, `${m}e${e} -> ${text}`);
    }
  }
});

test("swap: dust output is 'too small to swap'", () => {
  assert.equal(isDustOutput(1e-9, 9, 140), true); // 1 lamport of SOL
  assert.equal(isDustOutput(0.000000009, 9, 0), true); // 9 lamports, no price
  assert.equal(isDustOutput(0.000005, 9, 140), true); // $0.0007
  assert.equal(isDustOutput(0.00001, 9, 140), false); // $0.0014
  assert.equal(isDustOutput(0, 6, 1), true);
  assert.equal(isDustOutput(5, 5, 0.00002), true); // 5 BONK ≈ $0.0001 → dust by USD
  assert.equal(isDustOutput(500, 5, 0.00002), false);
  assert.equal(isDustOutput(1, 5, 0), false); // unknown price, plenty of base units
});

test("swap: amount resets when the pay token changes", () => {
  // Pick another pay token: the number typed for SOL means nothing in BONK.
  assert.equal(amountAfterTokenChange({ change: "pick-in", payTokenChanged: true, amount: "0.06" }), "");
  // Same pay token re-picked, or only the receive token changed: keep it.
  assert.equal(amountAfterTokenChange({ change: "pick-in", payTokenChanged: false, amount: "0.06" }), "0.06");
  assert.equal(amountAfterTokenChange({ change: "pick-out", payTokenChanged: false, amount: "0.06" }), "0.06");
  // Receive pick that forces a new pay token resets too.
  assert.equal(amountAfterTokenChange({ change: "pick-out", payTokenChanged: true, amount: "0.06" }), "");
  // Flip: carry the quote's output over only when it's a real amount the wallet holds.
  assert.equal(
    amountAfterTokenChange({ change: "flip", payTokenChanged: true, amount: "0.0005", quotedOutUi: 1234.5678912, nextPayDecimals: 5, nextPayBalance: 5000 }),
    "1234.56789",
  );
  assert.equal(amountAfterTokenChange({ change: "flip", payTokenChanged: true, amount: "0.0005", quotedOutUi: 1234.5, nextPayDecimals: 5, nextPayBalance: 0 }), "");
  assert.equal(amountAfterTokenChange({ change: "flip", payTokenChanged: true, amount: "0.06", quotedOutUi: 1e-9, quotedOutDust: true, nextPayDecimals: 9, nextPayBalance: 1 }), "");
  assert.equal(amountAfterTokenChange({ change: "flip", payTokenChanged: true, amount: "0.06", quotedOutUi: null, nextPayDecimals: 9, nextPayBalance: 1 }), "");
  assert.equal(amountAfterTokenChange({ change: "flip", payTokenChanged: true, amount: "1", quotedOutUi: 2.5e-7, nextPayDecimals: 6, nextPayBalance: 1 }), "");
});
