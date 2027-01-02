// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH Market polish (Joe, 2027-01-01, after live screenshots): LINK/
 * UNI/SHIB letter logos + dashed MC/Vol/change, PEPE detail chart
 * unavailable with false "Swap shows a live quote" copy, Balance —,
 * gated Sell/Swap/Buy dressed gold with SOL sublabels. Joe: "the
 * swap for these should be eth for Pepe not sol" — polish doors said
 * ETH swap coming, muted, lever opens MOVE. The Uniswap ETH swap PR
 * (Joe, 2027-01-01) opened the doors: Buy gold with ETH, Sell for
 * ETH, Swap ETH -> coin, remembered lever side stands.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { BIG_FOUR_CHART_SOURCE, bigFourChartId, isBigFourChartId } from "@/lib/vela/big-four-chart";
import { clearBigFourChartCache, handleBigFourChart, loadBigFourChart, type BigFourChartStore } from "@/lib/vela/big-four-chart.server";
import {
  coinDetailDoors, coinDetailLeverInitialSide, coinDetailSmallPrint,
  ethMarketDetailBalance, ethMarketTradeLabels, type CoinDetailCoin,
} from "@/lib/vela/coin-detail";
import { indexInstaswap } from "@/lib/vela/instaswap-match";
import { filterSwappable, pinnedOtherEcosystemCoins, type MarketCoin } from "@/lib/vela/market-coins";
import {
  BIG_NATIVE_STAT_SOURCES, enrichBigNativeCoins, parseCoinGeckoNativeQuotes, parseGeckoTokenStats,
} from "@/lib/vela/market-native-stats";
import { otherEcosystemCoin } from "@/lib/vela/other-ecosystem-registry";
import { parseOtherCoinStats } from "@/lib/vela/other-coin-stats";

const NOW = 1_800_000_000_000;
const FIVE = [
  { id: "eth.link", symbol: "LINK", icon: "/tokens/link-v1.svg", sha: "a9aa96d83c24e72c8051af2ecdec5c56b84e8c9b195a50a4c8286e69463adf76", chart: "link-eth", cg: "chainlink" },
  { id: "eth.uni", symbol: "UNI", icon: "/tokens/uni-v1.svg", sha: "885b1b2b2404924ea77a9eeed68557b4846e3171d60b7e6a258e4a206ecd6844", chart: "uni-eth", cg: "uniswap" },
  { id: "eth.pepe", symbol: "PEPE", icon: "/tokens/pepe-v1.svg", sha: "979bf7092bc1747fb23b8bab7aa8df764abeaafcd9674cccb444d3bfcac0d3a7", chart: "pepe-eth", cg: "pepe" },
  { id: "eth.aave", symbol: "AAVE", icon: "/tokens/aave-v1.svg", sha: "88d11be37451513a4f7e66614e75e9564ea01a2678dd08ac417cf75371a7e10e", chart: "aave-eth", cg: "aave" },
  { id: "eth.shib", symbol: "SHIB", icon: "/tokens/shib-v1.svg", sha: "0b534d9743c32440475a8d524d102a559d588e932a72668c394e0d228925b995", chart: "shib-eth", cg: "shiba-inu" },
] as const;

const detailCoin = (id: string, symbol: string): CoinDetailCoin => ({
  kind: "other", targetId: id, symbol, name: `${symbol} on Ethereum`,
  networkName: "Ethereum", icon: null, priceUsd: null, change24hPct: null,
});

