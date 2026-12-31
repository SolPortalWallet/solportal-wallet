// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big four always on Home (Joe, 2026-12-22): ETH, BNB, BTC and GRAM are permanent
 * Home fixtures on mainnet and Practice — priced and graphed even at zero, after a
 * fresh Practice reset, or while the mainnet balance is unknown (locked/failed read
 * stays null in state, displays 0 / $0.00 on mainnet Home per Joe 2026-12-23, and is
 * never counted in the total). JUP and JitoSOL are no
 * longer default/pinned zero rows on mainnet; a held balance still shows.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { MAINNET_OTHER_CHAINS, MAINNET_PINNED, mainnetPortfolio } from "./mainnet-portfolio.ts";
import { practiceChainHomeRows, practiceChainUsd } from "./xchain-practice.ts";

const QUOTES = {
  eth: { priceUsd: 3000, icon: null, change24hPct: 2 },
  bsc: { priceUsd: 600, icon: null, change24hPct: -1 },
  btc: { priceUsd: 90000, icon: null, change24hPct: 0.5 },
  ton: { priceUsd: 1.5, icon: null, change24hPct: 3 },
} as const;

test("mainnet: all four known-0 other-chain coins still list, priced, total untouched", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    pinned: MAINNET_PINNED,
    otherChains: MAINNET_OTHER_CHAINS.map((c) => ({ chain: c.chain, amount: 0, quote: QUOTES[c.chain] })),
  });
  const chain = p.rows.filter((r) => r.chain);
  assert.deepEqual(chain.map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
  assert.ok(chain.every((r) => r.amount === 0 && r.usd === 0));
  assert.deepEqual(chain.map((r) => r.priceUsd), [3000, 600, 90000, 1.5], "price leg runs for zero rows");
  assert.deepEqual(chain.map((r) => r.change24hPct), [2, -1, 0.5, 3]);
  assert.equal(p.totalUsd, 100, "zero rows never change the total");
  assert.equal(p.chartHoldings.length, 1, "zero rows never enter the chart");
});

test("mainnet: unknown balances (locked/failed) stay null with price, display 0, never counted", () => {
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [],
    meta: {},
    otherChains: MAINNET_OTHER_CHAINS.map((c) => ({ chain: c.chain, amount: null, quote: QUOTES[c.chain] })),
  });
  const chain = p.rows.filter((r) => r.chain);
  assert.deepEqual(chain.map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
  assert.ok(chain.every((r) => r.amount === null && r.usd === null), "unknown is null, not 0");
  assert.deepEqual(chain.map((r) => r.priceUsd), [3000, 600, 90000, 1.5]);
  assert.equal(p.totalUsd, 100);
  assert.equal(p.chartHoldings.length, 1);
});

test("mainnet: a partial otherChains input still lists all four (missing = unknown)", () => {
  const p = mainnetPortfolio({
    solLamports: 0,
    sol: null,
    tokens: [],
    meta: {},
    otherChains: [{ chain: "eth", amount: 0.5, quote: QUOTES.eth }],
  });
  const chain = p.rows.filter((r) => r.chain);
  assert.deepEqual(chain.map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
  assert.equal(chain[0]!.usd, 1500);
  assert.ok(chain.slice(1).every((r) => r.amount === null && r.usd === null && r.priceUsd === null));
  assert.equal(p.totalUsd, 1500);
});

test("mainnet: JUP and JitoSOL are not pinned defaults; held JUP still shows", () => {
  assert.equal(MAINNET_PINNED.some((pin) => pin.symbol === "JUP"), false);
  assert.equal(MAINNET_PINNED.some((pin) => pin.symbol === "JitoSOL"), false);
  const jupMint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const p = mainnetPortfolio({
    solLamports: 0,
    sol: null,
    tokens: [{ account: "acc-jup", mint: jupMint, amountRaw: "5000000", uiAmount: 5, decimals: 6 }],
    meta: { [jupMint]: { symbol: "JUP", name: "Jupiter", icon: null, priceUsd: 0.2 } },
    pinned: MAINNET_PINNED,
    otherChains: [],
  });
  assert.equal(p.rows.filter((r) => r.symbol === "JUP").length, 1, "held JUP is money, never hidden");
  assert.equal(p.rows.some((r) => r.symbol === "JitoSOL"), false);
  assert.deepEqual(p.rows.filter((r) => r.chain).map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM"]);
});

test("practice: fresh/reset wallet lists all four at zero; a credit fills its row only", () => {
  const fresh = practiceChainHomeRows({});
  assert.deepEqual(fresh.map((r) => r.targetId), ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "eth.usdt", "bsc.usdc", "bsc.usdt"]); // no USDC-Ethereum Home row (Joe 2026-12-30); PR5 BSC stables list for balance+send
  assert.ok(fresh.every((r) => r.amount === 0 && r.usd === 0));
  const credited = practiceChainHomeRows({
    "bsc.bnb": { targetId: "bsc.bnb", chain: "bsc", symbol: "BNB", name: "BNB Chain", amount: 0.297, usd: 59.4 },
  });
  assert.deepEqual(credited.map((r) => r.symbol), ["ETH", "BNB", "BTC", "GRAM", "USDT", "USDC", "USDT"]);
  assert.equal(credited[1]!.amount, 0.297);
  assert.ok(credited.filter((r) => r.symbol !== "BNB").every((r) => r.amount === 0 && r.usd === 0));
});

test("practice total: live price values the credit, absent price falls back to simulated, malformed counts nothing", () => {
  const holdings = {
    "eth.eth": { targetId: "eth.eth", chain: "eth" as const, symbol: "ETH", name: "Ethereum", amount: 0.5, usd: 59.4 },
    "bsc.bnb": { targetId: "bsc.bnb", chain: "bsc" as const, symbol: "BNB", name: "BNB Chain", amount: -2, usd: 50 },
  };
  assert.equal(practiceChainUsd(holdings, { "eth.eth": 3000 }), 1500);
  assert.equal(practiceChainUsd(holdings, { "eth.eth": null }), 59.4);
  assert.equal(practiceChainUsd(holdings), 59.4);
});

test("practice Home wires the real price leg into chain rows (price, zero included; no Home graph)", () => {
  const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
  assert.match(home, /useHomeOtherChainPrices\(/, "Sandbox Home polls the same budgeted price source as mainnet");
  assert.match(home, /priceUsd=\{chainPrice\}/, "chain AssetRow receives the live price");
  assert.doesNotMatch(home, /sparkId|Sparkline/, "Home rows have no graph column (Joe 2026-12-22)");
});
