// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  NO_COIN_LEVEL_STATS,
  parseCoinLevelStatsBody,
  parseJupiterCoinLevelStats,
} from "./coin-level-stats.ts";
import { mapJupiterSearch } from "./token-picker.ts";
import { coinDetailStatExplain } from "./coin-detail.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const COPYCAT = "hqYtLoxviwGENvogcJ5324YTbYqW5H9LHtmQu5Jbonk";

// Live scope from Joe's 2026-12-31 check: Ecosystem SOL $35.5B /
// $11.5B coin-level; detail wrongly showed wSOL pool cap $864M and
// one-pool volume $69.7M. Fixture carries the coin-level scope.
const solRow = {
  id: WSOL,
  symbol: "SOL",
  name: "Solana",
  decimals: 9,
  isVerified: true,
  mcap: 35_500_000_000,
  fdv: 71_000_000_000,
  liquidity: 900_000_000,
  stats24h: { buyVolume: 5_800_000_000, sellVolume: 5_700_000_000, numBuys: 900_000, numSells: 800_000 },
};
const wifRow = {
  id: WIF,
  symbol: "WIF",
  name: "dogwifhat",
  decimals: 6,
  isVerified: true,
  mcap: 116_000_000,
  liquidity: 3_400_000,
  stats24h: { buyVolume: 5_200_000, sellVolume: 5_200_000, numBuys: 40_000, numSells: 38_000 },
};

describe("coin-level detail stats (Jupiter exact mint)", () => {
  it("SOL fixture: native-scale cap and volume win, FDV never poses as MC", () => {
    const stats = parseJupiterCoinLevelStats(solRow, WSOL);
    assert.equal(stats.marketCapUsd, 35_500_000_000);
    assert.equal(stats.volume24hUsd, 11_500_000_000);
    assert.equal(stats.txns24h, 1_700_000);
    assert.deepEqual(parseJupiterCoinLevelStats({ ...solRow, mcap: undefined }, WSOL), NO_COIN_LEVEL_STATS);
  });

  it("WIF fixture: coin-level volume, not one pool's $216K", () => {
    const stats = parseJupiterCoinLevelStats(wifRow, WIF);
    assert.equal(stats.marketCapUsd, 116_000_000);
    assert.equal(stats.volume24hUsd, 10_400_000);
  });

  it("copycat same-symbol mint dashes; canonical row proves nothing for it", () => {
    assert.deepEqual(parseJupiterCoinLevelStats(solRow, COPYCAT), NO_COIN_LEVEL_STATS);
    assert.deepEqual(
      parseJupiterCoinLevelStats({ ...solRow, id: COPYCAT, isVerified: false }, COPYCAT),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(parseJupiterCoinLevelStats({ ...solRow, isVerified: false }, WSOL), NO_COIN_LEVEL_STATS);
    assert.deepEqual(
      parseJupiterCoinLevelStats({ ...solRow, audit: { isSus: true } }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
  });

  it("bad rows dash: illiquid cap, missing volume leg, zero/NaN/string numbers", () => {
    // HPEx shape: huge claimed cap, no liquidity, no stats.
    assert.deepEqual(
      parseJupiterCoinLevelStats({ ...solRow, mcap: 105_000_000_000, liquidity: 0, stats24h: undefined }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(
      parseJupiterCoinLevelStats({ ...solRow, liquidity: 1_000 }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(
      parseJupiterCoinLevelStats({ ...solRow, stats24h: { buyVolume: 5 } }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "35500000000", null]) {
      assert.deepEqual(parseJupiterCoinLevelStats({ ...solRow, mcap: bad }, WSOL), NO_COIN_LEVEL_STATS);
    }
    assert.deepEqual(parseJupiterCoinLevelStats(null, WSOL), NO_COIN_LEVEL_STATS);
    assert.deepEqual(parseJupiterCoinLevelStats([solRow], WSOL), NO_COIN_LEVEL_STATS);
  });

  it("token-search mapping carries coin-level stats only for verified exact rows", () => {
    const [sol] = mapJupiterSearch([solRow]);
    assert.equal(sol?.marketCapUsd, 35_500_000_000);
    assert.equal(sol?.volume24hUsd, 11_500_000_000);
    const [copy] = mapJupiterSearch([{ ...solRow, id: COPYCAT, isVerified: false }]);
    assert.equal(copy?.marketCapUsd, null);
    assert.equal(copy?.volume24hUsd, null);
  });

  it("detail body parse: exact verified mint only, duplicates dash", () => {
    const body = {
      tokens: [
        { mint: WIF, verified: true, marketCapUsd: 1, volume24hUsd: 2, txns24h: 3 },
        { mint: WSOL, verified: true, marketCapUsd: 35_500_000_000, volume24hUsd: 11_500_000_000, txns24h: 9 },
      ],
    };
    assert.equal(parseCoinLevelStatsBody(body, WSOL).marketCapUsd, 35_500_000_000);
    assert.deepEqual(parseCoinLevelStatsBody(body, COPYCAT), NO_COIN_LEVEL_STATS);
    assert.deepEqual(
      parseCoinLevelStatsBody({ tokens: [...body.tokens, body.tokens[1]] }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(
      parseCoinLevelStatsBody({ tokens: [{ mint: WSOL, verified: false, marketCapUsd: 5 }] }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(
      parseCoinLevelStatsBody({ tokens: [{ mint: WSOL, verified: true, marketCapUsd: "5", volume24hUsd: -2 }] }, WSOL),
      NO_COIN_LEVEL_STATS,
    );
    assert.deepEqual(parseCoinLevelStatsBody({ ...body, stale: true }, WSOL), NO_COIN_LEVEL_STATS);
  });

  it("explain sheets name Jupiter coin-level scope for Solana", () => {
    const coin = { kind: "solana" as const, symbol: "SOL", networkName: "Solana", targetId: null, poolName: null, poolAddress: null };
    assert.match(coinDetailStatExplain("market-cap", coin).source, /Jupiter coin-level/);
    assert.match(coinDetailStatExplain("volume-24h", coin).source, /Jupiter coin-level/);
    assert.match(coinDetailStatExplain("pool-liquidity", coin).source, /one credited GeckoTerminal chart pool/);
  });

  it("detail page never falls back to pool cap or chart-pool volume", () => {
    const src = readFileSync(new URL("../../components/vela/coin-detail.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(src, /checkData\?\.marketCapUsd/);
    assert.doesNotMatch(src, /answer\?\.volume24hUsd/);
    assert.match(src, /coinLevelStats\.marketCapUsd \?\? coin\.marketCapUsd/);
    assert.match(src, /\/api\/token-search\?mints=/);
  });
});
