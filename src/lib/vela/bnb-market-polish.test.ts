// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB Market polish (Joe, 2027-01-01, after live screenshots):
 * ASTER/CAKE/TWT letter logos + dashed MC/Vol/change, ASTER detail
 * title truncated "Aster on B…", chart unavailable claiming "Swap
 * shows a live quote", BALANCE —/—, TRADE doors gold Buy "with SOL".
 * Joe: "U fixing the bnb too right" — the swap for these is BNB for
 * the coin, not SOL. The 0.85% fee machinery is Solana/Jupiter-only
 * and no EVM DEX signer exists, so doors gate honest "BNB swap
 * coming" (muted, MOVE-default lever) until the PancakeSwap route +
 * fee decision land as their own PR. No signer/caps/fees change here.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { BIG_FOUR_CHART_SOURCE, bigFourChartId, isBigFourChartId } from "@/lib/vela/big-four-chart";
import { clearBigFourChartCache, handleBigFourChart, loadBigFourChart, type BigFourChartStore } from "@/lib/vela/big-four-chart.server";
import {
  bnbMarketDetailBalance, bnbMarketGatedTradeLabels, coinDetailDoors,
  coinDetailLeverInitialSide, coinDetailSmallPrint, type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import { indexInstaswap } from "@/lib/vela/instaswap-match";
import { filterSwappable, pinnedOtherEcosystemCoins, xchainDestinationForCoin, type MarketCoin } from "@/lib/vela/market-coins";
import {
  BIG_NATIVE_STAT_SOURCES, enrichBigNativeCoins, parseCoinGeckoNativeQuotes, parseGeckoTokenStats,
} from "@/lib/vela/market-native-stats";
import { clearBigNativeStatsCache, loadBigNativeStats } from "@/lib/vela/market-native-stats.server";
import {
  isBnbMarketGatedCoinId, isXchainBuyableRegistryCoinId, otherEcosystemCoin, otherEcosystemDisplayName,
} from "@/lib/vela/other-ecosystem-registry";
import { parseOtherCoinStats } from "@/lib/vela/other-coin-stats";

const NOW = 1_800_000_000_000;
const FIVE = [
  { id: "bsc.usdt", symbol: "USDT", icon: "/tokens/usdt.webp", sha: "614ab5723c47906f135e79285c0c06b30801dbcbababebd679406792bfbe5ca9", chart: "usdt-bsc", cg: "tether", short: "Tether USD" },
  { id: "bsc.usdc", symbol: "USDC", icon: "/tokens/usdc-bsc-v1.svg", sha: "179ac993e571c344b9c96d9b3e176ef9bf7025fc403307569427c7fa4fd07703", chart: "usdc-bsc", cg: "usd-coin", short: "USD Coin" },
  { id: "bsc.aster", symbol: "ASTER", icon: "/tokens/aster-bsc-v1.svg", sha: "cc541ec1dff57ad868f13c41f384d7b1a0729008f2e34528d2c0bb3d7c67c4f2", chart: "aster-bsc", cg: "aster-2", short: "Aster" },
  { id: "bsc.cake", symbol: "CAKE", icon: "/tokens/cake-bsc-v1.svg", sha: "7ee22c78e613940e3437541d8be01b8d6490e42c041d208366029706a744cc36", chart: "cake-bsc", cg: "pancakeswap-token", short: "PancakeSwap" },
  { id: "bsc.twt", symbol: "TWT", icon: "/tokens/twt-bsc-v1.svg", sha: "77aaf23d00bf10f1ed0d7b2ba864553323da18e98f4e9a6bb4ef1bb5e81e628f", chart: "twt-bsc", cg: "trust-wallet-token", short: "Trust Wallet Token" },
] as const;

const detailCoin = (id: string, symbol: string): CoinDetailCoin => ({
  kind: "other", targetId: id, symbol, name: otherEcosystemCoin(id) ? otherEcosystemDisplayName(otherEcosystemCoin(id)!) : symbol,
  networkName: "BNB Chain", icon: null, priceUsd: null, change24hPct: null,
});

describe("BNB Market polish logos + names", () => {
  it("registry icons are real local files, hash-pinned; short name separate from network", () => {
    for (const want of FIVE) {
      const coin = otherEcosystemCoin(want.id)!;
      assert.equal(coin.icon, want.icon, want.id);
      assert.equal(coin.chainId, 56, want.id);
      assert.equal(coin.decimals, 18, want.id);
      assert.equal(otherEcosystemDisplayName(coin), want.short, want.id);
      assert.doesNotMatch(want.short, /on BNB Chain/, "no truncated long name");
      const bytes = readFileSync(new URL(`../../../public${want.icon}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), want.sha, `${want.id} logo bytes drifted`);
      if (want.icon.endsWith(".svg")) {
        const embedded = /data:image\/webp;base64,([A-Za-z0-9+/=]+)/.exec(bytes.toString("utf8"));
        assert.ok(embedded, `${want.id} SVG carries the raster mark`);
        const raster = Buffer.from(embedded[1]!, "base64");
        assert.equal(raster.subarray(0, 4).toString("ascii"), "RIFF");
        assert.equal(raster.subarray(8, 12).toString("ascii"), "WEBP");
      }
    }
  });

  it("injected rows carry local logo + short name even with no catalog; feed rows override remote art; copycat dropped", () => {
    const pinned = pinnedOtherEcosystemCoins(indexInstaswap([]), "bsc");
    for (const want of FIVE) {
      const row = pinned.find((c) => c.xchainTarget === want.id);
      assert.equal(row?.image, want.icon, want.id);
      assert.equal(row?.name, want.short, want.id);
      assert.equal(row?.priceUsd, null, "no catalog hit = price dash, never invented");
    }
    const aster = otherEcosystemCoin("bsc.aster")!;
    const index = indexInstaswap([{ id: "bsc.aster", network: "bsc", networkName: "BNB Chain", symbol: "ASTER", name: "Aster", contract: aster.contract.toLowerCase(), decimals: 18, native: false, usdPrice: 0.39 }]);
    const feedRow = (address: string): MarketCoin => ({
      id: `bsc:${address}`, network: "bsc", address, symbol: "ASTER", name: "Aster on BNB Chain",
      image: "https://evil.example/aster.png", decimals: 18, verified: false, priceUsd: 0.39,
      change1hPct: null, change24hPct: 1, volume1hUsd: null, volume24hUsd: 10, marketCapUsd: 999,
      txns1h: null, txns24h: null, xchainTarget: null, native: false, rank: 0,
    });
    const listed = filterSwappable([feedRow(aster.contract)], index);
    assert.equal(listed[0]?.image, "/tokens/aster-bsc-v1.svg", "exact contract wears pinned local mark, not feed art");
    assert.equal(listed[0]?.name, "Aster", "short display name, network separate");
    assert.equal(filterSwappable([feedRow("0x1111111111111111111111111111111111111111")], index).length, 0, "copycat never borrows the mark");
    assert.equal(xchainDestinationForCoin(listed[0]!), null, "gated coin never becomes a SOL-in destination");
  });

  it("SOL-in buyable predicate refuses the five; gated predicate is exact", () => {
    for (const want of FIVE) {
      assert.equal(isBnbMarketGatedCoinId(want.id), true);
      assert.equal(isXchainBuyableRegistryCoinId(want.id), false, `${want.id} no SOL-in quote`);
    }
    assert.equal(isXchainBuyableRegistryCoinId("eth.usdt"), true, "Ethereum stables unchanged");
    assert.equal(isBnbMarketGatedCoinId("bsc.bnb"), false);
    assert.equal(isBnbMarketGatedCoinId("ASTER"), false);
  });
});

describe("BNB Market polish stats enrichment", () => {
  it("stat sources pin the exact registry contracts + CoinGecko ids; pegs quote-only", () => {
    for (const want of FIVE) {
      const src = BIG_NATIVE_STAT_SOURCES[want.id]!;
      assert.equal(src.address, otherEcosystemCoin(want.id)!.contract, want.id);
      assert.equal(src.geckoNetwork, "bsc");
      assert.equal(src.coinGeckoId, want.cg);
    }
    assert.equal(BIG_NATIVE_STAT_SOURCES["bsc.usdt"]!.quoteCapOnly, true);
    assert.equal(BIG_NATIVE_STAT_SOURCES["bsc.usdc"]!.quoteCapOnly, true);
    assert.equal(BIG_NATIVE_STAT_SOURCES["bsc.aster"]!.tokenCap, true);
    assert.equal(BIG_NATIVE_STAT_SOURCES["bsc.cake"]!.tokenCap, true);
    assert.equal(BIG_NATIVE_STAT_SOURCES["bsc.twt"]!.tokenCap, true);
  });

  const asterPayload = (over: Record<string, unknown> = {}, poolOver: Record<string, unknown> = {}) => {
    const aster = otherEcosystemCoin("bsc.aster")!.contract;
    return {
      data: [{
        id: `bsc_${aster.toLowerCase()}`, type: "token",
        attributes: {
          address: aster, symbol: "ASTER", price_usd: "0.4",
          market_cap_usd: "1000000000", fdv_usd: "3200000000",
          volume_usd: { h24: "40000000" }, ...over,
        },
        relationships: { top_pools: { data: [{ id: "bsc_0xpool", type: "pool" }] } },
      }],
      included: [{
        id: "bsc_0xpool", type: "pool",
        attributes: {
          address: "0x00000000000000000000000000000000000000aa", name: "ASTER / WBNB",
          reserve_in_usd: "1300000", volume_usd: { h1: "200000", h24: "2000000" },
          price_change_percentage: { h1: "0.5", h24: "-1.5" },
          transactions: { h24: { buys: 400, sells: 300 } }, ...poolOver,
        },
        relationships: {
          base_token: { data: { id: `bsc_${aster.toLowerCase()}`, type: "token" } },
          quote_token: { data: { id: "bsc_0xwbnb", type: "token" } },
        },
      }, { id: "bsc_0xwbnb", type: "token", attributes: { address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", symbol: "WBNB" } }],
    };
  };

  it("exact-contract Gecko stats fill vol/change/txns/liquidity + supply-guarded token MC, never FDV", () => {
    const src = BIG_NATIVE_STAT_SOURCES["bsc.aster"]!;
    const guard = { supplyMin: src.supplyMin, supplyMax: src.supplyMax };
    const s = parseGeckoTokenStats(asterPayload(), src.address, guard);
    assert.equal(s.volume24hUsd, 40_000_000);
    assert.equal(s.change24hPct, -1.5);
    assert.equal(s.txns24h, 700);
    assert.equal(s.tokenMarketCapUsd, 1_000_000_000, "token cap, not the 3.2B FDV");
    assert.equal(parseGeckoTokenStats(asterPayload({ market_cap_usd: "900000000000" }), src.address, guard).tokenMarketCapUsd, null, "wrong-coin cap dashes");
    assert.equal(parseGeckoTokenStats(asterPayload({ market_cap_usd: null }), src.address, guard).tokenMarketCapUsd, null, "FDV alone never fills");
    const copy = parseGeckoTokenStats(asterPayload(), "0x1111111111111111111111111111111111111111", guard);
    assert.deepEqual([copy.volume24hUsd, copy.change24hPct, copy.tokenMarketCapUsd ?? null], [null, null, null], "copycat identity enriches nothing");
    const spoof = parseGeckoTokenStats(asterPayload({}, {
      reserve_in_usd: "900000000", volume_usd: { h1: "10", h24: "20" },
      transactions: { h24: { buys: 1, sells: 0 } },
    }), src.address, guard);
    assert.equal(spoof.poolLiquidityUsd, null, "spoof reserve never displays");
  });

  it("enrich: coin-level MC replaces pool cap; peg cap and wrong-network row dash; copycat untouched", () => {
    const row = (id: string, network: string, address: string, marketCapUsd: number | null): MarketCoin => ({
      id: `${network}:${address}`, network, address, symbol: "X", name: "X",
      image: null, decimals: 18, verified: true, priceUsd: 0.4, change1hPct: null, change24hPct: null,
      volume1hUsd: null, volume24hUsd: null, marketCapUsd, txns1h: null, txns24h: null,
      xchainTarget: id, native: false, rank: 600,
    });
    const aster = otherEcosystemCoin("bsc.aster")!;
    const usdt = otherEcosystemCoin("bsc.usdt")!;
    const stats = {
      volume1hUsd: 200_000, volume24hUsd: 40_000_000, change1hPct: 0.5, change24hPct: -1.5,
      txns24h: 700, poolLiquidityUsd: 1_300_000, poolName: "ASTER / WBNB",
      poolAddress: "0x00000000000000000000000000000000000000aa", tokenMarketCapUsd: 1_000_000_000,
    };
    const [exact, wrongNetwork, peg] = enrichBigNativeCoins(
      [row("bsc.aster", "bsc", aster.contract, 999_000_000_000),
       row("bsc.aster", "eth", aster.contract, 999_000_000_000),
       row("bsc.usdt", "bsc", usdt.contract, 5_000_000_000)],
      { "bsc.aster": stats, "bsc.usdt": { ...stats, tokenMarketCapUsd: 5_000_000_000 } }, {},
    );
    assert.equal(exact?.marketCapUsd, 1_000_000_000, "coin-level cap replaces feed pool cap");
    assert.equal(exact?.volume24hUsd, 40_000_000);
    assert.equal(wrongNetwork?.volume24hUsd, null, "same address on wrong network enriches nothing");
    assert.equal(peg?.marketCapUsd, null, "Binance-Peg token cap never poses as global MC; quote-or-dash");
    const [dashed] = enrichBigNativeCoins([row("bsc.aster", "bsc", aster.contract, 999)], { "bsc.aster": { ...stats, tokenMarketCapUsd: null } }, {});
    assert.equal(dashed?.marketCapUsd, null, "no proven cap = honest dash, never pool number");
  });

  it("CoinGecko quote passes supply guard for ASTER; wrong-coin quote refused", () => {
    const payload = [
      { id: "aster-2", current_price: 0.4, market_cap: 1_000_000_000, price_change_percentage_24h: -1.5, last_updated: new Date(NOW - 60_000).toISOString() },
      { id: "pancakeswap-token", current_price: 1.48, market_cap: 900_000_000_000, last_updated: new Date(NOW - 60_000).toISOString() },
    ];
    const quotes = parseCoinGeckoNativeQuotes(payload, { "bsc.aster": 0.4, "bsc.cake": 1.48 }, NOW);
    assert.equal(quotes["bsc.aster"]?.marketCapUsd, 1_000_000_000);
    assert.equal(quotes["bsc.cake"], null, "implied supply absurd = not this coin");
  });

  it("one Gecko budget spend = one upstream call, even on 429 (ETH #590 lesson)", async () => {
    clearBigNativeStatsCache();
    const realFetch = globalThis.fetch;
    let geckoSpends = 0, geckoCalls = 0, cgSpends = 0, cgCalls = 0;
    globalThis.fetch = (async (input: unknown) => {
      if (String(input).includes("geckoterminal")) geckoCalls += 1; else cgCalls += 1;
      return new Response("rate limited", { status: 429 });
    }) as typeof fetch;
    const deps = (at: number) => ({
      now: () => at,
      config: { plan: "demo" as const, baseUrl: "https://cg.test/api/v3", headers: {} },
      spendGecko: async () => { geckoSpends += 1; return true; },
      spendCoinGecko: async () => { cgSpends += 1; return true; },
    });
    try {
      const out = await loadBigNativeStats(["bsc.aster"], { "bsc.aster": 0.4 }, deps(NOW));
      assert.deepEqual([geckoSpends, geckoCalls, cgSpends, cgCalls], [1, 1, 1, 1]);
      assert.equal(out.stats["bsc.aster"]!.volume24hUsd, null, "honest dash on 429");
      await loadBigNativeStats(["bsc.aster"], { "bsc.aster": 0.4 }, deps(NOW + 30_000));
      assert.deepEqual([geckoSpends, geckoCalls], [1, 1], "60s fail-retry: no new spend");
    } finally {
      globalThis.fetch = realFetch;
      clearBigNativeStatsCache();
    }
  });

  it("detail stats parse carries exact-target price/change fallback only", () => {
    const body = { coins: [
      { xchainTarget: "bsc.aster", priceUsd: 0.4, change24hPct: -1.5, marketCapUsd: 10, volume24hUsd: 20 },
      { xchainTarget: "bsc.cake", priceUsd: 1.48, change24hPct: 99999 },
    ] };
    const s = parseOtherCoinStats(body, "bsc.aster");
    assert.deepEqual([s.priceUsd, s.change24hPct], [0.4, -1.5]);
    assert.equal(parseOtherCoinStats(body, "bsc.cake").change24hPct, null, "absurd change dashes");
    assert.equal(parseOtherCoinStats(body, "bsc.twt").priceUsd, null);
  });
});

describe("BNB Market polish chart", () => {
  it("chart ids map exact targets only; source lines never claim a live swap quote", () => {
    for (const want of FIVE) {
      assert.equal(bigFourChartId(want.id), want.chart);
      assert.equal(isBigFourChartId(want.chart), true);
      const source = BIG_FOUR_CHART_SOURCE[want.chart as keyof typeof BIG_FOUR_CHART_SOURCE];
      assert.match(source, /Swap with BNB on PancakeSwap/);
      assert.doesNotMatch(source, /Swap shows a live quote/);
      assert.match(source, new RegExp(`pinned ${want.symbol} contract on BNB Chain`));
    }
    assert.equal(bigFourChartId("ASTER"), null);
    assert.equal(bigFourChartId("eth.aster"), null);
    assert.equal(isBigFourChartId("aster"), false);
  });

  const POOL = "0x00000000000000000000000000000000000000aa";
  const asterTopPools = () => {
    const aster = otherEcosystemCoin("bsc.aster")!.contract;
    return {
      data: [{
        id: `bsc_${aster.toLowerCase()}`, type: "token", attributes: { address: aster },
        relationships: { top_pools: { data: [{ id: `bsc_${POOL}`, type: "pool" }] } },
      }],
      included: [{
        id: `bsc_${POOL}`, type: "pool", attributes: { address: POOL },
        relationships: {
          base_token: { data: { id: `bsc_${aster.toLowerCase()}`, type: "token" } },
          quote_token: { data: { id: "bsc_0xwbnb", type: "token" } },
        },
      }, { id: `bsc_${aster.toLowerCase()}`, type: "token", attributes: { address: aster } }],
    };
  };
  const ohlcv = { data: { attributes: { ohlcv_list: [[NOW / 1000 - 900, 0.4, 0.41, 0.39, 0.405, 100]] } } };

  it("ASTER candles discover the exact contract pool on bsc; fresh writes once, memory hit spends nothing", async () => {
    clearBigFourChartCache();
    const urls: string[] = [];
    let answerGets = 0, answerSets = 0, poolSets = 0;
    const store: BigFourChartStore = {
      getAnswer: async () => { answerGets += 1; return null; },
      setAnswer: async () => { answerSets += 1; },
      getPools: async () => null,
      setPools: async () => { poolSets += 1; },
    };
    const deps = {
      store, now: () => NOW,
      get: async (url: string) => { urls.push(url); return { ok: true as const, body: url.includes("tokens/multi") ? asterTopPools() : ohlcv }; },
    };
    const out = await loadBigFourChart("aster-bsc", "15m", deps);
    assert.equal(out.candles.length, 1);
    assert.equal(out.pool, POOL);
    assert.match(urls[0]!, /networks\/bsc\/tokens\/multi\/0x000ae314e2a2172a039b26378814c252734f556a/);
    assert.match(urls[1]!, new RegExp(`networks/bsc/pools/${POOL}/ohlcv/`));
    assert.equal(answerSets, 1, "write-on-fresh only");
    assert.equal(poolSets, 1);
    const again = await loadBigFourChart("aster-bsc", "15m", deps);
    assert.equal(again.candles.length, 1);
    assert.equal(urls.length, 2, "fresh memory hit: no upstream spend");
    assert.equal(answerGets, 1, "fresh memory hit: no Redis read either");
    assert.equal(answerSets, 1, "no second write");
  });

  it("stored answer serves labelled stale inside 6h, refuses past it; junk coin 400s", async () => {
    clearBigFourChartCache();
    const stored = {
      at: NOW - 2 * 60 * 60_000,
      answer: {
        coin: "aster-bsc", tf: "15m",
        candles: [{ t: NOW - 2 * 60 * 60_000, o: 1, h: 1, l: 1, c: 1, v: 1 }],
        pool: POOL, side: "base", stale: false, asOf: null, retryMs: 0, unavailable: null,
      },
    };
    const store: BigFourChartStore = {
      getAnswer: async () => stored, setAnswer: async () => {},
      getPools: async () => null, setPools: async () => {},
    };
    const transient = async () => ({ ok: false as const, transient: true, waitMs: 7_000 });
    const stale = await loadBigFourChart("aster-bsc", "15m", { store, now: () => NOW, get: transient });
    assert.equal(stale.stale, true);
    assert.equal(stale.asOf, stored.at);
    clearBigFourChartCache();
    const old = { ...stored, at: NOW - 7 * 60 * 60_000 };
    const refused = await loadBigFourChart("aster-bsc", "15m", {
      store: { ...store, getAnswer: async () => old }, now: () => NOW, get: transient,
    });
    assert.deepEqual(refused.candles, [], "past 6h stale bound never serves");
    assert.equal(refused.retryMs, 7_000, "busy stays retry, never remembered no-chart");
    const bad = await handleBigFourChart(new Request("https://x.test/api/big-four-chart?coin=aster&tf=15m"), { store: null });
    assert.equal(bad.status, 400);
  });
});

describe("BNB Market polish doors + balance", () => {
  it("open doors say with/for BNB on PancakeSwap, never SOL; Buy gold; lever opens MOVE", () => {
    for (const want of FIVE) {
      const coin = detailCoin(want.id, want.symbol);
      const labels = bnbMarketGatedTradeLabels(coin)!;
      assert.equal(labels.sell.sublabel, "for BNB");
      assert.equal(labels.swap.sublabel, `BNB → ${want.symbol}`);
      assert.equal(labels.buy.sublabel, "with BNB");
      assert.equal(labels.buy.gold, true, "gold only because the route is open");
      assert.equal(labels.sell.gold, false);
      assert.equal(labels.swap.gold, false);
      for (const door of [labels.sell, labels.swap, labels.buy]) {
        assert.doesNotMatch(door.ariaLabel, /SOL/);
        assert.match(door.ariaLabel, /PancakeSwap/);
      }
      assert.match(labels.buy.ariaLabel, new RegExp(`Buy ${want.symbol} with BNB`));
      assert.match(labels.sell.ariaLabel, new RegExp(`Sell ${want.symbol} for BNB`));
      assert.match(labels.swap.ariaLabel, new RegExp(`Swap BNB to ${want.symbol}`));
      assert.equal(coinDetailLeverInitialSide(coin, "trade"), "move", `${want.id} remembered TRADE never greets`);
      for (const practice of [false, true]) {
        const doors = coinDetailDoors(coin, practice);
        for (const door of [doors.sell, doors.swap, doors.buy]) {
          assert.equal(door.enabled, true, "PancakeSwap doors open (Practice simulated)");
          assert.equal(door.reason, null);
        }
        assert.equal(doors.move[0]?.enabled, true, "Send stays open");
      }
    }
    const bnb = detailCoin("bsc.bnb", "BNB");
    assert.equal(bnbMarketGatedTradeLabels(bnb), null);
    assert.equal(coinDetailLeverInitialSide(bnb, "trade"), "trade", "other coins keep remembered side");
    const print = coinDetailSmallPrint({ coin: detailCoin("bsc.aster", "ASTER"), practice: false, swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 });
    assert.match(print, /direct on PancakeSwap/);
    assert.match(print, /0\.85% SolPortal fee/);
    assert.match(print, /beta cap 250 ASTER and 1 SOL of value/);
    assert.doesNotMatch(print, /SOL → ASTER|Instaswap/);
  });

  it("detail balance: held amount, USD only priced, Locked/—, dash never zero", () => {
    const base = { targetId: "bsc.aster", status: "ok", practice: false };
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: 100, priceUsd: 0.4 }), { amount: 100, usd: 40, amountText: null });
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: 5, priceUsd: null }), { amount: 5, usd: null, amountText: null }, "unpriced held shows, USD dashes");
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: 0, priceUsd: 1 }), { amount: 0, usd: 0, amountText: null }, "known zero is real");
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: null, priceUsd: 1, status: "locked" }), { amount: null, usd: null, amountText: "Locked" });
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: null, priceUsd: 1, status: "no-phrase" }), { amount: null, usd: null, amountText: null }, "unread dashes, never fake 0");
    assert.deepEqual(bnbMarketDetailBalance({ ...base, amount: 5, priceUsd: 1, practice: true }), { amount: null, usd: null, amountText: null }, "Practice invents no balance");
    assert.deepEqual(
      bnbMarketDetailBalance({ targetId: "bsc.bnb", amount: 5, priceUsd: 1, status: "ok", practice: false }),
      { amount: null, usd: null, amountText: null }, "non-gated target untouched",
    );
  });

  it("component wiring: gold only when enabled, honest chart copy, balance read gated to open door, network label separate", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /gold: tradeLabels \? tradeLabels\.buy\.gold && doors\.buy\.enabled : doors\.buy\.enabled/);
    assert.doesNotMatch(detail, /Swap shows a live quote before anything moves/);
    assert.match(detail, /bnbMarketGatedTradeLabels\(coin\)/);
    assert.match(detail, /coinDetailLeverInitialSide\(coin,/);
    assert.match(detail, /data-testid="coin-detail-network"/);
    const marketView = read("../../components/vela/market-view.tsx");
    assert.match(marketView, /useOtherChainBalances\(/);
    assert.match(marketView, /bnbMarketDetailBalance\(\{/);
    const home = read("../../components/vela/mainnet-home.tsx");
    assert.match(home, /networkLabel=\{row\.key\.startsWith\("token:"\)/);
    assert.match(home, /amountText: display\.amountText === "Locked"/);
  });
});
