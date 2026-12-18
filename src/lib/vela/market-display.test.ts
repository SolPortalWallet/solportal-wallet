// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { duplicateMintLabel, duplicateSolanaTickers, marketPercentText } from "./market-display.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";

describe("web Market display", () => {
  it("calms percent precision at every boundary without capping the move", () => {
    assert.equal(marketPercentText(0), "0.00%");
    assert.equal(marketPercentText(-0), "0.00%");
    assert.equal(marketPercentText(-0.001), "0.00%", "rounds to zero, no sign");
    assert.equal(marketPercentText(0.001), "0.00%");
    assert.equal(marketPercentText(0.68), "+0.68%");
    assert.equal(marketPercentText(-12.345), "-12.35%");
    assert.equal(marketPercentText(99.994), "+99.99%");
    assert.equal(marketPercentText(99.999), "+100.0%");
    assert.equal(marketPercentText(100), "+100.0%");
    assert.equal(marketPercentText(999.94), "+999.9%");
    assert.equal(marketPercentText(999.95), "+1,000%");
    assert.equal(marketPercentText(1_000), "+1,000%");
    assert.equal(marketPercentText(71_077.05), "+71,077%");
    assert.equal(marketPercentText(-71_077.6), "-71,078%");
  });

  it("dashes missing and non-finite percent data", () => {
    for (const value of [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ])
      assert.equal(marketPercentText(value), "—");
  });

  it("finds duplicate Solana tickers case- and space-insensitively in the visible list only", () => {
    const rows = [
      { symbol: " BROK ", network: "sol", address: BONK },
      { symbol: "brok", network: "sol", address: USDC },
      { symbol: "BROK", network: "eth", address: SOL },
      { symbol: "SOL", network: "sol", address: SOL },
    ];
    const duplicates = duplicateSolanaTickers(rows);
    assert.deepEqual([...duplicates], ["brok"]);
    assert.equal(duplicateMintLabel(rows[0]!, duplicates), "DezX…B263");
    assert.equal(duplicateMintLabel(rows[1]!, duplicates), "EPjF…Dt1v");
    assert.equal(
      duplicateMintLabel(rows[2]!, duplicates),
      null,
      "another chain never borrows Solana identity",
    );
    assert.equal(duplicateMintLabel(rows[3]!, duplicates), null);
    assert.deepEqual(
      [...duplicateSolanaTickers(rows.slice(0, 1))],
      [],
      "a hidden row cannot make this one a duplicate",
    );
  });

  it("never invents a mint for invalid, padded, or missing duplicate rows", () => {
    const duplicates = new Set(["brok"]);
    for (const address of [null, undefined, "", "not-a-mint", ` ${BONK}`, `${BONK} `])
      assert.equal(
        duplicateMintLabel({ symbol: "BROK", network: "sol", address }, duplicates),
        null,
      );
  });

  it("uses the same visible-duplicate rule for More on Solana search rows", () => {
    const rows = [
      { symbol: "CAT", network: "sol", address: BONK },
      { symbol: "cat", network: "sol", address: USDC },
      { symbol: "DOG", network: "sol", address: SOL },
    ];
    const duplicates = duplicateSolanaTickers(rows);
    assert.equal(duplicateMintLabel(rows[0]!, duplicates), "DezX…B263");
    assert.equal(duplicateMintLabel(rows[1]!, duplicates), "EPjF…Dt1v");
    assert.equal(duplicateMintLabel(rows[2]!, duplicates), null);
  });
});
