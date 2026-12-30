// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * CoinGecko backup adversarial tests: spoof counterparty, thin pool,
 * stale/outlier price, 429 cooldown, budget denial, CoinGecko-first
 * zero fallback spend, fallback never Looks OK, Birdeye env-only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { base58Encode } from "@/lib/vela/crypto";
import { buildVerdict, creditedPools, totalLiquidity, type TokenCheckData } from "@/lib/vela/token-check";
import {
  parseBirdeyeCandles,
  parseDexScreenerPairs,
  parseJupiterPrice,
  pickFallbackPrice,
} from "@/lib/vela/token-check-fallback";
import {
  loadBirdeyeCandles,
  loadTokenCheckFallback,
  resetFallbackCache,
  type TokenCheckFallback,
} from "@/lib/vela/token-check-fallback.server";
import { CoinGeckoError, loadTokenCheck, resetTokenCheckCache } from "@/lib/vela/token-check.server";
import { upstreamBudgetOps, upstreamOf } from "@/lib/upstream-budget.server";

const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = Date.parse("2026-12-29T12:00:00Z");
const DAY = 86_400_000;

function pair(over: Record<string, unknown> = {}) {
  return {
    chainId: "solana",
    dexId: "raydium",
    pairAddress: A(21),
    baseToken: { address: MINT, name: "Token", symbol: "TOK" },
    quoteToken: { address: SOL, name: "Wrapped SOL", symbol: "SOL" },
    priceUsd: "2.00",
    liquidity: { usd: 2_000_000 },
    volume: { h24: 500_000 },
    txns: { h24: { buys: 1000, sells: 900 } },
    priceChange: { h24: 2 },
    fdv: 20_000_000,
    marketCap: 18_000_000,
    pairCreatedAt: NOW - 400 * DAY,
    info: { imageUrl: "https://example.com/tok.png" },
    ...over,
  };
}

test("DexScreener exact known counterparty credits; spoof USDC symbol never does", () => {
  const spoof = pair({
    pairAddress: A(22),
    quoteToken: { address: A(99), name: "USD Coin", symbol: "USDC" },
    liquidity: { usd: 50_000_000 },
    volume: { h24: 5_000_000 },
  });
  const out = parseDexScreenerPairs([spoof, pair()], MINT, NOW);
  assert.equal(out.pools[0].address, A(21), "credited sorts before bigger spoof");
  assert.deepEqual(creditedPools(out.pools).map((p) => p.address), [A(21)]);
  assert.equal(totalLiquidity(creditedPools(out.pools)), 2_000_000);
  assert.equal(out.priceUsd, 2);
  assert.equal(out.marketCapUsd, 18_000_000);
  const spoofOnly = parseDexScreenerPairs([spoof], MINT, NOW);
  assert.equal(creditedPools(spoofOnly.pools).length, 0);
  assert.equal(spoofOnly.priceUsd, null, "unverified pair sets no price/FDV/MC");
  assert.equal(spoofOnly.marketCapUsd, null);
});

test("DexScreener identity gates: chain, both sides, quote flip, future age, concentrated both-known", () => {
  assert.equal(parseDexScreenerPairs([pair({ chainId: "ethereum" })], MINT, NOW).pools.length, 0);
  assert.equal(parseDexScreenerPairs([pair({ baseToken: { address: A(3), name: "X", symbol: "X" } })], MINT, NOW).pools.length, 0);
  const quoteSide = parseDexScreenerPairs([pair({
    baseToken: { address: USDC, name: "USD Coin", symbol: "USDC" },
    quoteToken: { address: MINT, name: "Token", symbol: "TOK" },
    priceUsd: "1.00",
  })], MINT, NOW);
  assert.equal(quoteSide.pools[0].buys24h, 900, "buys/sells flip when we are quote");
  assert.equal(quoteSide.pools[0].priceChange24hPct, null);
  assert.equal(quoteSide.priceUsd, null, "base price is USDC's, not ours");
  assert.equal(parseDexScreenerPairs([pair({ pairCreatedAt: NOW + DAY })], MINT, NOW).pools[0].createdAt, null);
  const conc = parseDexScreenerPairs([pair({ dexId: "orca", liquidity: { usd: 5_000_000 } })], MINT, NOW);
  assert.equal(creditedPools(conc.pools).length, 0, "concentrated >=100K, checked mint not known: not credited");
  const concKnown = parseDexScreenerPairs([pair({
    dexId: "orca",
    baseToken: { address: USDC, name: "USD Coin", symbol: "USDC" },
    quoteToken: { address: SOL, name: "Wrapped SOL", symbol: "SOL" },
  })], USDC, NOW);
  assert.equal(creditedPools(concKnown.pools).length, 1, "both exact known mints may credit concentrated");
});

