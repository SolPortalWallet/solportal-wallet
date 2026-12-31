// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { practiceBalanceDisplay } from "./practice-balance.ts";
import { mainnetPortfolio } from "./mainnet-portfolio.ts";

const NOW = 1_800_000_000_000;
const q = (symbol: string, priceUsd: number, source: "live" | "fallback" = "live") => ({
  symbol, mint: `${symbol}-mint`, name: symbol, priceUsd, change24hPct: null, image: null, source,
});
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("stake counted once in wallet total", () => {
  it("Practice: available SOL down, LST valued by live rate, native stake added once", () => {
    const d = practiceBalanceDisplay({
      holdings: { SOL: 17.42, JitoSOL: 0.9597 },
      quotes: { SOL: q("SOL", 61), JitoSOL: q("JitoSOL", 96, "fallback") },
      chainHoldings: {}, chainPrices: {}, live: true, updatedAt: NOW, now: NOW,
      nativeStakes: [{ amountSol: 1 }],
      lstSolPerToken: { JitoSOL: 1.276 },
    });
    assert.equal(d.state, "complete");
    assert.ok(Math.abs((d.totalUsd ?? 0) - (17.42 * 61 + 0.9597 * 1.276 * 61 + 61)) < 1e-9);
  });

  it("Practice: unstake returns value to available SOL, no double count", () => {
    const before = practiceBalanceDisplay({
      holdings: { SOL: 17.42, JitoSOL: 0.9597 },
      quotes: { SOL: q("SOL", 61), JitoSOL: q("JitoSOL", 96, "fallback") },
      chainHoldings: {}, chainPrices: {}, live: true, updatedAt: NOW, now: NOW,
      nativeStakes: [], lstSolPerToken: { JitoSOL: 1.276 },
    });
    const after = practiceBalanceDisplay({
      holdings: { SOL: 17.42 + 0.9597 * 1.276, JitoSOL: 0 },
      quotes: { SOL: q("SOL", 61) },
      chainHoldings: {}, chainPrices: {}, live: true, updatedAt: NOW, now: NOW,
      nativeStakes: [], lstSolPerToken: { JitoSOL: 1.276 },
    });
    assert.ok(Math.abs((before.totalUsd ?? 0) - (after.totalUsd ?? 0)) < 1e-9);
  });

  it("Practice: LST with no live quote and no live rate is named partial, never silently dropped", () => {
    const d = practiceBalanceDisplay({
      holdings: { SOL: 2, JitoSOL: 1 },
      quotes: { SOL: q("SOL", 61), JitoSOL: q("JitoSOL", 96, "fallback") },
      chainHoldings: {}, chainPrices: {}, live: true, updatedAt: NOW, now: NOW,
      nativeStakes: [], lstSolPerToken: { JitoSOL: null },
    });
    assert.equal(d.state, "partial");
    assert.equal(d.totalUsd, 122);
    assert.deepEqual(d.missing, ["JitoSOL"]);
  });

  it("Mainnet: exact LST mint valued by live SOL rate when token meta price is missing", () => {
    const p = mainnetPortfolio({
      solLamports: 2_000_000_000,
      sol: { priceUsd: 61, icon: null, change24hPct: null },
      tokens: [{ account: "a", mint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", amountRaw: "959700000", uiAmount: 0.9597, decimals: 9 }],
      meta: {},
      lstSolPerTokenByMint: { J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 1.276 },
    });
    assert.ok(Math.abs((p.totalUsd ?? 0) - (122 + 0.9597 * 1.276 * 61)) < 1e-9);
    assert.equal(p.rows.find((r) => r.mint.startsWith("J1to"))?.symbol, "JitoSOL");
    assert.deepEqual(p.unpricedHeld, []);
  });

  it("Mainnet: copycat mint never inherits LST rate; held unpriced is named", () => {
    const p = mainnetPortfolio({
      solLamports: 2_000_000_000,
      sol: { priceUsd: 61, icon: null, change24hPct: null },
      tokens: [{ account: "a", mint: "CopycatMint111111111111111111111111111111", amountRaw: "1000000000", uiAmount: 1, decimals: 9 }],
      meta: { CopycatMint111111111111111111111111111111: { symbol: "JitoSOL", name: "fake", icon: null, priceUsd: null } },
      lstSolPerTokenByMint: { J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 1.276 },
    });
    assert.equal(p.totalUsd, 122);
    assert.deepEqual(p.unpricedHeld, ["JitoSOL"]);
  });

  it("position row has no broken Unstake button; unstake mode below remains", () => {
    const stake = read("../../components/vela/stake-view.tsx");
    assert.doesNotMatch(stake, /onUnstakeLst/);
    assert.match(stake, /Unstake LST/);
    const home = read("../../components/vela/home.tsx");
    assert.match(home, /nativeStakes/);
    assert.match(home, /lstSolPerToken/);
    const mainnetHome = read("../../components/vela/mainnet-home.tsx");
    assert.match(mainnetHome, /lstSolPerTokenByMint/);
    assert.match(mainnetHome, /unpricedHeld/);
  });
});
