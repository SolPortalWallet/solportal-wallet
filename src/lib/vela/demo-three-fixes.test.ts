// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Guard tests for Joe's 2026-12-22 demo-unblock batch (one PR, three fixes):
 * mainnet Home big-four prices + no USDT zero row, coin-chart busy, and
 * Market row taps opening the coin sheet for viewing. Each fix gets a
 * failing-first guard here; behaviour details stay in the modules' own tests.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import { base58Encode } from "./crypto.ts";
import { MAINNET_OTHER_CHAINS, MAINNET_PINNED, mainnetPortfolio } from "./mainnet-portfolio.ts";
import { nativeQuoteState, parseStoredNativeQuote } from "./native-prices.ts";
import { clearNativePricesCache, loadNativePrices } from "./native-prices.server.ts";
import { marketDoorToken, marketDoorTradeToken } from "./market-coin-door.ts";
import { coinSheetDelayedNote, coinSheetHeaderPrice, solanaChartRetryDelay } from "./solana-coin-sheet.ts";
import { clearSolanaCoinChartCache, loadSolanaCoinChart } from "./solana-coin-chart.server.ts";
import { clearSolSparkCache } from "./sparklines.server.ts";
import type { TokenCheckPool, TokenCheckResponse } from "./token-check.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const NOW = Date.parse("2026-12-22T19:30:00Z");
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOL = "So11111111111111111111111111111111111111112";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));

