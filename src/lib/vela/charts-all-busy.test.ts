// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Charts all busy (Joe, 2026-12-22): fresh Trending coins sat on
 * "Chart busy" forever. Guards: client keeps retrying while the sheet is
 * open (honouring retryMs, countdown + Try again), the proven pool
 * persists right after confirmation so the next open skips discovery,
 * and Gecko-busy blanks serve bounded labelled stale — never over a
 * fresh credit refusal. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import { base58Encode } from "./crypto.ts";
import { solanaChartRetryDelay } from "./solana-coin-sheet.ts";
import { clearSolanaCoinChartCache, loadSolanaCoinChart } from "./solana-coin-chart.server.ts";
import { clearSolSparkCache } from "./sparklines.server.ts";
import type { TokenCheckPool, TokenCheckResponse } from "./token-check.ts";

const NOW = Date.parse("2026-12-22T20:15:00Z");
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOL = "So11111111111111111111111111111111111111112";
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const poolOf = (addr: string): TokenCheckPool => ({
  address: addr, name: "Pool", dex: null, liquidityUsd: 50_000, createdAt: null, volume24hUsd: 10_000,
  buys24h: 20, sells24h: 20, priceChange24hPct: null, poolKind: "simple", bothTokensCoinGeckoListed: false,
  counterpartyMint: SOL, namesCheckedMint: true, counterpartyCoinGeckoListed: false,
});
const checkOf = (pools: TokenCheckPool[]) =>
  ({ generatedAt: NOW, sources: { pools: true }, data: { pools } }) as unknown as TokenCheckResponse;
const multiBody = (addr: string) => ({
  data: [{ id: `solana_${addr}`, type: "pool", attributes: { address: addr }, relationships: { base_token: { data: { id: `solana_${BONK}`, type: "token" } }, quote_token: { data: { id: `solana_${SOL}`, type: "token" } } } }],
});
const rows = [[(NOW - 1_800_000) / 1000, 1, 2, 1, 1.5, 10], [(NOW - 900_000) / 1000, 1.5, 2, 1.4, 1.9, 12]];
function harness() {
  const map = new Map<string, unknown>();
  const kv = { get: async (k: string) => map.get(k) ?? null, set: async (k: string, v: unknown) => { map.set(k, v); } };
  const base = {
    now: () => NOW, kv, isWarm: () => true,
    tokenCheck: { config: { plan: "demo" as const, baseUrl: "https://cg.test/api/v3", headers: {} } },
  };
  return { map, kv, base };
}

