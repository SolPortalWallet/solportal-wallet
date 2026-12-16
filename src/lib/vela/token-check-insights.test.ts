// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { biggestPool, biggestSimplePool, buildVerdict, crediblePoolSelection, estimatedExit, firstPoolAt, tokenCheckCoverage, totalLiquidity, type TokenCheckData, type TokenCheckPool } from "@/lib/vela/token-check";
import { buyersVsSellers, poolMap, trapMap, whaleInsight } from "@/lib/vela/token-check-insights";

import { base58Encode } from "@/lib/vela/crypto";
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86_400_000;
const pool = (over: Partial<TokenCheckPool> = {}): TokenCheckPool => ({
  address: A(1), name: "TOK / SOL", dex: "Raydium", liquidityUsd: 2_000_000, createdAt: NOW - 400 * DAY,
  volume24hUsd: 500_000, buys24h: 1000, sells24h: 900, priceChange24hPct: 2, poolKind: "simple", namesCheckedMint: true, counterpartyMint: SOL, ...over,
});
const data = (over: Partial<TokenCheckData> = {}): TokenCheckData => ({
  address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", name: "Token", symbol: "TOK", imageUrl: null,
  coingeckoCoinId: null, priceUsd: 1, fdvUsd: null, marketCapUsd: null, gtScore: 75,
  mintAuthority: "no", freezeAuthority: "no", isHoneypot: "no", mintCheck: { program: "spl-token", extensions: [], risks: [], unchecked: [] }, holderCount: 50_000,
  top10Pct: 25, top10Source: "info", topHolders: null, pools: [pool()], trades: null, ...over,
});

test("Trap Map has five transparent dimensions and keeps unknowns unknown", () => {
  const good = trapMap(data(), NOW);
  assert.deepEqual(good.map((d) => d.key), ["liquidity", "holders", "controls", "age", "trading"]);
  assert.ok(good.every((d) => d.status === "good"));
  const missing = trapMap(data({ top10Pct: null, freezeAuthority: null, pools: [pool({ liquidityUsd: 50_000, createdAt: null, volume24hUsd: null, buys24h: null, sells24h: null })] }), NOW);
  // A reserve with no known 24h volume is not retained evidence either (M-A1).
  assert.deepEqual(missing.filter((d) => d.status === "unknown").map((d) => d.key), ["liquidity", "holders", "controls", "age", "trading"]);
  assert.ok(missing.filter((d) => d.status === "unknown").every((d) => d.reach < 0.2));
});

test("Exit Check uses biggest pool and constant-product sell math", () => {
  const pools = [pool({ address: A(2), liquidityUsd: 10_000 }), pool({ address: A(3), liquidityUsd: 100_000 })];
  assert.equal(biggestPool(pools)?.address, A(3));
  const exit = estimatedExit(100_000, 5_000)!;
  assert.ok(Math.abs(exit.proceedsUsd - 4545.4545) < 0.01);
  assert.ok(Math.abs(exit.priceDropPct - 17.3554) < 0.001);
  assert.equal(estimatedExit(0, 500), null);
  const v = buildVerdict(data({ pools: [pool({ liquidityUsd: 90_000 }), pool({ address: A(4), liquidityUsd: 90_000 })] }), NOW);
  assert.match(v.reasons.find((r) => r.key === "liquidity")!.detail, /CoinGecko reports \$90K in the biggest credited pool \(known or listed coin on the other side\); pool reserves are not read on-chain/);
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
    const v = buildVerdict(data({ ...(symbol === "USDC" ? { address: USDC } : {}), symbol, coingeckoCoinId: id, fdvUsd: fdv, mintAuthority: symbol === "USDC" ? "yes" : "no", freezeAuthority: symbol === "USDC" ? "yes" : "no", pools: [pool({ liquidityUsd: liq, volume24hUsd: liq * 0.02 })] }), NOW);
    assert.equal(v.level, "ok", symbol);
    assert.ok(!v.reasons.some((r) => r.key === "fdv-liquidity" || r.key === "one-pool"), symbol);
  }
});