describe("fix 1: mainnet Home prices and USDT zero row", () => {
  it("USDT is not a pinned default row; held USDT still lists", () => {
    assert.equal(MAINNET_PINNED.some((pin) => pin.symbol === "USDT"), false);
    const held = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 100, icon: null, change24hPct: 1 },
      tokens: [{ account: "a1", mint: USDT, amountRaw: "5000000", uiAmount: 5, decimals: 6 }],
      meta: { [USDT]: { symbol: "USDT", name: "Tether USD", icon: null, priceUsd: 1 } },
      pinned: MAINNET_PINNED,
    });
    assert.ok(held.rows.some((row) => row.symbol === "USDT" && row.amount === 5), "held USDT row stays");
    const empty = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 100, icon: null, change24hPct: 1 },
      tokens: [],
      meta: {},
      pinned: MAINNET_PINNED,
    });
    assert.equal(empty.rows.some((row) => row.symbol === "USDT"), false, "no USDT zero row");
  });

  it("big-four price + change show while balance unknown; delayed price never enters the total", () => {
    const quote = { priceUsd: 442.19, icon: null, change24hPct: 0.85 };
    const out = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 100, icon: null, change24hPct: 1 },
      tokens: [],
      meta: {},
      otherChains: MAINNET_OTHER_CHAINS.map((coin) => ({
        chain: coin.chain,
        amount: null, // locked / unknown
        quote: coin.chain === "bsc" ? { ...quote, delayed: true } : quote,
      })),
    });
    for (const row of out.rows.filter((r) => r.chain)) {
      assert.equal(row.priceUsd, 442.19, `${row.symbol} price shows locked`);
      assert.equal(row.change24hPct, 0.85, `${row.symbol} change shows locked`);
      assert.equal(row.amount, null, `${row.symbol} balance stays null in state (display placeholder only)`);
      assert.equal(row.usd, null, `${row.symbol} unknown balance stays out of total`);
    }
    assert.equal(out.totalUsd, 100, "only the known SOL value totals");
    // A held amount priced only by a delayed quote shows the price, not a total.
    const heldDelayed = mainnetPortfolio({
      solLamports: 1_000_000_000,
      sol: { priceUsd: 100, icon: null, change24hPct: 1 },
      tokens: [],
      meta: {},
      otherChains: [{ chain: "bsc", amount: 2, quote: { ...quote, delayed: true } }],
    });
    const bnb = heldDelayed.rows.find((row) => row.chain === "bsc")!;
    assert.equal(bnb.priceUsd, 442.19);
    assert.equal(bnb.usd, null, "delayed price is display-only, never totalled as live");
    assert.equal(heldDelayed.totalUsd, 100);
  });

  it("native quote state: fresh, bounded delayed, then dash — never stale forever", () => {
    const quote = { priceUsd: 442.19, change24hPct: 0.85 };
    assert.equal(nativeQuoteState(quote, NOW - 60_000, NOW), "fresh");
    assert.equal(nativeQuoteState(quote, NOW - 30 * 60_000, NOW), "delayed");
    assert.equal(nativeQuoteState(quote, NOW - 61 * 60_000, NOW), "none", "past the bound it dashes");
    assert.equal(nativeQuoteState(quote, NOW + 60_000, NOW), "none", "future timestamp is junk");
    assert.equal(nativeQuoteState({ priceUsd: null, change24hPct: null }, NOW, NOW), "none");
    assert.deepEqual(parseStoredNativeQuote({ ...quote, at: NOW - 1000 }, NOW), { ...quote, at: NOW - 1000 });
    assert.equal(parseStoredNativeQuote({ priceUsd: -1, change24hPct: 0, at: NOW }, NOW), null);
    assert.equal(parseStoredNativeQuote({ ...quote, at: NOW - 61 * 60_000 }, NOW), null, "stored quote past bound refused");
    assert.equal(parseStoredNativeQuote("junk", NOW), null);
  });

  it("native prices persist shared and cache-only reads spend nothing", async () => {
    clearNativePricesCache();
    const map = new Map<string, unknown>();
    const kv = {
      get: async (k: string) => map.get(k) ?? null,
      set: async (k: string, v: unknown) => { map.set(k, v); },
    };
    let spends = 0;
    const payload = (address: string, price: string) => ({
      data: { attributes: { token_prices: { [address]: price }, h24_price_change_percentage: { [address]: "0.85" } } },
    });
    const deps = {
      now: () => NOW,
      kv,
      spend: async () => { spends += 1; return true; },
      fetchJson: async (url: string) =>
        url.includes("/bsc/")
          ? payload("0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", "442.19")
          : payload("EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "0.716692"),
    };
    const first = await loadNativePrices(deps);
    assert.equal(first.bnb.priceUsd, 442.19);
    assert.equal(spends, 5, "BNB + GRAM + ASTER/CAKE/TWT legs each spend once");
    assert.ok(map.size >= 2, "quotes written to the shared store");
    // Cold instance (memory cleared), budget denied: shared last-good serves.
    clearNativePricesCache();
    const denied = { ...deps, now: () => NOW + 10 * 60_000, spend: async () => { spends += 1; return false; } };
    const second = await loadNativePrices(denied);
    assert.equal(second.bnb.priceUsd, 442.19, "cold instance reads the shared quote");
    assert.equal(second.bnb.at, NOW, "original fetch time kept, never relabelled fresh");
    // Cache-only (per-IP limited caller): no spend, no fetch, quote still served.
    clearNativePricesCache();
    let cacheOnlySpends = 0;
    const third = await loadNativePrices(
      { ...deps, now: () => NOW + 20 * 60_000, spend: async () => { cacheOnlySpends += 1; return true; } },
      { cacheOnly: true },
    );
    assert.equal(third.gram.priceUsd, 0.716692);
    assert.equal(cacheOnlySpends, 0, "cache-only never spends the shared budget");
  });
});

