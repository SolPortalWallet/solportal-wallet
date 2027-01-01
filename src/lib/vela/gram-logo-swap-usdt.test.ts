// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Joe 2026-12-30: GRAM logo official, GRAM swap flip web+Practice, USDT Ethereum chart/stats. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { bigFourChartId } from "./big-four-chart.ts";
import { BIG_NATIVE_STAT_SOURCES, enrichBigNativeCoins } from "./market-native-stats.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("GRAM logo + swap + USDT chart/stats", () => {
  it("GRAM mark is versioned official blue triangle everywhere, SW bumped", () => {
    const svg = read("../../../public/tokens/gram-v2.svg");
    assert.match(svg, /#0098EA|#229ED9|#2AABEE/i);
    assert.match(svg, /<path/);
    for (const f of ["./xchain-targets.ts", "./mainnet-portfolio.ts", "./market-networks.ts", "./xchain-practice.ts", "../telegram/market.ts"]) {
      assert.doesNotMatch(read(f), /\/tokens\/ton\.svg/, f);
      assert.match(read(f), /\/tokens\/gram-v2\.svg/, f);
    }
    assert.match(read("../../../public/sw.js"), /sp-v5/);
  });

  it("web GRAM flip opens reverse; Practice GRAM reverse simulated", () => {
    const panel = read("../../components/vela/mainnet-sol-to-gram.tsx");
    assert.match(panel, /target\.id === "ton\.gram" \|\| target\.id === "ton\.ton"/);
    assert.doesNotMatch(panel, /const reverse = tonOnly &&/);
    const practice = read("../../components/vela/practice-xchain.tsx");
    assert.match(practice, /canReverse = .*ton\.gram/);
    assert.doesNotMatch(practice, /if \(c === "ton"\) setReverse\(false\)/);
  });

  it("USDT/USDC Ethereum chart ids by exact target only", () => {
    assert.equal(bigFourChartId("eth.usdt"), "usdt-eth");
    assert.equal(bigFourChartId("eth.usdc"), "usdc-eth");
    assert.equal(bigFourChartId("bsc.usdt"), "usdt-bsc", "BNB polish charts the pinned BEP-20");
    assert.equal(bigFourChartId("USDT"), null);
  });

  it("registry stable stats sources pinned contract + enrich exact row only", () => {
    assert.equal(BIG_NATIVE_STAT_SOURCES["eth.usdt"]?.address.toLowerCase(), "0xdac17f958d2ee523a2206206994597c13d831ec7");
    assert.equal(BIG_NATIVE_STAT_SOURCES["eth.usdc"]?.address.toLowerCase(), "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
    const base = { id: "eth:x", network: "eth", symbol: "USDT", name: "Tether", image: null, decimals: 6, verified: true, priceUsd: 1, change1hPct: null, change24hPct: null, volume1hUsd: null, volume24hUsd: null, marketCapUsd: null, txns1h: null, txns24h: null, native: false, rank: 600 };
    const stats = { volume1hUsd: 1, volume24hUsd: 2, change1hPct: null, change24hPct: null, txns24h: 3, poolLiquidityUsd: 4, poolName: "USDT/WETH", poolAddress: "0xpool" };
    const quote = { priceUsd: 1, marketCapUsd: 100_000_000_000, change24hPct: 0 };
    const [exact, copycat] = enrichBigNativeCoins(
      [
        { ...base, address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", xchainTarget: "eth.usdt" },
        { ...base, address: "0x1111111111111111111111111111111111111111", xchainTarget: "eth.usdt" },
      ] as never,
      { "eth.usdt": stats },
      { "eth.usdt": quote },
    );
    assert.equal(exact?.marketCapUsd, 100_000_000_000);
    assert.equal(exact?.liquidityUsd, 4);
    assert.equal(copycat?.marketCapUsd, null);
    assert.equal(copycat?.liquidityUsd ?? null, null);
  });
});

describe("Giveaway Design 5 + Home USDC row", () => {
  it("Design 5 sealed envelope premium cards both twins", () => {
    const d5 = read("../../components/vela/giveaway-design5.tsx");
    for (const t of ["SEALED GIVEAWAY", "ONE LINK", "ONE WINNER", "Seal a", "giveaway", "MAX $25 / DROP", "Fee 0", "Free entry", "No take-back after entry 1", "48h claim", "Seal giveaway link"]) assert.match(d5, new RegExp(t.replace(/[$/]/g, "\\$&")));
    assert.match(read("../../components/vela/giveaway-mainnet-sender.tsx"), /GiveawayDesign5/);
    assert.match(read("../../components/vela/giveaway-practice-sender.tsx"), /GiveawayDesign5/);
  });
  it("Home other stables held-only, labeled network", () => {
    assert.match(read("./mainnet-portfolio.ts"), /otherChainRowVisible\(amount, got\?\.evidencedHold === true\)\) continue/);
    assert.match(read("./xchain-practice.ts"), /holdings\[coin\.id\]\?\.amount \?\? 0\) > 0/);
    assert.match(read("./other-ecosystem-registry.ts"), /Tether USD on Ethereum/);
  });
});
