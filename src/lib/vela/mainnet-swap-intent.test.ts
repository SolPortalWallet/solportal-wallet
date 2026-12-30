// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SWAP_AFTER_UNLOCK_TTL_MS,
  clearBuyAfterUnlock,
  clearHomeAfterSwitch,
  clearSwapAfterUnlock,
  hasSwapAfterUnlock,
  requestBuyAfterUnlock,
  requestHomeAfterSwitch,
  requestSwapAfterUnlock,
  takeSwapAfterUnlock,
  takeUnlockLanding,
} from "@/lib/vela/mainnet-intent";

test("no request: take returns null", () => {
  clearSwapAfterUnlock();
  assert.equal(hasSwapAfterUnlock(), false);
  assert.equal(takeSwapAfterUnlock(), null);
});

test("request is consumed exactly once", () => {
  requestSwapAfterUnlock(null, 1000);
  assert.equal(hasSwapAfterUnlock(1000), true);
  assert.deepEqual(takeSwapAfterUnlock(1001), { prefill: null });
  assert.equal(takeSwapAfterUnlock(1002), null);
  assert.equal(hasSwapAfterUnlock(1002), false);
});

test("prefill rides along", () => {
  requestSwapAfterUnlock({ input: "SOL", output: "BONK", buy: true }, 0);
  assert.deepEqual(takeSwapAfterUnlock(5), { prefill: { input: "SOL", output: "BONK", buy: true } });
});

test("expired request is dropped and cleared", () => {
  requestSwapAfterUnlock(null, 0);
  assert.equal(hasSwapAfterUnlock(SWAP_AFTER_UNLOCK_TTL_MS + 1), false);
  assert.equal(takeSwapAfterUnlock(SWAP_AFTER_UNLOCK_TTL_MS + 1), null);
  assert.equal(takeSwapAfterUnlock(0), null);
});

test("clear drops a waiting request", () => {
  requestSwapAfterUnlock(null, 0);
  clearSwapAfterUnlock();
  assert.equal(takeSwapAfterUnlock(1), null);
});

test("a newer request replaces the older one", () => {
  requestSwapAfterUnlock({ input: "SOL", output: "USDC" }, 0);
  requestSwapAfterUnlock({ input: "USDC", output: "SOL" }, 10);
  assert.deepEqual(takeSwapAfterUnlock(11), { prefill: { input: "USDC", output: "SOL" } });
});

/* ---------------- switch-to-Home landing ---------------- */


test("web switch: unlocking the target wallet lands Home, once", () => {
  clearSwapAfterUnlock(); clearHomeAfterSwitch();
  requestHomeAfterSwitch("wallet-2", 1000);
  assert.deepEqual(takeUnlockLanding("wallet-2", false, 2000), { kind: "home" });
  assert.equal(takeUnlockLanding("wallet-2", false, 2001), null);
});

test("switch request is for exactly that wallet, and expires", () => {
  requestHomeAfterSwitch("wallet-2", 0);
  assert.equal(takeUnlockLanding("wallet-1", false, 1), null);
  requestHomeAfterSwitch("wallet-2", 0);
  assert.equal(takeUnlockLanding("wallet-2", false, SWAP_AFTER_UNLOCK_TTL_MS + 1), null);
});

test("explicit Swap wins over a switch, and drops the Home request", () => {
  requestHomeAfterSwitch("wallet-2", 0);
  requestSwapAfterUnlock({ input: "SOL", output: "USDC" }, 1);
  assert.deepEqual(takeUnlockLanding("wallet-2", false, 2), { kind: "swap", prefill: { input: "SOL", output: "USDC" } });
  assert.equal(takeUnlockLanding("wallet-2", false, 3), null);
});

test("a deliberate Send/Receive or cross-chain destination stays put", () => {
  requestHomeAfterSwitch("wallet-2", 0);
  assert.equal(takeUnlockLanding("wallet-2", true, 1), null);
  assert.equal(takeUnlockLanding("wallet-2", false, 2), null);
});

test("leaving the old wallet's lock screen does not clear the new wallet's request", () => {
  requestHomeAfterSwitch("wallet-2", 0);
  clearHomeAfterSwitch("wallet-1");
  assert.deepEqual(takeUnlockLanding("wallet-2", false, 1), { kind: "home" });
  requestHomeAfterSwitch("wallet-2", 0);
  clearHomeAfterSwitch("wallet-2");
  assert.equal(takeUnlockLanding("wallet-2", false, 1), null);
});

test("no switch, no landing: deliberate details and plain unlock stay put", () => {
  clearSwapAfterUnlock(); clearHomeAfterSwitch();
  assert.equal(takeUnlockLanding("wallet-1", false, 0), null);
});

/* ---------------- Buy (Coinbase) return after unlock ---------------- */
// Joe 2026-12-30: tap Buy while locked -> unlock -> landed on Mainnet Wallet, not back on Buy.

test("buy request: unlocking returns to Buy, once", () => {
  clearSwapAfterUnlock(); clearHomeAfterSwitch(); clearBuyAfterUnlock();
  requestBuyAfterUnlock(1000);
  assert.deepEqual(takeUnlockLanding("wallet-1", false, 2000), { kind: "buy" });
  assert.equal(takeUnlockLanding("wallet-1", false, 2001), null);
});

test("buy request expires and clear drops it (left the lock screen)", () => {
  requestBuyAfterUnlock(0);
  assert.equal(takeUnlockLanding("wallet-1", false, SWAP_AFTER_UNLOCK_TTL_MS + 1), null);
  requestBuyAfterUnlock(0);
  clearBuyAfterUnlock();
  assert.equal(takeUnlockLanding("wallet-1", false, 1), null);
});

test("latest explicit destination wins: Buy after Swap, Swap after Buy", () => {
  requestSwapAfterUnlock({ input: "SOL", output: "USDC" }, 0);
  requestBuyAfterUnlock(1);
  assert.deepEqual(takeUnlockLanding("wallet-1", false, 2), { kind: "buy" });
  requestBuyAfterUnlock(3);
  requestSwapAfterUnlock(null, 4);
  assert.deepEqual(takeUnlockLanding("wallet-1", false, 5), { kind: "swap", prefill: null });
});

test("buy wins over a switch-to-Home request and drops it", () => {
  requestHomeAfterSwitch("wallet-2", 0);
  requestBuyAfterUnlock(1);
  assert.deepEqual(takeUnlockLanding("wallet-2", false, 2), { kind: "buy" });
  assert.equal(takeUnlockLanding("wallet-2", false, 3), null);
});