test("buyers vs sellers prefers named recent sample, then 24h counts", () => {
  const recent = buyersVsSellers(data({ trades: { source: "pool", poolAddress: A(1), count: 30, buys: 10, sells: 20, buyUsd: 1000, sellUsd: 4000, fromMs: NOW - DAY, toMs: NOW } }))!;
  assert.equal(recent.source, "recent-trades");
  assert.match(recent.sourceLabel, /Latest 30 trades in the top credited pool \(recent sample, not 24h\)/);
  assert.equal(recent.sellPressure, true);
  const daily = buyersVsSellers(data({ pools: [pool({ buys24h: 40, sells24h: 80 })] }))!;
  assert.equal(daily.source, "24h-pools");
  assert.equal(daily.weightLabel, "trades");
  assert.equal(buyersVsSellers(data({ pools: [pool({ buys24h: null, sells24h: null })] })), null);
});

test("Pool Map sorts credited depth and reports concentration", () => {
  const map = poolMap(data({ pools: [pool({ address: A(5), liquidityUsd: 10_000 }), pool({ address: A(6), liquidityUsd: 90_000 }), pool({ address: A(7), liquidityUsd: null })] }));
  assert.equal(map.items[0].pool.address, A(6));
  assert.equal(map.biggestSharePct, 90);
  assert.equal(map.creditedPoolCount, 2);
  assert.equal(map.creditedUsd, 100_000);
  assert.deepEqual(map.unverifiedItems, []);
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
  assert.match(huge.estimateWithheld!, /larger than the biggest simple pool/);
  assert.equal(whaleInsight(data()).largestPct, null);
});

test("screenshot-shaped implausible CLMM reserves cannot poison any pool calculation", () => {
  const fake = [
    ["MONERO / USDC", 5_900_000_000, 1_000, 2, 1],
    ["TAO / USDC", 5_100_000_000, null, null, null],
    ["QNT / USDC", 4_400_000_000, 250_000, 40, 35],
    ["AAVE / USDC", 3_300_000_000, 0, 0, 0],
    ["MOVR / USDC", 3_200_000_000, 10_000_000, 3, 2],
  ] as const;
  const pools = [
    ...fake.map(([name, liquidityUsd, volume24hUsd, buys24h, sells24h], i) =>
      pool({ address: A(10 + i), name, dex: "Raydium (CLMM)", liquidityUsd, volume24hUsd, buys24h, sells24h, createdAt: NOW - 3_650 * DAY, priceChange24hPct: -90 }),
    ),
    pool({ address: A(20), name: "SOL / USDC", liquidityUsd: 80_000_000, volume24hUsd: 40_000_000, buys24h: 10_000, sells24h: 9_000 }),
    pool({ address: A(21), name: "USDT / USDC", liquidityUsd: 20_000_000, volume24hUsd: 2_000_000, buys24h: 1_000, sells24h: 900 }),
  ];
  const d = data({ address: USDC, symbol: "USDC", coingeckoCoinId: "usd-coin", mintAuthority: "yes", freezeAuthority: "yes", pools });
  assert.equal(crediblePoolSelection(pools).excluded.length, 5);
  assert.equal(totalLiquidity(pools), 100_000_000);
  assert.equal(biggestPool(pools)?.address, A(20));
  assert.equal(firstPoolAt(pools), NOW - 400 * DAY);
  const map = poolMap(d);
  assert.deepEqual(map.items.map((x) => x.pool.address), [A(20), A(21)]);
  assert.equal(map.excludedPools, 5);
  assert.equal(buyersVsSellers(d)?.volume24hUsd, 42_000_000);
  assert.equal(trapMap(d, NOW).find((x) => x.key === "liquidity")?.headline, "$100M");
  const v = buildVerdict(d, NOW);
  assert.equal(v.level, "ok");
  assert.match(v.reasons.find((r) => r.key === "liquidity")!.detail, /Excluded 5 pool reserves that failed the identity or reserve filter/);
  assert.ok(!v.reasons.some((r) => r.key === "crash"));
});

