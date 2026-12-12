// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { biggestPool, buildVerdict, estimatedExit, tokenCheckCoverage, type TokenCheckData, type TokenCheckPool } from "@/lib/vela/token-check";
import { buyersVsSellers, poolMap, trapMap, whaleInsight } from "@/lib/vela/token-check-insights";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86_400_000;
const pool = (over: Partial<TokenCheckPool> = {}): TokenCheckPool => ({
  address: "P1", name: "TOK / SOL", dex: "Raydium", liquidityUsd: 2_000_000, createdAt: NOW - 400 * DAY,
  volume24hUsd: 500_000, buys24h: 1000, sells24h: 900, priceChange24hPct: 2, ...over,
});
const data = (over: Partial<TokenCheckData> = {}): TokenCheckData => ({
  address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", name: "Token", symbol: "TOK", imageUrl: null,
  coingeckoCoinId: null, priceUsd: 1, fdvUsd: null, marketCapUsd: null, gtScore: 75,
  mintAuthority: "no", freezeAuthority: "no", isHoneypot: "no", holderCount: 50_000,
  top10Pct: 25, top10Source: "info", topHolders: null, pools: [pool()], trades: null, ...over,
});

test("Trap Map has five transparent dimensions and keeps unknowns unknown", () => {
  const good = trapMap(data(), NOW);
  assert.deepEqual(good.map((d) => d.key), ["liquidity", "holders", "controls", "age", "trading"]);
  assert.ok(good.every((d) => d.status === "good"));
  const missing = trapMap(data({ top10Pct: null, freezeAuthority: null, pools: [pool({ createdAt: null, volume24hUsd: null, buys24h: null, sells24h: null })] }), NOW);
  assert.deepEqual(missing.filter((d) => d.status === "unknown").map((d) => d.key), ["holders", "controls", "age", "trading"]);
  assert.ok(missing.filter((d) => d.status === "unknown").every((d) => d.reach < 0.2));
});

test("Exit Check uses biggest pool and constant-product sell math", () => {
  const pools = [pool({ address: "small", liquidityUsd: 10_000 }), pool({ address: "big", liquidityUsd: 100_000 })];
  assert.equal(biggestPool(pools)?.address, "big");
  const exit = estimatedExit(100_000, 5_000)!;
  assert.ok(Math.abs(exit.proceedsUsd - 4545.4545) < 0.01);
  assert.ok(Math.abs(exit.priceDropPct - 17.3554) < 0.001);
  assert.equal(estimatedExit(0, 500), null);
  const v = buildVerdict(data({ pools: [pool({ liquidityUsd: 90_000 }), pool({ address: "P2", liquidityUsd: 90_000 })] }), NOW);
  assert.match(v.reasons.find((r) => r.key === "liquidity")!.detail, /biggest returned pool has \$90K/);
});

test("missing core data prevents unqualified Looks OK", () => {
  const d = data({ pools: [pool({ createdAt: null })] });
  assert.deepEqual(tokenCheckCoverage(d).missing, ["pool age"]);
  const v = buildVerdict(d, NOW);
  assert.equal(v.level, "careful");
  assert.match(v.reasons.find((r) => r.key === "coverage")!.detail, /will not give this an unqualified Looks OK/);
});

test("FDV and one-pool warnings are careful, listed deep tokens are not silly false alarms", () => {
  const trap = buildVerdict(data({ fdvUsd: 5_000_000, pools: [pool({ liquidityUsd: 20_000 })] }), NOW);
  assert.ok(trap.reasons.some((r) => r.key === "fdv-liquidity" && r.severity === "danger"));
  assert.ok(trap.reasons.some((r) => r.key === "one-pool"));
  for (const [symbol, id, liq, fdv] of [["USDC", "usd-coin", 500_000_000, 60_000_000_000], ["JUP", "jupiter-exchange-solana", 20_000_000, 2_000_000_000], ["BONK", "bonk", 10_000_000, 1_000_000_000]] as const) {
    const v = buildVerdict(data({ symbol, coingeckoCoinId: id, fdvUsd: fdv, mintAuthority: symbol === "USDC" ? "yes" : "no", freezeAuthority: symbol === "USDC" ? "yes" : "no", pools: [pool({ liquidityUsd: liq })] }), NOW);
    assert.equal(v.level, "ok", symbol);
    assert.ok(!v.reasons.some((r) => r.key === "fdv-liquidity" || r.key === "one-pool"), symbol);
  }
});

test("buyers vs sellers prefers named recent sample, then 24h counts", () => {
  const recent = buyersVsSellers(data({ trades: { source: "pool", count: 30, buys: 10, sells: 20, buyUsd: 1000, sellUsd: 4000, fromMs: NOW - DAY, toMs: NOW } }))!;
  assert.equal(recent.source, "recent-trades");
  assert.match(recent.sourceLabel, /Latest 30 trades in the top pool/);
  assert.equal(recent.sellPressure, true);
  const daily = buyersVsSellers(data({ pools: [pool({ buys24h: 40, sells24h: 80 })] }))!;
  assert.equal(daily.source, "24h-pools");
  assert.equal(daily.weightLabel, "trades");
  assert.equal(buyersVsSellers(data({ pools: [pool({ buys24h: null, sells24h: null })] })), null);
});

test("Pool Map sorts real depth and reports concentration", () => {
  const map = poolMap(data({ pools: [pool({ address: "a", liquidityUsd: 10_000 }), pool({ address: "b", liquidityUsd: 90_000 }), pool({ address: "c", liquidityUsd: null })] }));
  assert.equal(map.items[0].pool.address, "b");
  assert.equal(map.biggestSharePct, 90);
  assert.equal(map.knownPools, 2);
});

test("Whale Dump withholds theatrical estimates", () => {
  const holder = (label: string | null, pct = 20) => [{ address: "H1", label, pct }];
  const ok = whaleInsight(data({ fdvUsd: 400_000, topHolders: holder(null), pools: [pool({ liquidityUsd: 100_000 })] }));
  assert.equal(ok.markedUsd, 80_000);
  assert.ok(ok.estimate);
  assert.match(whaleInsight(data({ fdvUsd: 400_000, topHolders: holder("Raydium pool") })).estimateWithheld!, /pool, exchange or treasury/);
  assert.match(whaleInsight(data({ coingeckoCoinId: "bonk", fdvUsd: 400_000, topHolders: holder(null) })).estimateWithheld!, /listed token/);
  const huge = whaleInsight(data({ fdvUsd: 10_000_000, topHolders: holder(null), pools: [pool({ liquidityUsd: 100_000 })] }));
  assert.equal(huge.estimate, null);
  assert.match(huge.estimateWithheld!, /larger than the biggest pool/);
  assert.equal(whaleInsight(data()).largestPct, null);
});