describe("charts all busy", () => {
  beforeEach(() => { clearSolanaCoinChartCache(); clearSolSparkCache(); });

  it("client keeps retrying while open, honouring retryMs, never on definitive", () => {
    assert.equal(solanaChartRetryDelay(56_865, 3), 56_865, "4th retry still honours the server wait");
    assert.ok(solanaChartRetryDelay(1_000, 10)! >= 30_000, "backoff keeps pacing, no storm");
    assert.ok(solanaChartRetryDelay(1_000, 100)! <= 5 * 60_000, "bounded");
    assert.equal(solanaChartRetryDelay(0, 10), null, "definitive never retried");
    const sheet = readFileSync(new URL("../../components/vela/solana-coin-sheet.tsx", import.meta.url), "utf8");
    assert.match(sheet, /retrying in/, "countdown shown, not a silent minute");
    assert.match(sheet, /chart\.status === "busy"[\s\S]{0,400}Try again/, "Try again offered while busy");
    assert.match(sheet, /lastStale = null;[\s\S]{0,200}status: "unavailable"/, "definitive answer drops stale");
    assert.match(sheet, /6 \* 60 \* 60_000/, "client enforces the 6h stale bound");
  });

  it("proven pool persists right after confirmation, even when candles are busy", async () => {
    const { map, base } = harness();
    const addr = A(1);
    let multiCalls = 0;
    let ohlcvBusy = true;
    const gecko = {
      get: async (url: string) => {
        if (url.includes("/pools/multi/")) { multiCalls++; return { status: 200, body: multiBody(addr) }; }
        return ohlcvBusy ? { status: 503, body: null } : { status: 200, body: { data: { attributes: { ohlcv_list: rows } } } };
      },
      reserve: async () => 0, sleep: async () => {},
    };
    const deps = { ...base, gecko, loadCheck: async () => checkOf([poolOf(addr)]) };
    const first = await loadSolanaCoinChart(BONK, "15m", deps, "203.0.113.50");
    assert.equal(first.candles.length, 0);
    assert.ok(first.retryMs > 0, "busy, not settled");
    assert.ok(map.has(`solchart:sel:v1:${BONK}`), "selection persisted before candles exist");
    // Cold instance, budget back: discovery skipped, one OHLCV call draws.
    clearSolanaCoinChartCache(); clearSolSparkCache();
    ohlcvBusy = false;
    const second = await loadSolanaCoinChart(BONK, "15m", deps, "203.0.113.50");
    assert.equal(second.candles.length, 2);
    assert.equal(multiCalls, 1, "no second pools/multi spend");
  });

  it("Gecko-busy confirmation serves bounded labelled stale; fresh credit change refuses", async () => {
    const { base } = harness();
    const addr = A(1);
    let multiBusy = false;
    const gecko = {
      get: async (url: string) =>
        url.includes("/pools/multi/")
          ? multiBusy ? { status: 503, body: null } : { status: 200, body: multiBody(addr) }
          : { status: 200, body: { data: { attributes: { ohlcv_list: rows } } } },
      reserve: async () => 0, sleep: async () => {},
    };
    const live = await loadSolanaCoinChart(BONK, "15m", { ...base, gecko, loadCheck: async () => checkOf([poolOf(addr)]) }, "203.0.113.51");
    assert.equal(live.candles.length, 2);
    // Past the 1h selection-reuse window, inside the 6h stale bound:
    // confirmation is Gecko-busy, credited set still names the pool.
    clearSolanaCoinChartCache(); clearSolSparkCache();
    multiBusy = true;
    const later = { ...base, now: () => NOW + 61 * 60_000, gecko };
    const stale = await loadSolanaCoinChart(BONK, "15m", { ...later, loadCheck: async () => checkOf([poolOf(addr)]) }, "203.0.113.51");
    assert.equal(stale.candles.length, 2, "labelled stale instead of busy blank");
    assert.equal(stale.stale, true);
    assert.ok(stale.retryMs > 0);
    // Fresh credit now names a different pool: old stale must not resurrect.
    clearSolanaCoinChartCache(); clearSolSparkCache();
    const other = A(2);
    const refused = await loadSolanaCoinChart(BONK, "15m", { ...later, loadCheck: async () => checkOf([poolOf(other)]) }, "203.0.113.51");
    assert.equal(refused.candles.length, 0, "pool that lost credit never serves stale");
    assert.ok(refused.retryMs > 0);
  });

  it("page-2 busy: crowded-out pool may serve stale, present-but-excluded may not", async () => {
    const { base } = harness();
    const addr = A(1);
    const gecko = {
      get: async (url: string) =>
        url.includes("/pools/multi/") ? { status: 200, body: multiBody(addr) } : { status: 200, body: { data: { attributes: { ohlcv_list: rows } } } },
      reserve: async () => 0, sleep: async () => {},
    };
    const live = await loadSolanaCoinChart(BONK, "15m", { ...base, gecko, loadCheck: async () => checkOf([poolOf(addr)]) }, "203.0.113.52");
    assert.equal(live.candles.length, 2);
    const page2Busy = async () => { throw new Error("busy"); };
    // Crowded out: page 1 shows other pools only, page 2 busy -> stale.
    clearSolanaCoinChartCache(); clearSolSparkCache();
    const crowded = await loadSolanaCoinChart(BONK, "15m",
      { ...base, gecko, loadCheck: async () => checkOf([]), loadPoolPage2: page2Busy }, "203.0.113.52");
    assert.equal(crowded.candles.length, 2, "crowded-out proven pool serves labelled stale");
    assert.equal(crowded.stale, true);
    // Present but excluded on fresh page 1 (counterparty is the mint itself):
    clearSolanaCoinChartCache(); clearSolSparkCache();
    const excludedPool = { ...poolOf(addr), counterpartyMint: BONK };
    const excluded = await loadSolanaCoinChart(BONK, "15m",
      { ...base, gecko, loadCheck: async () => checkOf([excludedPool]), loadPoolPage2: page2Busy }, "203.0.113.52");
    assert.equal(excluded.candles.length, 0, "present-but-excluded pool never resurrects");
    assert.ok(excluded.retryMs > 0);
  });
});