test("thin fallback pool warns; fallback data alone never Looks OK", () => {
  const dex = parseDexScreenerPairs([pair({ liquidity: { usd: 4_200 }, volume: { h24: 900 }, pairCreatedAt: NOW - 2 * DAY })], MINT, NOW);
  const d: TokenCheckData = {
    address: MINT, name: "Token", symbol: "TOK", imageUrl: null, coingeckoCoinId: null,
    priceUsd: dex.priceUsd, fdvUsd: dex.fdvUsd, marketCapUsd: dex.marketCapUsd, gtScore: null,
    mintAuthority: "no", freezeAuthority: "no", isHoneypot: null,
    mintCheck: { program: "spl-token", extensions: [], risks: [], unchecked: [] },
    holderCount: null, top10Pct: null, top10Source: null, topHolders: null,
    pools: dex.pools, trades: null, marketSource: "dexscreener",
  };
  const v = buildVerdict(d, NOW);
  assert.equal(v.level, "high");
  assert.match(v.reasons.map((r) => r.detail).join(" "), /DexScreener reports/);
  const deep = buildVerdict({ ...d, pools: parseDexScreenerPairs([pair()], MINT, NOW).pools }, NOW);
  assert.equal(deep.level, "careful", "missing honeypot/holders blocks Looks OK on backup");
  assert.match(deep.reasons.map((r) => r.title).join(" "), /Missing core data/);
});

test("Jupiter price: omitted/zero-liquidity unknown, outlier loses to credited pool price", () => {
  assert.equal(parseJupiterPrice({}, MINT), null);
  assert.equal(parseJupiterPrice({ [MINT]: { usdPrice: 2, liquidity: 0 } }, MINT), null);
  assert.equal(parseJupiterPrice({ [A(5)]: { usdPrice: 2, liquidity: 10 } }, MINT), null, "exact mint only");
  assert.equal(parseJupiterPrice({ [MINT]: { usdPrice: "2.5", liquidity: 100 } }, MINT), 2.5);
  assert.deepEqual(pickFallbackPrice(100, 2), { priceUsd: 2, source: "dexscreener" }, "stale/outlier Jupiter rejected");
  assert.deepEqual(pickFallbackPrice(2.1, 2), { priceUsd: 2.1, source: "jupiter" });
  assert.deepEqual(pickFallbackPrice(null, null), { priceUsd: null, source: null });
});

test("Birdeye candles: future/duplicate/incoherent drop, oldest first", () => {
  const body = { data: { items: [
    { unixTime: NOW / 1000 - 3600, o: 2, h: 3, l: 1, c: 2.5, v: 10 },
    { unixTime: NOW / 1000 - 7200, o: 1, h: 2, l: 0.5, c: 2, v: 5 },
    { unixTime: NOW / 1000 + 7200, o: 9, h: 9, l: 9, c: 9, v: 1 },
    { unixTime: NOW / 1000 - 3600, o: 2, h: 1, l: 3, c: 2, v: 1 },
  ] } };
  const candles = parseBirdeyeCandles(body, 96, NOW);
  assert.equal(candles.length, 2);
  assert.ok(candles[0].t < candles[1].t);
});

test("budgets: DexScreener/Birdeye hosts and self-caps", () => {
  assert.equal(upstreamOf("https://api.dexscreener.com/tokens/v1/solana/x"), "dexscreener");
  assert.equal(upstreamOf("https://public-api.birdeye.so/defi/ohlcv"), "birdeye");
  assert.equal(upstreamOf("https://api.dexscreener.com.evil.example/"), null);
  assert.equal(upstreamBudgetOps("dexscreener")[0].limit, 60);
  assert.equal(upstreamBudgetOps("birdeye")[2].limit, 800, "CU/day cap");
});

