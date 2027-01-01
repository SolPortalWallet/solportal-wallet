// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { practiceBalanceDisplay } from "./practice-balance.ts";
import { parseDexExactPrice } from "./native-prices.server.ts";
import { SEND_VISIBLE_OTHER_ECOSYSTEM_COINS } from "./other-ecosystem-registry.ts";
import { practiceChainHomeRows } from "./xchain-practice.ts";

const now = 1_000_000;
const base = { holdings: { SOL: 1, PUMP: 100 }, quotes: { SOL: { symbol: "SOL", mint: "wsol", priceUsd: 100, change24hPct: null, source: "live" as const, name: "Solana", image: null } }, chainHoldings: {}, chainPrices: {}, live: true, updatedAt: now, now };

test("held custom PUMP totals only from a fresh exact-mint quote", () => {
  const fresh = practiceBalanceDisplay({ ...base, customTokens: [{ symbol: "PUMP", mint: "pump-mint", priceUsd: 0.01, priceAtMs: now - 1_000 }] });
  assert.equal(fresh.state, "complete"); assert.equal(fresh.totalUsd, 101);
  for (const priceAtMs of [undefined, now - 121_000, now + 121_000]) {
    const stale = practiceBalanceDisplay({ ...base, customTokens: [{ symbol: "PUMP", mint: "pump-mint", priceUsd: 0.01, priceAtMs }] });
    assert.equal(stale.state, "partial"); assert.deepEqual(stale.missing, ["PUMP"]);
  }
});

test("Dex fallback is exact contract + liquidity only", () => {
  const wbnb = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
  assert.equal(parseDexExactPrice([{ baseToken: { address: wbnb.toLowerCase() }, priceUsd: "650", liquidity: { usd: 200_000 } }], wbnb, 100_000), 650);
  assert.equal(parseDexExactPrice([{ baseToken: { address: "0x0000000000000000000000000000000000000001" }, priceUsd: "650", liquidity: { usd: 200_000 } }], wbnb, 100_000), null);
  assert.equal(parseDexExactPrice([{ baseToken: { address: wbnb }, priceUsd: "650", liquidity: { usd: 99_999 } }], wbnb, 100_000), null);
});

test("Send visible registry is Ethereum + BNB Market 5 coins; BSC Home held-only", () => {
  assert.deepEqual(SEND_VISIBLE_OTHER_ECOSYSTEM_COINS.map((c) => c.id), ["eth.usdc", "eth.usdt", "bsc.usdc", "bsc.usdt", "eth.link", "eth.uni", "eth.pepe", "eth.aave", "eth.shib", "bsc.aster", "bsc.cake", "bsc.twt"]);
  assert.equal(practiceChainHomeRows({}).some((r) => r.targetId.startsWith("bsc.")), true); // BNB native
  assert.equal(practiceChainHomeRows({}).some((r) => r.targetId === "bsc.usdt"), false);
  assert.equal(practiceChainHomeRows({}).some((r) => r.targetId === "eth.usdt" || r.targetId === "eth.usdc"), false);
  const heldEth = practiceChainHomeRows({ "eth.usdc": { targetId: "eth.usdc", chain: "eth", symbol: "USDC", name: "USD Coin on Ethereum", amount: 7, usd: 7 } });
  assert.equal(heldEth.find((r) => r.targetId === "eth.usdc")?.name, "USD Coin on Ethereum");
  const held = practiceChainHomeRows({ "bsc.usdt": { targetId: "bsc.usdt", chain: "bsc", symbol: "USDT", name: "Tether USD on BNB Chain", amount: 5, usd: 5 } });
  assert.equal(held.find((r) => r.targetId === "bsc.usdt")?.amount, 5);
});

test("other-ecosystem tabs big cards; Practice Receive simulated QR burn warning", () => {
  const picker = readFileSync(new URL("../../components/vela/send-picker.tsx", import.meta.url), "utf8");
  assert.match(picker, /otherTab \? \[\.\.\.groups\.held, \.\.\.groups\.sendable, \.\.\.groups\.gated\]/);
  assert.match(picker, /!otherTab && groups\.sendable\.length/);
  const sheets = readFileSync(new URL("../../components/vela/sheets.tsx", import.meta.url), "utf8");
  assert.match(sheets, /SEND_VISIBLE_OTHER_ECOSYSTEM_COINS\.map/);
  assert.match(sheets, /Simulated \{picked\.network\} address\. Sending real \{picked\.symbol\} here burns it/);
  assert.match(sheets, /Your simulated \{picked\.network\} address/);
  const panel = readFileSync(new URL("../../components/vela/spl-send-panel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /(?<!SEND_VISIBLE_)OTHER_ECOSYSTEM_COINS\.map/);
});