test("reserve filter keeps deep active and thin known-volume pools, but unsupported depth is unknown", () => {
  assert.equal(crediblePoolSelection([pool({ liquidityUsd: 500_000_000, volume24hUsd: 10_000_000 })]).credible.length, 1);
  // Wash trading can meet activity thresholds: retained, and the code does not claim proof.
  assert.equal(crediblePoolSelection([pool({ liquidityUsd: 20_000_000, volume24hUsd: 100_000, buys24h: 50, sells24h: 50 })]).credible.length, 1);
  const thin = data({ pools: [pool({ liquidityUsd: 8_000, volume24hUsd: 500 })] });
  assert.equal(totalLiquidity(thin.pools), 8_000);
  assert.equal(buildVerdict(thin, NOW).level, "high");
  // Missing 24h activity is never retained evidence, at any size (M-A1).
  assert.equal(totalLiquidity([pool({ liquidityUsd: 8_000, volume24hUsd: null, buys24h: null, sells24h: null })]), null);
  assert.equal(totalLiquidity([pool({ liquidityUsd: 500_000, volume24hUsd: null, buys24h: null, sells24h: null })]), null);
  assert.notEqual(buildVerdict(data({ pools: [pool({ liquidityUsd: 500_000, volume24hUsd: null, buys24h: null, sells24h: null })] }), NOW).level, "ok");

  const suspect = data({ pools: [pool({ liquidityUsd: 5_900_000_000, volume24hUsd: 100, buys24h: 1, sells24h: 0 })] });
  assert.equal(totalLiquidity(suspect.pools), null);
  assert.equal(biggestPool(suspect.pools), null);
  assert.ok(tokenCheckCoverage(suspect).missing.includes("pool liquidity"));
  const v = buildVerdict(suspect, NOW);
  assert.notEqual(v.level, "ok");
  assert.match(v.reasons.find((r) => r.key === "liquidity")!.title, /No credited pool depth/);
  assert.equal(trapMap(suspect, NOW).find((x) => x.key === "liquidity")?.status, "unknown");
});

test("fake depth cannot hide FDV, one-pool or whale risk", () => {
  const d = data({
    fdvUsd: 5_000_000,
    topHolders: [{ address: "H1", label: null, pct: 20 }],
    pools: [
      pool({ address: A(22), liquidityUsd: 5_000_000_000, volume24hUsd: 0, buys24h: 0, sells24h: 0 }),
      pool({ address: A(23), liquidityUsd: 20_000, volume24hUsd: 5_000 }),
    ],
  });
  const v = buildVerdict(d, NOW);
  assert.ok(v.reasons.some((r) => r.key === "fdv-liquidity" && r.severity === "danger"));
  assert.ok(v.reasons.some((r) => r.key === "one-pool"));
  assert.equal(whaleInsight(d).estimate, null);
  assert.match(whaleInsight(d).estimateWithheld!, /larger than the biggest simple pool/);
});

