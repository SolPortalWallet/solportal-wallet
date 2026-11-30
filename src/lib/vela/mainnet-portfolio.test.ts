import { test } from "node:test";
import assert from "node:assert/strict";
import { MAINNET_PINNED, SOL_MINT, mainnetPortfolio } from "./mainnet-portfolio.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const ODD = "Odd1111111111111111111111111111111111111111";

test("before the balance is read: no total, no rows", () => {
  const p = mainnetPortfolio({ solLamports: null, sol: { priceUsd: 150, icon: null, change24hPct: 1 }, tokens: [], meta: {} });
  assert.equal(p.totalUsd, null);
  assert.deepEqual(p.rows, []);
  assert.deepEqual(p.chartHoldings, []);
});

test("SOL plus priced tokens sum to the USD total, SOL row first, tokens by value", () => {
  const p = mainnetPortfolio({
    solLamports: 2_000_000_000,
    sol: { priceUsd: 100, icon: "sol.png", change24hPct: -2 },
    tokens: [
      { account: "a1", mint: ODD, amountRaw: "5", uiAmount: 5, decimals: 0 },
      { account: "a2", mint: BONK, amountRaw: "1000", uiAmount: 1000, decimals: 5 },
      { account: "a3", mint: BONK, amountRaw: "0", uiAmount: 0, decimals: 5 },
    ],
    meta: { [BONK]: { symbol: "BONK", name: "Bonk", icon: "bonk.png", priceUsd: 0.01 } },
  });
  assert.equal(p.totalUsd, 210);
  assert.deepEqual(p.rows.map((r) => r.symbol), ["SOL", "BONK", "Odd1…"]);
  assert.equal(p.rows[0]!.mint, SOL_MINT);
  assert.equal(p.rows[0]!.change24hPct, -2);
  assert.equal(p.rows[2]!.usd, null);
  assert.deepEqual(p.chartHoldings, [
    { mint: SOL_MINT, amount: 2, price: 100 },
    { mint: BONK, amount: 1000, price: 0.01 },
  ]);
});

test("held SOL without a price: no total rather than a wrong one", () => {
  const p = mainnetPortfolio({ solLamports: 1_000_000_000, sol: { priceUsd: null, icon: null, change24hPct: null }, tokens: [], meta: {} });
  assert.equal(p.totalUsd, null);
  assert.equal(p.rows[0]!.usd, null);
});

test("empty wallet: a real $0 total, SOL row kept, nothing to chart", () => {
  const p = mainnetPortfolio({ solLamports: 0, sol: null, tokens: [], meta: {} });
  assert.equal(p.totalUsd, 0);
  assert.equal(p.rows.length, 1);
  assert.deepEqual(p.chartHoldings, []);
});

test("pinned main coins list at 0 after held tokens and never change the total", () => {
  const usdc = MAINNET_PINNED[0]!;
  const p = mainnetPortfolio({
    solLamports: 1_000_000_000,
    sol: { priceUsd: 100, icon: null, change24hPct: null },
    tokens: [{ account: "acc1", mint: usdc.mint, amountRaw: "2000000", uiAmount: 2, decimals: 6 }],
    meta: { [usdc.mint]: { symbol: "USDC", name: "USD Coin", icon: null, priceUsd: 1 } },
    pinned: MAINNET_PINNED,
    pinnedQuotes: { [MAINNET_PINNED[2]!.mint]: { priceUsd: 0.5, icon: "x", change24hPct: 1 } },
  });
  assert.equal(p.totalUsd, 102);
  assert.equal(p.rows.filter((r) => r.mint === usdc.mint).length, 1, "held USDC not duplicated by its pin");
  const pins = p.rows.filter((r) => r.pinned);
  assert.equal(pins.length, MAINNET_PINNED.length - 1);
  assert.ok(pins.every((r) => r.amount === 0 && r.usd === 0));
  assert.equal(p.rows.findIndex((r) => r.pinned), 2, "pins come after SOL and held tokens");
  assert.equal(pins.find((r) => r.symbol === "JUP")?.priceUsd, 0.5);
  assert.equal(p.chartHoldings.length, 2);
});

test("no pinned rows until the balance has loaded", () => {
  const p = mainnetPortfolio({ solLamports: null, sol: null, tokens: [], meta: {}, pinned: MAINNET_PINNED });
  assert.equal(p.rows.length, 0);
});
