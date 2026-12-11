// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseXchainAmount } from "@/lib/vela/xchain";
import { xchainQuoteStatusText } from "./mainnet-sol-to-gram-text.ts";

const status = (input: string, quoteError: string | null = null, hasQuote = false) =>
  xchainQuoteStatusText({ input, amount: parseXchainAmount(input), quoteError, hasQuote });

describe("cross-chain quote status line", () => {
  it("prompts once on an empty box", () => {
    assert.equal(status(""), "Enter an amount");
  });
  it("stays silent when the red checkSend reason already covers a typed, unusable amount", () => {
    // Zero, a lone dot, over the 1 SOL cap, and too many decimals all parse to null while the
    // box is non-empty, which is exactly when the form shows the red "Enter an amount." reason.
    for (const input of ["0", "0.0", ".", "2", "1.000000001", "0.0000000001"]) {
      assert.equal(status(input), null, input);
    }
  });
  it("keeps every quote state for a usable amount", () => {
    assert.equal(status("0.25"), "Getting a quote…");
    assert.equal(status("0.25", null, true), "Live");
    assert.equal(status("0.25", "Instaswap is busy."), "Quote unavailable");
    assert.equal(status("1", null, true), "Live");
  });
});