test("fallback loader: 429 cools down with no retry, budget denial never fetches, cache serves", async () => {
  resetFallbackCache();
  let calls = 0;
  const deps = {
    now: () => NOW,
    spend: async () => true,
    fetchJson: async (url: string) => {
      calls += 1;
      if (url.includes("dexscreener")) throw Object.assign(new Error("429"), { status: 429 });
      return { [MINT]: { usdPrice: 2, liquidity: 1000 } };
    },
  };
  const first = await loadTokenCheckFallback(MINT, deps);
  assert.equal(first.dexscreener, false);
  assert.equal(first.priceUsd, 2);
  const callsAfterFirst = calls;
  await loadTokenCheckFallback(MINT, deps);
  assert.equal(calls, callsAfterFirst + 1, "DexScreener cooled down; only Jupiter re-asked");
  resetFallbackCache();
  let fetched = false;
  const denied = await loadTokenCheckFallback(MINT, {
    now: () => NOW, spend: async () => false,
    fetchJson: async () => { fetched = true; return []; },
  });
  assert.equal(fetched, false);
  assert.equal(denied.dexscreener, false);
  assert.equal(denied.priceUsd, null);
  resetFallbackCache();
  let dexCalls = 0;
  const okDeps = {
    now: () => NOW, spend: async () => true,
    fetchJson: async (url: string) => url.includes("dexscreener") ? (dexCalls += 1, [pair()]) : {},
  };
  await loadTokenCheckFallback(MINT, okDeps);
  await loadTokenCheckFallback(MINT, okDeps);
  assert.equal(dexCalls, 1, "60s cache");
  resetFallbackCache();
});

test("Birdeye is env-only: no key no call, key spends CU budget", async () => {
  resetFallbackCache();
  let calls = 0;
  const noKey = await loadBirdeyeCandles(MINT, "1H", 96, {
    now: () => NOW, readEnv: () => undefined, spend: async () => true,
    fetchJson: async () => { calls += 1; return {}; },
  });
  assert.equal(noKey, null);
  assert.equal(calls, 0);
  let spent = 0;
  const withKey = await loadBirdeyeCandles(MINT, "1H", 96, {
    now: () => NOW,
    readEnv: (k) => (k === "BIRDEYE_API_KEY" ? "test-key" : undefined),
    spend: async (_u, n) => { spent = n; return true; },
    fetchJson: async (_u, headers) => {
      assert.equal(headers["X-API-KEY"], "test-key");
      assert.equal(headers["x-chain"], "solana");
      return { data: { items: [{ unixTime: NOW / 1000 - 3600, o: 1, h: 2, l: 0.5, c: 1.5, v: 3 }] } };
    },
  });
  assert.equal(withKey?.length, 1);
  assert.equal(spent, 25);
  resetFallbackCache();
});

const mintRpc = async () => ({
  result: { value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: { mintAuthority: null, freezeAuthority: null } } } } },
});
const fallbackValue = (): TokenCheckFallback => {
  const dex = parseDexScreenerPairs([pair()], MINT, NOW);
  return { ...dex, priceSource: "jupiter", dexscreener: true, jupiter: true };
};

test("CoinGecko first: info+pools answer spends zero fallback", async () => {
  resetTokenCheckCache();
  let fallbackCalls = 0;
  const cg = async (url: string) => {
    if (url.includes("/info")) return { data: { attributes: { name: "Token", symbol: "TOK", is_honeypot: false, holders: { count: 50000, distribution_percentage: { top_10: 25 } }, gt_score: 80 } } };
    if (url.includes("/pools?")) return { data: [], included: [] };
    throw new CoinGeckoError(404, "no trades");
  };
  const out = await loadTokenCheck(MINT, {
    fetchJson: cg, mintRpc, snapshotKv: null, now: () => NOW,
    fallback: async () => { fallbackCalls += 1; return fallbackValue(); },
  });
  assert.equal(fallbackCalls, 0);
  assert.equal(out.data.marketSource, "coingecko");
  assert.deepEqual(out.attributions?.map((a) => a.text), ["Data provided by CoinGecko"]);
  resetTokenCheckCache();
});

test("CoinGecko outage: DexScreener+Jupiter backup answers, unknown stays unknown", async () => {
  resetTokenCheckCache();
  const out = await loadTokenCheck(MINT, {
    fetchJson: async () => { throw new CoinGeckoError(429, "rate limited"); },
    mintRpc, snapshotKv: null, now: () => NOW,
    fallback: async () => fallbackValue(),
  });
  assert.equal(out.data.marketSource, "dexscreener");
  assert.equal(out.sources.dexscreener, true);
  assert.equal(out.sources.jupiter, true);
  assert.equal(out.data.isHoneypot, null);
  assert.equal(out.data.top10Pct, null);
  assert.equal(out.verdict.level, "careful", "never Looks OK on backup alone");
  assert.deepEqual(out.attributions?.map((a) => a.text), ["Pool data provided by DexScreener", "Price provided by Jupiter"]);
  resetTokenCheckCache();
  await assert.rejects(
    loadTokenCheck(MINT, {
      fetchJson: async () => { throw new CoinGeckoError(503, "down"); },
      mintRpc, snapshotKv: null, now: () => NOW, fallback: null,
    }),
    /COINGECKO_UNAVAILABLE/,
    "backup disabled keeps honest unavailable",
  );
  resetTokenCheckCache();
});