describe("fix 3: Market tap opens the coin sheet for viewing", () => {
  const coin = (over: Record<string, unknown> = {}) =>
    marketDoorToken({ network: "sol", address: BONK, symbol: "BONK", name: "Bonk", decimals: null, priceUsd: 0.00000179, image: null, ...over } as Parameters<typeof marketDoorToken>[0]);

  it("unproven decimals still open the sheet; trade needs proven decimals", () => {
    const view = coin();
    assert.ok(view, "exact mint + symbol opens for viewing without decimals");
    assert.equal(view.decimals, null);
    assert.equal(marketDoorTradeToken(view, null), null, "no proof, no trade token");
    assert.equal(marketDoorTradeToken(view, { mint: SOL, decimals: 5 }), null, "another mint's decimals prove nothing");
    assert.equal(marketDoorTradeToken(view, { mint: BONK, decimals: 5.5 }), null);
    const proven = marketDoorTradeToken(view, { mint: BONK, decimals: 5 });
    assert.equal(proven?.decimals, 5, "existing verified metadata proves decimals");
    assert.equal(coin({ decimals: 19 })?.decimals, null, "junk decimals read unproven, never guessed");
    assert.equal(coin({ decimals: 5.5 })?.decimals, null);
    assert.equal(coin({ address: "0OIl-not-base58" }), null, "bad mint never opens");
    const mismatch = coin({ decimals: 6 })!;
    assert.equal(marketDoorTradeToken(mismatch, { mint: BONK, decimals: 5 }), null, "feed/metadata mismatch blocks trade");
  });

  it("board opens the sheet before any swap block; swap stays blocked honestly", () => {
    const board = read("../../components/vela/market-board.tsx");
    const open = board.slice(board.indexOf("function open(coin"), board.indexOf("const watching"));
    assert.ok(open.indexOf("onOpenSolanaCoin(coin)") < open.indexOf("so Swap is blocked"), "viewing door first");
    assert.match(open, /validSolanaMint/, "exact mint still required to view");
    const view = read("../../components/vela/market-view.tsx");
    assert.match(view, /marketDoorTradeToken/, "trade gated on proven decimals in the door");
    assert.match(view, /decimals: trade\?\.decimals \?\? null/, "detail page told plainly when swap is blocked (Option 2)");
  });
});

