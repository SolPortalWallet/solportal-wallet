// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Remove Base + ETH/BTC Home graphs (Joe, 2026-12-22): Base has no point —
 * its native coin is ETH, so it duplicated the ETH row. Other ecosystems are
 * exactly ETH (Ethereum), BNB (BNB Chain), BTC (Bitcoin), GRAM (TON),
 * mainnet and Practice, lists and buy paths and the server gate alike.
 * ETH/BTC Home rows get real sparkline series like BNB/GRAM: pinned wrapped
 * contract, proven pool side, honest blank when the data is not real.
 * A held Base balance is hidden, not moved: derivation/keys untouched, the
 * same EVM address still holds it for recovery-phrase import elsewhere.
 * Old Base swap records keep their honest history label, never "ETH on TON".
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BIG_XCHAIN_IDS,
  XCHAIN_CHAIN_IDS,
  XCHAIN_TARGET_IDS,
  bigXchainDestination,
  isBigXchainId,
  matchOtherChainCoins,
  parseXchainTarget,
  parseXchainToId,
  resolveXchainTo,
  targetLabel,
  targetsOnChain,
} from "./xchain-targets.ts";
import { MAINNET_OTHER_CHAINS, otherChainHomeNote } from "./mainnet-portfolio.ts";
import { ALL_NETWORK_PARTS, PINNED_NETWORKS, mergeNetworks } from "./market-networks.ts";
import { isBigWatchItem } from "./market-coins.ts";
import { PRACTICE_CHAIN_ROWS, practiceChainHomeRows, practiceChainUsd, sanitizePracticeChainHoldings } from "./xchain-practice.ts";
import { BALANCE_CHAINS } from "./chain-balance.server.ts";
import { isNativeSparkId, NATIVE_SPARK_IDS } from "./sparklines.ts";
import { clearSolSparkCache, loadNativeEvmSparkline, NATIVE_EVM_SPARK_SOURCES, type SolSparkDeps } from "./sparklines.server.ts";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, setLedger } from "./xchain.server.ts";
import { clearXchainCaches, handleQuote, handleSwap } from "./xchain-handlers.server.ts";

