// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isUsableWallet } from "@/lib/vela/external-wallets";

const features = { "standard:connect": {}, "solana:signTransaction": {} };

test("SolPortal in-app provider (mainnet only) is skipped", () => {
  assert.equal(isUsableWallet({ name: "SolPortal", chains: ["solana:mainnet"], features } as never), false);
});

test("SolPortal browser extension (mainnet + devnet) is usable on /burn", () => {
  assert.equal(isUsableWallet({ name: "SolPortal", chains: ["solana:mainnet", "solana:devnet"], features } as never), true);
});

test("Phantom on mainnet is usable", () => {
  assert.equal(isUsableWallet({ name: "Phantom", chains: ["solana:mainnet"], features } as never), true);
});