describe("ETH Market polish logos", () => {
  it("registry icons are real local files, hash-pinned", () => {
    for (const want of FIVE) {
      const coin = otherEcosystemCoin(want.id)!;
      assert.equal(coin.icon, want.icon, want.id);
      const bytes = readFileSync(new URL(`../../../public${want.icon}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), want.sha, `${want.id} logo bytes drifted`);
      const embedded = /data:image\/webp;base64,([A-Za-z0-9+/=]+)/.exec(bytes.toString("utf8"));
      assert.ok(embedded, `${want.id} SVG carries the raster mark`);
      const raster = Buffer.from(embedded[1]!, "base64");
      assert.equal(raster.subarray(0, 4).toString("ascii"), "RIFF");
      assert.equal(raster.subarray(8, 12).toString("ascii"), "WEBP");
    }
  });

  it("injected rows carry the local logo; feed rows override remote art; copycat dropped", () => {
    const pinned = pinnedOtherEcosystemCoins(indexInstaswap([]), "eth");
    for (const want of FIVE) assert.equal(pinned.find((c) => c.xchainTarget === want.id)?.image, want.icon, want.id);
    const pepe = otherEcosystemCoin("eth.pepe")!;
    const index = indexInstaswap([{ id: "eth.pepe", network: "eth", networkName: "Ethereum", symbol: "PEPE", name: "Pepe", contract: pepe.contract.toLowerCase(), decimals: 18, native: false, usdPrice: 0.000004 }]);
    const feedRow = (address: string): MarketCoin => ({
      id: `eth:${address}`, network: "eth", address, symbol: "PEPE", name: "Pepe",
      image: "https://evil.example/pepe.png", decimals: 18, verified: false, priceUsd: 0.000004,
      change1hPct: null, change24hPct: 1, volume1hUsd: null, volume24hUsd: 10, marketCapUsd: 999,
      txns1h: null, txns24h: null, xchainTarget: null, native: false, rank: 0,
    });
    const listed = filterSwappable([feedRow(pepe.contract)], index);
    assert.equal(listed[0]?.image, "/tokens/pepe-v1.svg", "exact contract wears pinned local mark, not feed art");
    assert.equal(filterSwappable([feedRow("0x1111111111111111111111111111111111111111")], index).length, 0, "copycat never borrows the mark");
  });
});

describe("ETH Market polish stats enrichment", () => {
  it("stat sources pin the exact registry contracts + CoinGecko ids", () => {
    for (const want of FIVE) {
      const src = BIG_NATIVE_STAT_SOURCES[want.id]!;
      assert.equal(src.address, otherEcosystemCoin(want.id)!.contract, want.id);
      assert.equal(src.geckoNetwork, "eth");
      assert.equal(src.coinGeckoId, want.cg);
      assert.equal(src.tokenCap, true);
    }
  });

  const linkPayload = (over: Record<string, unknown> = {}, poolOver: Record<string, unknown> = {}) => {
    const link = otherEcosystemCoin("eth.link")!.contract;
    return {
      data: [{
        id: `eth_${link.toLowerCase()}`, type: "token",
        attributes: {
          address: link, symbol: "LINK", price_usd: "20",
          market_cap_usd: "14000000000", fdv_usd: "20000000000",
          volume_usd: { h24: "50000000" }, ...over,
        },
        relationships: { top_pools: { data: [{ id: "eth_0xpool", type: "pool" }] } },
      }],
      included: [{
        id: "eth_0xpool", type: "pool",
        attributes: {
          address: "0x00000000000000000000000000000000000000aa", name: "LINK / WETH",
          reserve_in_usd: "8000000", volume_usd: { h1: "2000000", h24: "30000000" },
          price_change_percentage: { h1: "0.5", h24: "-1.25" },
          transactions: { h24: { buys: 400, sells: 300 } }, ...poolOver,
        },
        relationships: {
          base_token: { data: { id: `eth_${link.toLowerCase()}` } },
          quote_token: { data: { id: "eth_0xweth" } },
        },
      }, { id: "eth_0xweth", type: "token", attributes: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH" } }],
    };
  };

  it("exact-contract Gecko stats fill vol/change/txns/liquidity + supply-guarded token MC, never FDV", () => {
    const src = BIG_NATIVE_STAT_SOURCES["eth.link"]!;
    const guard = { supplyMin: src.supplyMin, supplyMax: src.supplyMax };
    const s = parseGeckoTokenStats(linkPayload(), src.address, guard);
    assert.equal(s.volume24hUsd, 50_000_000);
    assert.equal(s.change24hPct, -1.25);
    assert.equal(s.txns24h, 700);
    assert.equal(s.poolLiquidityUsd, 8_000_000);
    assert.equal(s.tokenMarketCapUsd, 14_000_000_000, "token cap, not the 20B FDV");
    // Wrong-coin cap (implied supply absurd) dashes; FDV alone never fills.
    assert.equal(parseGeckoTokenStats(linkPayload({ market_cap_usd: "900000000000" }), src.address, guard).tokenMarketCapUsd, null);
    assert.equal(parseGeckoTokenStats(linkPayload({ market_cap_usd: null }), src.address, guard).tokenMarketCapUsd, null);
    // Copycat identity: nothing enriches.
    const copy = parseGeckoTokenStats(linkPayload(), "0x1111111111111111111111111111111111111111", guard);
    assert.deepEqual([copy.volume24hUsd, copy.change24hPct, copy.tokenMarketCapUsd ?? null], [null, null, null]);
    // Spoof pool: giant reserve, no real trading -> liquidity dashes.
    const spoof = parseGeckoTokenStats(linkPayload({}, {
      reserve_in_usd: "900000000", volume_usd: { h1: "10", h24: "20" },
      transactions: { h24: { buys: 1, sells: 0 } },
    }), src.address, guard);
    assert.equal(spoof.poolLiquidityUsd, null, "spoof reserve never displays");
  });

  it("enrich fills injected row; copycat row and pool-cap MC never survive", () => {
    const link = otherEcosystemCoin("eth.link")!;
    const row = (address: string, marketCapUsd: number | null): MarketCoin => ({
      id: `eth:${address}`, network: "eth", address, symbol: "LINK", name: "Chainlink on Ethereum",
      image: link.icon, decimals: 18, verified: true, priceUsd: 20, change1hPct: null, change24hPct: null,
      volume1hUsd: null, volume24hUsd: null, marketCapUsd, txns1h: null, txns24h: null,
      xchainTarget: "eth.link", native: false, rank: 600,
    });
    const stats = {
      volume1hUsd: 2_000_000, volume24hUsd: 50_000_000, change1hPct: 0.5, change24hPct: -1.25,
      txns24h: 700, poolLiquidityUsd: 8_000_000, poolName: "LINK / WETH",
      poolAddress: "0x00000000000000000000000000000000000000aa", tokenMarketCapUsd: 14_000_000_000,
    };
    const [exact, copycat] = enrichBigNativeCoins(
      [row(link.contract, 999_000_000_000), row("0x1111111111111111111111111111111111111111", 999_000_000_000)],
      { "eth.link": stats }, {},
    );
    assert.equal(exact?.marketCapUsd, 14_000_000_000, "coin-level cap replaces feed pool cap");
    assert.equal(exact?.volume24hUsd, 50_000_000);
    assert.equal(exact?.change24hPct, -1.25);
    assert.equal(exact?.txns24h, 700);
    assert.equal(copycat?.volume24hUsd, null, "copycat enriches nothing");
    assert.equal(copycat?.marketCapUsd, 999_000_000_000, "copycat row untouched (feed drops it upstream)");
    // No proven cap anywhere = honest dash, never the pool number.
    const [dashed] = enrichBigNativeCoins([row(link.contract, 999_000_000_000)], { "eth.link": { ...stats, tokenMarketCapUsd: null } }, {});
    assert.equal(dashed?.marketCapUsd, null);
  });

  it("CoinGecko quote for PEPE passes supply guard; wrong-coin quote refused", () => {
    const payload = [
      { id: "pepe", current_price: 0.000004, market_cap: 1_680_000_000, price_change_percentage_24h: 2.5, last_updated: new Date(NOW - 60_000).toISOString() },
      { id: "chainlink", current_price: 20, market_cap: 900_000_000_000, last_updated: new Date(NOW - 60_000).toISOString() },
    ];
    const quotes = parseCoinGeckoNativeQuotes(payload, { "eth.pepe": 0.000004, "eth.link": 20 }, NOW);
    assert.equal(quotes["eth.pepe"]?.marketCapUsd, 1_680_000_000);
    assert.equal(quotes["eth.link"], null, "implied supply absurd = not this coin");
  });

  it("detail stats parse carries exact-target price/change fallback only", () => {
    const body = { coins: [
      { xchainTarget: "eth.pepe", priceUsd: 0.000004, change24hPct: -3.5, marketCapUsd: 10, volume24hUsd: 20 },
      { xchainTarget: "eth.link", priceUsd: 20, change24hPct: 99999 },
    ] };
    const s = parseOtherCoinStats(body, "eth.pepe");
    assert.deepEqual([s.priceUsd, s.change24hPct], [0.000004, -3.5]);
    assert.equal(parseOtherCoinStats(body, "eth.link").change24hPct, null, "absurd change dashes");
    assert.equal(parseOtherCoinStats(body, "eth.shib").priceUsd, null);
  });
});

describe("ETH Market polish chart", () => {
  it("chart ids map exact targets only; source lines never claim a live swap quote", () => {
    for (const want of FIVE) {
      assert.equal(bigFourChartId(want.id), want.chart);
      assert.equal(isBigFourChartId(want.chart), true);
      const source = BIG_FOUR_CHART_SOURCE[want.chart as keyof typeof BIG_FOUR_CHART_SOURCE];
      assert.match(source, /Swap with ETH on Uniswap/);
      assert.doesNotMatch(source, /Swap shows a live quote/);
      assert.match(source, new RegExp(`pinned ${want.symbol} contract on Ethereum`));
    }
    assert.equal(bigFourChartId("PEPE"), null);
    assert.equal(bigFourChartId("bsc.pepe"), null);
    assert.equal(bigFourChartId("eth.pepe2"), null);
    assert.equal(isBigFourChartId("pepe"), false);
  });

  const POOL = "0x00000000000000000000000000000000000000aa";
  const pepeTopPools = () => {
    const pepe = otherEcosystemCoin("eth.pepe")!.contract;
    return {
      data: [{
        id: `eth_${pepe.toLowerCase()}`, type: "token", attributes: { address: pepe },
        relationships: { top_pools: { data: [{ id: `eth_${POOL}`, type: "pool" }] } },
      }],
      included: [{
        id: `eth_${POOL}`, type: "pool", attributes: { address: POOL },
        relationships: {
          base_token: { data: { id: `eth_${pepe.toLowerCase()}` } },
          quote_token: { data: { id: "eth_0xweth" } },
        },
      }, { id: `eth_${pepe.toLowerCase()}`, type: "token", attributes: { address: pepe } }],
    };
  };
  const ohlcv = { data: { attributes: { ohlcv_list: [[NOW / 1000 - 900, 0.000004, 0.0000042, 0.0000039, 0.0000041, 100]] } } };

  it("PEPE candles discover the exact contract pool on eth; fresh answer writes once, memory hit spends nothing", async () => {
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
      get: async (url: string) => { urls.push(url); return { ok: true as const, body: url.includes("tokens/multi") ? pepeTopPools() : ohlcv }; },
    };
    const out = await loadBigFourChart("pepe-eth", "15m", deps);
    assert.equal(out.candles.length, 1);
    assert.equal(out.pool, POOL);
    assert.match(urls[0]!, /networks\/eth\/tokens\/multi\/0x6982508145454Ce325dDbE47a25d4ec3d2311933/);
    assert.match(urls[1]!, new RegExp(`networks/eth/pools/${POOL}/ohlcv/`));
    assert.equal(answerSets, 1, "write-on-fresh only");
    assert.equal(poolSets, 1);
    const again = await loadBigFourChart("pepe-eth", "15m", deps);
    assert.equal(again.candles.length, 1);
    assert.equal(urls.length, 2, "fresh memory hit: no upstream spend");
    assert.equal(answerGets, 1, "fresh memory hit: no Redis read either");
    assert.equal(answerSets, 1, "no second write");
  });

  it("stored answer serves labelled stale inside 6h on transient failure, refuses past it; junk coin 400s", async () => {
    clearBigFourChartCache();
    const stored = {
      at: NOW - 2 * 60 * 60_000,
      answer: {
        coin: "pepe-eth", tf: "15m",
        candles: [{ t: NOW - 2 * 60 * 60_000, o: 1, h: 1, l: 1, c: 1, v: 1 }],
        pool: POOL, side: "base", stale: false, asOf: null, retryMs: 0, unavailable: null,
      },
    };
    const store: BigFourChartStore = {
      getAnswer: async () => stored, setAnswer: async () => {},
      getPools: async () => null, setPools: async () => {},
    };
    const transient = async () => ({ ok: false as const, transient: true, waitMs: 7_000 });
    const stale = await loadBigFourChart("pepe-eth", "15m", { store, now: () => NOW, get: transient });
    assert.equal(stale.stale, true);
    assert.equal(stale.asOf, stored.at);
    assert.equal(stale.candles.length, 1);
    clearBigFourChartCache();
    const old = { ...stored, at: NOW - 7 * 60 * 60_000 };
    const refused = await loadBigFourChart("pepe-eth", "15m", {
      store: { ...store, getAnswer: async () => old }, now: () => NOW, get: transient,
    });
    assert.deepEqual(refused.candles, [], "past 6h stale bound never serves");
    assert.equal(refused.retryMs, 7_000, "429/transient stays retry, never remembered no-chart");
    const bad = await handleBigFourChart(new Request("https://x.test/api/big-four-chart?coin=pepe&tf=15m"), { store: null });
    assert.equal(bad.status, 400);
  });
});

describe("ETH Market polish doors + balance", () => {
  it("open doors say Buy with ETH / Sell for ETH, never SOL; Buy gold; lever remembers", () => {
    for (const want of FIVE) {
      const coin = detailCoin(want.id, want.symbol);
      const labels = ethMarketTradeLabels(coin)!;
      assert.equal(labels.sell.sublabel, "for ETH");
      assert.equal(labels.swap.sublabel, `ETH → ${want.symbol}`);
      assert.equal(labels.buy.sublabel, "with ETH");
      assert.equal(labels.buy.gold, true, "gold only because the route is open");
      assert.equal(labels.sell.gold, false);
      for (const door of [labels.sell, labels.swap, labels.buy])
        assert.doesNotMatch(door.ariaLabel, /SOL/);
      assert.equal(coinDetailLeverInitialSide(coin, "trade"), "trade", `${want.id} remembered TRADE stands`);
      for (const practice of [false, true]) {
        const doors = coinDetailDoors(coin, practice);
        for (const door of [doors.sell, doors.swap, doors.buy])
          assert.equal(door.enabled, true, "ETH swap door open");
        assert.equal(doors.move[0]?.enabled, true, "Send stays open");
      }
    }
    const eth = detailCoin("eth.eth", "ETH");
    assert.equal(ethMarketTradeLabels(eth), null);
    assert.equal(coinDetailLeverInitialSide(eth, "trade"), "trade", "other coins keep remembered side");
    const print = coinDetailSmallPrint({ coin: detailCoin("eth.pepe", "PEPE"), practice: false, swapCapSol: 2, xchainCapSol: 1, claimCapSol: 0.5 });
    assert.match(print, /Uniswap V3/);
    assert.match(print, /0\.85% SolPortal fee/);
    assert.doesNotMatch(print, /with SOL/);
  });

  it("detail balance: held amount, USD only priced, Locked/—, dash never zero", () => {
    const base = { targetId: "eth.pepe", status: "ok", practice: false };
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: 1_000_000, priceUsd: 0.000004 }),
      { amount: 1_000_000, usd: 4, amountText: null },
    );
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: 5, priceUsd: null }),
      { amount: 5, usd: null, amountText: null },
      "unpriced held amount shows, USD dashes",
    );
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: 0, priceUsd: 1 }),
      { amount: 0, usd: 0, amountText: null },
      "known zero is a real zero",
    );
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: null, priceUsd: 1, status: "locked" }),
      { amount: null, usd: null, amountText: "Locked" },
    );
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: null, priceUsd: 1, status: "no-phrase" }),
      { amount: null, usd: null, amountText: null },
      "unread dashes, never fake 0",
    );
    assert.deepEqual(
      ethMarketDetailBalance({ ...base, amount: 5, priceUsd: 1, practice: true }),
      { amount: null, usd: null, amountText: null },
      "Practice invents no balance",
    );
    assert.deepEqual(
      ethMarketDetailBalance({ targetId: "eth.eth", amount: 5, priceUsd: 1, status: "ok", practice: false }),
      { amount: null, usd: null, amountText: null },
      "non-gated target untouched",
    );
  });

  it("component wiring: gold only when enabled, honest chart copy, balance read gated to the open door", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const detail = read("../../components/vela/coin-detail.tsx");
    assert.match(detail, /gold: tradeLabels \? tradeLabels\.buy\.gold && doors\.buy\.enabled : doors\.buy\.enabled/);
    assert.doesNotMatch(detail, /Swap shows a live quote before anything moves/);
    assert.match(detail, /ethMarketTradeLabels\(coin, practice\)/);
    assert.match(detail, /coinDetailLeverInitialSide\(coin,/);
    const marketView = read("../../components/vela/market-view.tsx");
    assert.match(marketView, /useOtherChainBalances\(/);
    assert.match(marketView, /ethMarketDetailBalance\(\{/);
    assert.doesNotMatch(marketView, /coin=\{otherCoinDetail\(otherDoor\)\}\s*\n\s*balance=\{\{ amount: null, usd: null \}\}/);
  });
});