test("Trap Map: official USDC controls are issuer info, fake USDC stays danger", () => {
  const shape = { name: "USD Coin", symbol: "USDC", coingeckoCoinId: "usd-coin", mintAuthority: "yes" as const, freezeAuthority: "yes" as const, isHoneypot: "unknown" as const };
  const real = trapMap(data({ ...shape, address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }), NOW).find((x) => x.key === "controls")!;
  assert.equal(real.status, "info");
  assert.match(real.detail, /Circle can mint and freeze/);
  assert.match(real.detail, /missing, not answered/);
  const fake = trapMap(data(shape), NOW).find((x) => x.key === "controls")!;
  assert.deepEqual([fake.status, fake.headline], ["danger", "Mint + freeze on"], "a coin id never downgrades a fake USDC");
  const unread = trapMap(data({ ...shape, address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", mintCheck: null }), NOW).find((x) => x.key === "controls")!;
  assert.equal(unread.status, "unknown");
});

test("2026-12-13 NBR shape: wash volume cannot vouch for an unlisted CLMM reserve", () => {
  const nbr = pool({ address: A(24), name: "NBR / USDC", dex: "Raydium (CLMM)", poolKind: "concentrated", bothTokensCoinGeckoListed: false,
    liquidityUsd: 236_000_000, volume24hUsd: 3_000_000, buys24h: 33, sells24h: 29, createdAt: NOW - 16 * 3_600_000 });
  const realClmm = pool({ address: A(25), name: "SOL / USDC", dex: "Raydium (CLMM)", poolKind: "concentrated", bothTokensCoinGeckoListed: true,
    liquidityUsd: 5_000_000, volume24hUsd: 7_260_000, buys24h: 20_000, sells24h: 19_000 });
  const stable = pool({ address: A(26), name: "USDC / USDT", dex: "Raydium (CLMM)", poolKind: "concentrated", bothTokensCoinGeckoListed: true,
    liquidityUsd: 1_930_000, volume24hUsd: 2_310_000, buys24h: 2_000, sells24h: 1_900 });
  const pools = [nbr, realClmm, stable];
  assert.deepEqual(crediblePoolSelection(pools).credible.map((x) => x.address), [A(25), A(26)]);
  assert.equal(totalLiquidity(pools), 6_930_000);
  assert.equal(biggestPool(pools)?.address, A(25));
  assert.equal(firstPoolAt(pools), NOW - 400 * DAY, "spoof pool must not set age");
  // Even retained concentrated depth has no in-range figure, so no simple-pool exit.
  assert.equal(biggestSimplePool(pools), null);
  const d = data({ address: USDC, symbol: "USDC", coingeckoCoinId: "usd-coin", mintAuthority: "yes", freezeAuthority: "yes", pools,
    trades: { source: "token", count: 300, buys: 187, sells: 113, buyUsd: 29_000, sellUsd: 16_000, fromMs: NOW - 3_600_000, toMs: NOW } });
  assert.match(buildVerdict(d, NOW).reasons.find((x) => x.key === "liquidity")!.detail, /exit is unknown/);
  const flow = buyersVsSellers(d)!;
  // A token-wide sample is not evidence at all: flow falls back to credited 24h counts.
  assert.equal(flow.source, "24h-pools");
  assert.equal(flow.sourceLabel, "24h counts across credited pools");
  assert.deepEqual([flow.buys, flow.sells], [22_000, 20_900]);
  assert.deepEqual([flow.buys24h, flow.sells24h, flow.volume24hUsd], [22_000, 20_900, 9_570_000], "24h scope is credited pools only");
  assert.equal(trapMap(d, NOW).find((x) => x.key === "trading")!.detail, "24h across credited pools returned");
});

test("concentrated reserve rules: wash, one-sided, missing identity, real deep, thin", () => {
  const clmm = (over: Partial<TokenCheckPool> = {}) => pool({ dex: "Meteora DLMM", poolKind: "concentrated", bothTokensCoinGeckoListed: false, ...over });
  // Manufactured volume and counts, however large, do not credit an unlisted reserve.
  assert.equal(crediblePoolSelection([clmm({ liquidityUsd: 50_000_000, volume24hUsd: 50_000_000, buys24h: 100_000, sells24h: 100_000 })]).credible.length, 0);
  // One-sided / out-of-range shape: huge total, few huge balanced trades.
  assert.equal(crediblePoolSelection([clmm({ liquidityUsd: 900_000, volume24hUsd: 800_000, buys24h: 8, sells24h: 8 })]).credible.length, 0);
  // Missing identity fields are not listed evidence; missing volume stays excluded too.
  assert.equal(crediblePoolSelection([pool({ poolKind: "concentrated", liquidityUsd: 500_000 })]).credible.length, 0);
  assert.equal(crediblePoolSelection([clmm({ bothTokensCoinGeckoListed: true, liquidityUsd: 500_000, volume24hUsd: null })]).credible.length, 0);
  // Both-listed deep concentrated pool stays; thin unlisted stays visible and warned.
  assert.equal(crediblePoolSelection([clmm({ bothTokensCoinGeckoListed: true, liquidityUsd: 5_000_000, volume24hUsd: 7_000_000 })]).credible.length, 1);
  const thin = data({ pools: [clmm({ liquidityUsd: 8_000, volume24hUsd: 500 })] });
  assert.equal(totalLiquidity(thin.pools), 8_000);
  assert.equal(buildVerdict(thin, NOW).level, "high");
  assert.equal(biggestSimplePool(thin.pools), null);
  // Exit math picks a smaller simple pool over a bigger retained concentrated one.
  const mixed = [clmm({ address: A(27), bothTokensCoinGeckoListed: true, liquidityUsd: 5_000_000, volume24hUsd: 7_000_000 }), pool({ address: A(28), liquidityUsd: 200_000 })];
  assert.equal(biggestPool(mixed)?.address, A(27));
  assert.equal(biggestSimplePool(mixed)?.address, A(28));
});

test("many thin concentrated spoofs cannot aggregate, unknown venues get no exit math", () => {
  const spoofs = Array.from({ length: 20 }, (_, i) => pool({ address: A(40 + i), poolKind: "concentrated", bothTokensCoinGeckoListed: false, liquidityUsd: 99_999, volume24hUsd: 50_000 }));
  assert.equal(totalLiquidity(spoofs), 99_999);
  assert.notEqual(buildVerdict(data({ pools: spoofs }), NOW).level, "ok");
  assert.equal(biggestSimplePool([pool({ poolKind: "unknown", liquidityUsd: 5_000_000 })]), null);
  assert.equal(biggestSimplePool([pool({ poolKind: undefined, liquidityUsd: 5_000_000 })]), null);
  const excludedTrades = data({ pools: [pool({ poolKind: "concentrated", bothTokensCoinGeckoListed: false, liquidityUsd: 236_000_000, volume24hUsd: 3_000_000 })],
    trades: { source: "token", count: 300, buys: 150, sells: 150, buyUsd: 10_000, sellUsd: 10_000, fromMs: NOW - 3_600_000, toMs: NOW } });
  assert.equal(trapMap(excludedTrades, NOW).find((x) => x.key === "trading")?.status, "unknown");
});

// ---------- 2026-12-16 review blockers 3+4: Pool Map denominator + trades evidence ----------

test("Pool Map: a $500K paper pool alone gets no share, bar item or headline", () => {
  const paper = pool({ address: A(90), name: "TOK / USDC", counterpartyMint: A(91), counterpartyCoinGeckoListed: false,
    liquidityUsd: 500_000, volume24hUsd: 1_001, buys24h: 20, sells24h: 18 });
  const map = poolMap(data({ pools: [paper] }));
  assert.deepEqual(map.items, [], "nothing for the view to draw a coin or bar from");
  assert.equal(map.creditedUsd, null);
  assert.equal(map.biggestSharePct, null, "never 100% of depth");
  assert.equal(map.creditedPoolCount, 0);
  assert.equal(map.unverifiedUsd, 500_000);
  assert.deepEqual(map.unverifiedItems.map((x) => [x.pool.address, x.liquidityUsd, x.sharePct, x.credited]), [[A(90), 500_000, null, false]]);
  const liquidity = trapMap(data({ pools: [paper] }), NOW).find((x) => x.key === "liquidity")!;
  assert.equal(liquidity.headline, "No credited depth");
  assert.match(liquidity.detail, /CoinGecko reports \$500K/);
  assert.doesNotMatch(liquidity.detail, /proved depth/);
});

test("Pool Map: credited shares use a credited-only denominator, paper stays separate", () => {
  const credited = [pool({ address: A(92), liquidityUsd: 90_000 }), pool({ address: A(93), liquidityUsd: 10_000 })];
  const paper = pool({ address: A(94), name: "TOK / USDC", counterpartyMint: A(91), liquidityUsd: 500_000, volume24hUsd: 50_000 });
  const clean = poolMap(data({ pools: credited }));
  const mixed = poolMap(data({ pools: [paper, ...credited] }));
  assert.deepEqual(mixed.items.map((x) => [x.pool.address, x.sharePct]), [[A(92), 90], [A(93), 10]], "the bigger paper pool neither heads the map nor shrinks a share");
  assert.deepEqual([mixed.creditedUsd, mixed.biggestSharePct, mixed.creditedPoolCount], [clean.creditedUsd, clean.biggestSharePct, clean.creditedPoolCount], "valid credited pools unchanged");
  assert.deepEqual([mixed.unverifiedUsd, mixed.unverifiedPoolCount, mixed.unverifiedItems[0].sharePct], [500_000, 1, null]);
});

test("trades evidence: token-wide wash buys cannot hide credited selling, or create a warning", () => {
  const wash = { source: "token" as const, count: 300, buys: 290, sells: 10, buyUsd: 500_000, sellUsd: 1_000, fromMs: NOW - 3_600_000, toMs: NOW };
  // Credited 24h selling stands; flow never shows the wash needle.
  const selling = data({ pools: [pool({ buys24h: 40, sells24h: 80 })], trades: wash });
  assert.ok(buildVerdict(selling, NOW).reasons.some((r) => r.key === "pressure" && /More sells than buys/.test(r.title)));
  const flow = buyersVsSellers(selling)!;
  assert.deepEqual([flow.source, flow.buys, flow.sells, flow.sellPressure], ["24h-pools", 40, 80, true]);
  assert.equal(trapMap(selling, NOW).find((x) => x.key === "trading")?.status, "caution");
  // The same unfiltered feed pointed the other way cannot invent Heavy selling either.
  const fake = data({ trades: { ...wash, buys: 10, sells: 290, buyUsd: 1_000, sellUsd: 500_000 } });
  assert.ok(!buildVerdict(fake, NOW).reasons.some((r) => r.key === "pressure"));
  assert.equal(buyersVsSellers(fake)?.source, "24h-pools");
  // Unbound, other-pool and unverified-pool samples are refused the same way.
  const paper = pool({ address: A(95), counterpartyMint: A(91), liquidityUsd: 500_000, volume24hUsd: 50_000 });
  const heavy = { source: "pool" as const, count: 30, buys: 10, sells: 20, buyUsd: 1_000, sellUsd: 10_000, fromMs: NOW - 3_600_000, toMs: NOW };
  for (const trades of [heavy, { ...heavy, poolAddress: A(96) }, { ...heavy, poolAddress: A(95) }]) {
    const d = data({ pools: [pool(), paper], trades });
    assert.ok(!buildVerdict(d, NOW).reasons.some((r) => r.key === "pressure"), "poolAddress" in trades ? trades.poolAddress : "unbound");
    assert.equal(buyersVsSellers(d)?.source, "24h-pools");
  }
});

test("trades evidence: exact top credited pool still warns, and a balanced one is unchanged", () => {
  const heavy = data({ trades: { source: "pool", poolAddress: A(1), count: 30, buys: 10, sells: 20, buyUsd: 1_000, sellUsd: 10_000, fromMs: NOW - 3_600_000, toMs: NOW } });
  const v = buildVerdict(heavy, NOW);
  assert.equal(v.level, "careful");
  assert.ok(v.reasons.some((r) => r.key === "pressure" && r.title === "Heavy selling in recent trades" && /top credited pool/.test(r.detail)));
  assert.deepEqual([buyersVsSellers(heavy)?.source, buyersVsSellers(heavy)?.sellPressure], ["recent-trades", true]);
  const balanced = data({ trades: { source: "pool", poolAddress: A(1), count: 30, buys: 16, sells: 14, buyUsd: 5_000, sellUsd: 4_500, fromMs: NOW - 3_600_000, toMs: NOW } });
  assert.equal(buildVerdict(balanced, NOW).level, "ok", "valid credited token unchanged");
  assert.equal(buyersVsSellers(balanced)?.sourceLabel, "Latest 30 trades in the top credited pool (recent sample, not 24h)");
});

test("honeypot unknown shows the RPC authority facts, still unknown never green", () => {
  const controls = (over: Partial<TokenCheckData>) => trapMap(data(over), NOW).find((d) => d.key === "controls")!;
  const bonk = controls({ isHoneypot: "unknown" });
  assert.equal(bonk.status, "unknown");
  assert.equal(bonk.headline, "Honeypot unknown");
  assert.equal(bonk.detail, "Mint + freeze off on Solana. CoinGecko did not answer the honeypot check.");
  assert.equal(controls({ isHoneypot: null }).detail, bonk.detail);
  // Exact known mint with issuer controls on: facts named, still unknown.
  const usdt = controls({ address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", mintAuthority: "yes", freezeAuthority: "yes", isHoneypot: "unknown" });
  assert.equal(usdt.status, "unknown");
  assert.match(usdt.detail, /^Mint \+ freeze on on Solana\./);
  // Unread authorities never borrow the fact line.
  assert.equal(controls({ mintAuthority: null, isHoneypot: "unknown" }).headline, "Controls incomplete");
});

test("reported sells are display-only beside an unknown honeypot, never a clean verdict", () => {
  const controls = (over: Partial<TokenCheckData>) => trapMap(data(over), NOW).find((d) => d.key === "controls")!;
  const sample = { source: "pool" as const, poolAddress: A(1), count: 300, buys: 160, sells: 140, buyUsd: 10_000, sellUsd: 9_000, fromMs: NOW - 3_600_000, toMs: NOW };
  const unknown = data({ isHoneypot: "unknown", trades: sample });
  assert.equal(controls(unknown).status, "unknown");
  assert.match(controls(unknown).detail, /CoinGecko reports 140 sells in the latest 300 trades in the top credited pool\. Past sells don't guarantee yours\.$/);
  assert.equal(buildVerdict(unknown, NOW).level, "careful");
  assert.deepEqual(tokenCheckCoverage(unknown).missing, ["honeypot check"]);
  // Zero is reported honestly; no threshold turns any count into safety.
  assert.match(controls({ isHoneypot: "unknown", trades: { ...sample, buys: 300, sells: 0 } }).detail, /reports 0 sells/);
  // Token-wide, other-pool, unbound and malformed samples get no line.
  for (const trades of [
    { ...sample, source: "token" as const },
    { ...sample, poolAddress: A(96) },
    { ...sample, poolAddress: undefined },
    { ...sample, sells: 301 },
    { ...sample, sells: 140.5, buys: 159.5 },
    { ...sample, count: 0, buys: 0, sells: 0 },
    { ...sample, sells: Number.NaN },
  ]) assert.doesNotMatch(controls({ isHoneypot: "unknown", trades }).detail, /CoinGecko reports/);
  assert.doesNotMatch(controls({ isHoneypot: "unknown" }).detail, /CoinGecko reports/);
  // Answered honeypot surfaces are unchanged by the sample.
  assert.equal(controls({ isHoneypot: "yes", trades: sample }).status, "danger");
  assert.doesNotMatch(controls({ isHoneypot: "no", trades: sample }).detail, /CoinGecko reports/);
});