describe("fix 2: coin chart busy", () => {
  beforeEach(() => { clearSolanaCoinChartCache(); clearSolSparkCache(); });

  it("client retry keeps pacing while open with backoff respecting the server wait", () => {
    assert.equal(solanaChartRetryDelay(5_000, 0), 5_000);
    assert.ok(solanaChartRetryDelay(1_000, 1)! >= 2_000, "backoff grows");
    assert.ok(solanaChartRetryDelay(1_000, 2)! >= 4_000);
    assert.ok(solanaChartRetryDelay(56_865, 3)! >= 56_865, "no 3-retry give-up while open");
    assert.equal(solanaChartRetryDelay(0, 0), null, "definitive answer never retried");
    assert.equal(solanaChartRetryDelay(10 * 60_000, 0), 5 * 60_000, "server wait respected, bounded");
  });

  it("price header falls live -> known -> chart close -> honest dash", () => {
    assert.deepEqual(coinSheetHeaderPrice({ priceUsd: 2, change24hPct: 1 }, { priceUsd: 1.9, change24hPct: 0.5 }, 1.8), {
      priceUsd: 2, change24hPct: 1, source: "live",
    });
    assert.equal(coinSheetHeaderPrice({ priceUsd: null, change24hPct: null }, { priceUsd: 1.9, change24hPct: null }, 1.8).source, "known");
    assert.deepEqual(coinSheetHeaderPrice({ priceUsd: null, change24hPct: null }, null, 1.8), {
      priceUsd: 1.8, change24hPct: null, source: "chart",
    });
    assert.equal(coinSheetHeaderPrice({ priceUsd: null, change24hPct: null }, null, null).priceUsd, null);
    assert.equal(coinSheetHeaderPrice({ priceUsd: -1, change24hPct: null }, { priceUsd: Number.NaN, change24hPct: null }, 0).priceUsd, null);
  });

  it("delayed chart is labelled inside the chart area with its age", () => {
    assert.match(coinSheetDelayedNote(NOW - 12 * 60_000, NOW), /Delayed · updated 12m ago/);
    assert.match(coinSheetDelayedNote(NOW - 2 * 3_600_000, NOW), /Delayed · updated 2h ago/);
    const sheet = read("../../components/vela/solana-coin-sheet.tsx");
    assert.match(sheet, /coinSheetDelayedNote/, "label rendered by the chart panel");
    // Candles/Line is a local mode switch: it must not be an effect dependency.
    const effect = sheet.slice(sheet.indexOf("const hit = proved.current"), sheet.indexOf("return (", sheet.indexOf("const hit = proved.current")));
    assert.doesNotMatch(effect, /\[token\.mint, tf, key, attempt, mode\]/, "mode toggle never refetches");
  });

  it("persisted proven chart serves labelled stale when the credit check is busy, never when credit says no", async () => {
    const poolAddr = A(1);
    const pool: TokenCheckPool = {
      address: poolAddr, name: "Pool", dex: null, liquidityUsd: 50_000, createdAt: null, volume24hUsd: 10_000,
      buys24h: 20, sells24h: 20, priceChange24hPct: null, poolKind: "simple", bothTokensCoinGeckoListed: false,
      counterpartyMint: SOL, namesCheckedMint: true, counterpartyCoinGeckoListed: false,
    };
    const checkOf = (pools: TokenCheckPool[]) =>
      ({ generatedAt: NOW, sources: { pools: true }, data: { pools } }) as unknown as TokenCheckResponse;
    const map = new Map<string, unknown>();
    const kv = {
      get: async (k: string) => map.get(k) ?? null,
      set: async (k: string, v: unknown) => { map.set(k, v); },
    };
    const rows = [[(NOW - 1_800_000) / 1000, 1, 2, 1, 1.5, 10], [(NOW - 900_000) / 1000, 1.5, 2, 1.4, 1.9, 12]];
    const gecko = {
      get: async (url: string) =>
        url.includes("/pools/multi/")
          ? { status: 200, body: { data: [{ id: `solana_${poolAddr}`, type: "pool", attributes: { address: poolAddr }, relationships: { base_token: { data: { id: `solana_${BONK}`, type: "token" } }, quote_token: { data: { id: `solana_${SOL}`, type: "token" } } } }] } }
          : { status: 200, body: { data: { attributes: { ohlcv_list: rows } } } },
      reserve: async () => 0,
      sleep: async () => {},
    };
    const base = {
      now: () => NOW, kv, isWarm: () => true,
      tokenCheck: { config: { plan: "demo" as const, baseUrl: "https://cg.test/api/v3", headers: {} } },
      gecko,
    };
    const live = await loadSolanaCoinChart(BONK, "15m", { ...base, loadCheck: async () => checkOf([pool]) }, "203.0.113.44");
    assert.equal(live.candles.length, 2);
    assert.equal(live.stale, false);

    // Cold instance, credit check busy (pools source failed): bounded stale.
    clearSolanaCoinChartCache();
    const busyCheck = { generatedAt: NOW, sources: { pools: false }, data: { pools: [] } } as unknown as TokenCheckResponse;
    const stale = await loadSolanaCoinChart(
      BONK, "15m",
      { ...base, now: () => NOW + 30 * 60_000, loadCheck: async () => busyCheck },
      "203.0.113.44",
    );
    assert.equal(stale.candles.length, 2, "persisted candles serve while busy");
    assert.equal(stale.stale, true, "labelled stale, never posing live");
    assert.equal(stale.asOf, NOW);
    assert.ok(stale.retryMs > 0, "client keeps retrying for live");

    // Fresh credit check says the pool is gone: persisted chart must not resurrect.
    clearSolanaCoinChartCache();
    const gone = await loadSolanaCoinChart(
      BONK, "15m",
      { ...base, now: () => NOW + 30 * 60_000, loadCheck: async () => checkOf([]), loadPoolPage2: async () => [] },
      "203.0.113.44",
    );
    assert.equal(gone.candles.length, 0, "no credited pool now means no chart, stale or not");
    assert.equal(gone.unavailable, "no-credited-pool");

    // Past the 6h bound, busy means busy — ancient candles never serve.
    clearSolanaCoinChartCache();
    const ancient = await loadSolanaCoinChart(
      BONK, "15m",
      { ...base, now: () => NOW + 7 * 3_600_000, loadCheck: async () => busyCheck },
      "203.0.113.44",
    );
    assert.equal(ancient.candles.length, 0, "stale bound is 6h");
    assert.ok(ancient.retryMs > 0);
  });
});