describe("Base removed, big four remain", () => {
  it("the big set is exactly ETH/BNB/BTC/GRAM (GRAM under both ids)", () => {
    assert.deepEqual([...BIG_XCHAIN_IDS].sort(), ["bsc.bnb", "btc.btc", "eth.eth", "ton.gram", "ton.ton"]);
    assert.equal(isBigXchainId("base.eth"), false);
    assert.ok(!(XCHAIN_TARGET_IDS as readonly string[]).includes("base.eth"));
    assert.ok(!(XCHAIN_CHAIN_IDS as readonly string[]).includes("base"));
  });

  it("server gate refuses every Base destination before any order; big four + ton.usdt unchanged", () => {
    assert.equal(parseXchainToId("base.eth"), null);
    assert.equal(parseXchainToId("base.usdc"), null);
    assert.equal(parseXchainTarget("base.eth"), null);
    const list = new Set(["base.eth", "eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "ton.usdt", "eth.usdc", "eth.usdt"]);
    assert.equal(resolveXchainTo("base.eth", list), null, "even when Instaswap lists it");
    assert.equal(resolveXchainTo("base.eth", null), null);
    for (const id of ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "eth.usdc", "eth.usdt"]) assert.equal(resolveXchainTo(id, list), id);
    assert.equal(resolveXchainTo("ton.usdt", list), "ton.usdt", "Telegram exception unchanged");
    assert.equal(resolveXchainTo("ton.usdt", null), "ton.usdt");
  });

  it("search, chips and stale hand-overs never offer Base", () => {
    assert.deepEqual(matchOtherChainCoins("base"), []);
    assert.deepEqual(matchOtherChainCoins("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    assert.deepEqual(targetsOnChain("eth").map((t) => t.id), ["eth.eth", "eth.usdc", "eth.usdt"]);
    // A stale Base hand-over canonicalises to Ethereum ETH, never a Base quote.
    assert.equal(
      bigXchainDestination({ id: "base.eth", chain: "base" as never, symbol: "ETH", name: "Ether on Base", native: true }).id,
      "eth.eth",
    );
  });

  it("Home rows, Market networks and balance chains have no Base", () => {
    assert.deepEqual(MAINNET_OTHER_CHAINS.map((c) => c.chain), ["eth", "bsc", "btc", "ton"]);
    assert.ok(!PINNED_NETWORKS.some((n) => n.id === "base"));
    assert.ok(!(ALL_NETWORK_PARTS as readonly string[]).includes("base"));
    assert.ok(!mergeNetworks([{ id: "base", name: "Base" }]).some((n) => n.id === "base"), "catalog cannot re-add the tab");
    assert.ok(!(BALANCE_CHAINS as readonly string[]).includes("base"));
    assert.match(
      otherChainHomeNote({ status: "locked", loading: false, amounts: {} as never }) ?? "",
      /ETH, BNB, BTC and GRAM/,
    );
  });

  it("watchlist and Practice Base holdings no longer list or count", () => {
    const item = { symbol: "ETH", name: "Ether on Base", decimals: 18, image: null, addedAt: 1 };
    assert.equal(
      isBigWatchItem({ ...item, mint: "base:native", network: "base", xchain: { id: "base.eth", chain: "base" as never, symbol: "ETH", name: "Ether on Base", native: true } }),
      false,
    );
    assert.deepEqual(PRACTICE_CHAIN_ROWS.map((r) => r.targetId), ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram"]);
    const holdings = {
      "base.eth": { targetId: "base.eth", chain: "base" as never, symbol: "ETH", name: "Ether on Base", amount: 1, usd: 3000 },
      "eth.eth": { targetId: "eth.eth", chain: "eth" as const, symbol: "ETH", name: "Ethereum", amount: 1, usd: 3000 },
    };
    assert.deepEqual(practiceChainHomeRows(holdings).map((r) => r.targetId), ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "eth.usdt", "bsc.usdc", "bsc.usdt"], "Base never lists; big four + pinned registry stables always do");
    assert.equal(practiceChainUsd(holdings), 3000);
    assert.deepEqual(Object.keys(sanitizePracticeChainHoldings(holdings)), ["eth.eth"], "persisted Base practice holding drops on load");
  });

  it("old Base swap records keep an honest history label", () => {
    assert.equal(targetLabel("base.eth"), "ETH on Base");
  });
});

describe("ETH/BTC Home graphs", () => {
  it("exact native spark ids, pinned wrapped contracts on Ethereum", () => {
    assert.deepEqual([...NATIVE_SPARK_IDS], ["native-eth", "native-bnb", "native-btc", "native-gram"]);
    for (const id of NATIVE_SPARK_IDS) assert.equal(isNativeSparkId(id), true);
    assert.equal(isNativeSparkId("native-base"), false);
    assert.equal(NATIVE_EVM_SPARK_SOURCES["native-eth"].address, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
    assert.equal(NATIVE_EVM_SPARK_SOURCES["native-eth"].network, "eth");
    assert.equal(NATIVE_EVM_SPARK_SOURCES["native-btc"].address, "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599");
    assert.equal(NATIVE_EVM_SPARK_SOURCES["native-btc"].network, "eth");
    assert.equal(NATIVE_EVM_SPARK_SOURCES["native-bnb"].network, "bsc");
  });

  it("Home rows carry no graph ids (Joe 2026-12-22: remove Home graphs only; coin pages keep charts)", () => {
    const mainnet = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    const practice = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(mainnet, /native-eth|native-btc|sparkId/);
    assert.doesNotMatch(practice, /native-eth|native-btc|sparkId|Sparkline/);
  });
});

describe("server gate at the handlers (pre-order)", () => {
  const env = { INSTASWAP_AFFILIATE_ID: "TESTAFF", INSTASWAP_UPSTREAM_PER_MIN: "1000" };
  const QUOTE = {
    estimatedOut: "0.01", estimatedOutUsd: "30", depositAmount: "0.5", depositAmountUsd: "30.1",
    etaSeconds: 300,
    feeBreakdown: [
      { type: "network", asset: "ETH", amountUsd: "0.05" },
      { type: "instaswap", asset: "SOL", amountUsd: "0.13" },
      { type: "affiliate", asset: "SOL", amountUsd: "0.13" },
    ],
  };
  const post = (path: string, body: unknown, ip: string) =>
    new Request(`https://app.solportalwallet.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    });
  beforeEach(() => {
    setRateStore(new MemoryRateStore());
    setLedger(new MemoryLedger());
    clearXchainCaches();
  });
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  it("quote and swap to Base refuse 400 bad_target with zero upstream calls", async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      return new Response(JSON.stringify(QUOTE), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const q = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to: "base.eth" }, "198.51.100.201"), { fetch: f, env });
    assert.equal(q.status, 400);
    assert.equal((await q.json()).reason, "bad_target");
    const sw = await handleSwap(
      post("/api/xchain/swap", {
        amount: "0.5", to: "base.eth",
        recipientAddress: "0x9858EfFD232B4033E47d90003D41EC34EcaEda94",
        refundAddress: "11111111111111111111111111111111", expectedOut: 0.01,
      }, "198.51.100.202"),
      { fetch: f, env },
    );
    assert.equal(sw.status, 400);
    assert.equal((await sw.json()).reason, "bad_target");
    assert.equal(calls, 0, "no quote, no Instaswap order");
  });

  it("big four quotes still pass the gate; ton.usdt behavior unchanged", async () => {
    const seen: string[] = [];
    const f = (async (_url: string, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)).to);
      return new Response(JSON.stringify(QUOTE), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    for (const [i, to] of ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "ton.usdt"].entries()) {
      clearXchainCaches();
      const res = await handleQuote(post("/api/xchain/quote", { amount: "0.5", to }, `198.51.100.${210 + i}`), { fetch: f, env, now: 100 + i });
      assert.equal(res.status, 200, to);
    }
    assert.deepEqual(seen, ["eth.eth", "bsc.bnb", "btc.btc", "ton.gram", "ton.usdt"]);
  });
});

describe("ETH/BTC spark loader (pinned contract, proven side)", () => {
  const H = 3_600_000;
  const NOW = 2000 * H;
  const poolsBody = (network: string, address: string, side: "base" | "quote" = "quote") => ({
    data: [{ attributes: { address: address.toLowerCase() }, relationships: { top_pools: { data: [{ id: `${network}_PoolA` }] } } }],
    included: [{
      id: `${network}_PoolA`, type: "pool", attributes: { address: "PoolA" },
      relationships: side === "quote"
        ? { base_token: { data: { id: `${network}_0xusdt` } }, quote_token: { data: { id: `${network}_${address.toLowerCase()}` } } }
        : { base_token: { data: { id: `${network}_${address.toLowerCase()}` } }, quote_token: { data: { id: `${network}_0xusdt` } } },
    }],
  });
  const candles = (hours = 24) => ({
    data: { attributes: { ohlcv_list: Array.from({ length: hours }, (_, i) => [(NOW - (hours - i) * H) / 1000, 1, 1, 1, 3000 + i, 5]) } },
  });
  const deps = (get: SolSparkDeps["get"], extra: Partial<SolSparkDeps> = {}): SolSparkDeps => ({
    get, now: () => NOW, store: null, reserve: async () => 0, sleep: async () => {}, ...extra,
  });

  it("ETH draws WETH's own side on Ethereum, then caches; BTC draws WBTC's", async () => {
    clearSolSparkCache();
    const urls: string[] = [];
    const eth = NATIVE_EVM_SPARK_SOURCES["native-eth"];
    const d = deps(async (url) => {
      urls.push(url);
      return { status: 200, body: url.includes("tokens/multi") ? poolsBody("eth", eth.address) : candles() };
    });
    const r = await loadNativeEvmSparkline("native-eth", d);
    assert.ok(r.points.length >= 12);
    assert.ok(urls[0]!.includes(`/networks/eth/tokens/multi/${encodeURIComponent(eth.address)}?include=top_pools`));
    assert.ok(urls[1]!.includes("/networks/eth/pools/PoolA/ohlcv/minute?aggregate=15&limit=96&currency=usd&token=quote"));
    const again = await loadNativeEvmSparkline("native-eth", d);
    assert.deepEqual(again.points, r.points);
    assert.equal(urls.length, 2, "cache hit: no new upstream spend");

    clearSolSparkCache();
    const btc = NATIVE_EVM_SPARK_SOURCES["native-btc"];
    const urls2: string[] = [];
    const d2 = deps(async (url) => {
      urls2.push(url);
      return { status: 200, body: url.includes("tokens/multi") ? poolsBody("eth", btc.address, "base") : candles() };
    });
    const r2 = await loadNativeEvmSparkline("native-btc", d2);
    assert.ok(r2.points.length >= 12);
    assert.ok(urls2[0]!.includes(encodeURIComponent(btc.address)));
    assert.ok(urls2[1]!.includes("token=base"), "proven base side, never the other coin");
  });

  it("sparse/malformed/unproven ETH data blanks; budget denial retries, never fakes", async () => {
    const eth = NATIVE_EVM_SPARK_SOURCES["native-eth"];
    clearSolSparkCache();
    const sparse = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody("eth", eth.address) : candles(4) }));
    assert.deepEqual(await loadNativeEvmSparkline("native-eth", sparse), { points: [], retryMs: 0 });
    clearSolSparkCache();
    const junk = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? poolsBody("eth", eth.address) : { data: { attributes: { ohlcv_list: [["x", 0, 0, 0, -1, 0]] } } } }));
    assert.deepEqual(await loadNativeEvmSparkline("native-eth", junk), { points: [], retryMs: 0 });
    clearSolSparkCache();
    const body = poolsBody("eth", eth.address);
    (body.included[0]!.relationships as Record<string, unknown>).quote_token = { data: { id: "eth_0xother" } };
    const unproven = deps(async (url) => ({ status: 200, body: url.includes("tokens/multi") ? body : candles() }));
    assert.deepEqual(await loadNativeEvmSparkline("native-eth", unproven), { points: [], retryMs: 0 });
    clearSolSparkCache();
    const denied = deps(async () => ({ status: 200, body: poolsBody("eth", eth.address) }), { reserve: async () => 9_000 });
    assert.deepEqual(await loadNativeEvmSparkline("native-eth", denied), { points: [], retryMs: 9_000 });
  });
});
