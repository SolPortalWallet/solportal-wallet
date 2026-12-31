// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { balanceReadLabel, receiveBalancePill } from "./chain-balance-client.ts";

describe("balance read truth (Joe phone 2026-12-31: USDC 0 beside USDT dash)", () => {
  it("separates reading, unread, and a real zero", () => {
    assert.equal(balanceReadLabel({ settled: false, value: null }, "USDT", " on Ethereum"), "Reading balance…");
    assert.equal(balanceReadLabel({ settled: true, value: null }, "USDT", " on Ethereum"), "Couldn't read balance");
    assert.equal(balanceReadLabel({ settled: true, value: "0" }, "USDC", " on Ethereum"), "0 USDC on Ethereum");
    assert.equal(balanceReadLabel({ settled: true, value: "1.5" }, "USDT", " on Ethereum"), "1.5 USDT on Ethereum");
    // Known amount shows while a sibling leg retries (settled flips last).
    assert.equal(balanceReadLabel({ settled: false, value: "0" }, "USDC", " on Ethereum"), "0 USDC on Ethereum");
  });
});

describe("receive balance pill (Joe phone 2026-12-31: Receive USDC showed 0 ETH)", () => {
  it("token balance first, native labeled gas, never native as the token balance", () => {
    assert.equal(receiveBalancePill(
      { read: { settled: true, value: "0" }, symbol: "USDC" },
      { read: { settled: true, value: "0" }, symbol: "ETH" },
    ), "Balance: 0 USDC · Gas: 0 ETH");
    assert.equal(receiveBalancePill(
      { read: { settled: true, value: "12.5" }, symbol: "USDT" },
      { read: { settled: true, value: "0.01" }, symbol: "ETH" },
    ), "Balance: 12.5 USDT · Gas: 0.01 ETH");
  });

  it("unread token stays honest while gas still shows", () => {
    assert.equal(receiveBalancePill(
      { read: { settled: true, value: null }, symbol: "USDC" },
      { read: { settled: true, value: "0.01" }, symbol: "ETH" },
    ), "Balance: — (couldn't read) · Gas: 0.01 ETH");
    assert.equal(receiveBalancePill(
      { read: { settled: false, value: null }, symbol: "USDC" },
      { read: { settled: false, value: null }, symbol: "ETH" },
    ), "Balance: … · Gas: …");
  });

  it("native-only chains keep the plain pill", () => {
    assert.equal(receiveBalancePill(null, { read: { settled: true, value: "0" }, symbol: "ETH" }), "Balance: 0 ETH");
    assert.equal(receiveBalancePill(null, { read: { settled: true, value: null }, symbol: "BTC" }), "Balance: — (couldn't read)");
  });
});
