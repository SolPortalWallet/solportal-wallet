// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { getRateStore, type RateConsume, type RateStore } from "../rate-store.ts";
import { limitPerIp, resetPublicReadLimit } from "../api-guard.server.ts";
import { base58Encode } from "./crypto.ts";
import {
  CHART_CANDLE_RETENTION_MS,
  CHART_FUTURE_ALLOWANCE_MS,
  CHART_REFUSAL_TTL_MS,
  CREDITED_SNAPSHOT_TTL_MS,
  CHART_STALE_MAX_MS,
  confirmCreditedPools,
  creditedSnapshotOf,
  parseSolanaCoinCandles,
  rankConfirmedPools,
  reuseSelection,
  selectionOf,
} from "./solana-coin-chart.ts";
import { clearSolanaCoinChartCache, handleSolanaCoinChart, loadSolanaCoinChart, type SolanaCoinChartDeps } from "./solana-coin-chart.server.ts";
import { clearSolSparkCache } from "./sparklines.server.ts";
import type { TokenCheckPool, TokenCheckResponse } from "./token-check.ts";
import { guardTokenCheckBudget } from "./token-check-api.server.ts";
import { CoinGeckoError, loadTokenCheck, resetTokenCheckCache } from "./token-check.server.ts";

// Gate addresses and shapes, 2026-12-16. No live upstream is ever called.
const A = (n: number) => base58Encode(new Uint8Array(32).fill(n));
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const COPYCAT = "BonkUg9t46HnxF4erZzmnB4Ae6oEcDS4V66zqUoUhwWY";
const SPOOF = "7Bqxw8DRkHJc1iGcxbXJFqH9NPtJABetRSFQJsPEYaJp";
const NOW = Date.parse("2026-12-16T17:00:00Z");
const IP = "203.0.113.44";

const pool = (address: string, patch: Partial<TokenCheckPool> = {}): TokenCheckPool => ({
  address, name: "Pool", dex: null, liquidityUsd: 50_000, createdAt: null, volume24hUsd: 10_000,
  buys24h: 20, sells24h: 20, priceChange24hPct: null, poolKind: "simple", bothTokensCoinGeckoListed: false,
  counterpartyMint: SOL, namesCheckedMint: true, counterpartyCoinGeckoListed: false, ...patch,
});
const checkOf = (pools: TokenCheckPool[], generatedAt = NOW, poolsOk = true) =>
  ({ generatedAt, sources: { pools: poolsOk }, data: { pools } }) as unknown as TokenCheckResponse;
const gRow = (address: string, base: string, quote: string, patch: Record<string, unknown> = {}) => ({
  id: `solana_${address}`, type: "pool", attributes: { address },
  relationships: { base_token: { data: { id: `solana_${base}`, type: "token" } }, quote_token: { data: { id: `solana_${quote}`, type: "token" } } },
  ...patch,
});
const multi = (rows: unknown[], included?: unknown[]) => ({ data: rows, ...(included ? { included } : {}) });
const ohlcv = (rows: unknown[]) => ({ data: { attributes: { ohlcv_list: rows } } });
const realRows = [[(NOW - 1_800_000) / 1000, 1, 2, 1, 1.5, 10], [(NOW - 900_000) / 1000, 1.5, 2, 1.4, 1.9, 12]];

function fakeKv() {
  const map = new Map<string, unknown>();
  const sets: Array<{ key: string; ttlMs: number }> = [];
  return {
    map, sets,
    kv: {
      get: async (k: string) => map.get(k) ?? null,
      set: async (k: string, v: unknown, ttlMs: number) => { map.set(k, v); sets.push({ key: k, ttlMs }); },
    },
  };
}
function recordingStore() {
  const ops: RateConsume[] = [];
  const store: RateStore = {
    backend: "memory",
    consume: async (_now, given) => { ops.push(...given); return { ok: true, remaining: 1, retryAfterSec: 0 }; },
    peek: async () => ({ ok: true, remaining: 1, retryAfterSec: 0 }),
    reset: () => {},
  };
  return { ops, store };
}
type Get = (url: string) => Promise<{ status: number; body: unknown; retryAfter?: string | null }>;
function harness(get: Get, patch: Partial<SolanaCoinChartDeps> = {}) {
  const calls: string[] = [];
  let reserves = 0;
  const deps: SolanaCoinChartDeps = {
    now: () => NOW,
    kv: null,
    isWarm: () => true,
    tokenCheck: { config: { plan: "demo", baseUrl: "https://cg.test/api/v3", headers: {} } },
    gecko: {
      get: async (url) => { calls.push(url); return get(url); },
      reserve: async () => { reserves += 1; return 0; },
      sleep: async () => {},
    },
    ...patch,
  };
  return { calls, deps, reserves: () => reserves };
}
const serving = (rows: unknown[], candles: (url: string) => unknown[] = () => realRows): Get => async (url) =>
  url.includes("/pools/multi/") ? { status: 200, body: multi(rows) } : { status: 200, body: ohlcv(candles(url)) };

describe("solana coin chart: Token Check proposes, Gecko only confirms", () => {
  beforeEach(() => { clearSolanaCoinChartCache(); clearSolSparkCache(); resetPublicReadLimit(); });

  it("confirmation subtracts only: unrequested, wrong counterparty, both/neither, duplicate, suffix, mismatched included", () => {
    const credited = [A(1), A(2), A(3), A(4), A(5), A(6), A(7), A(8)].map((a) => pool(a));
    const suffix = gRow(A(6), BONK, SOL);
    (suffix.relationships.base_token.data as { id: string }).id = `solana_${BONK}_evil`;
    const body = multi(
      [
        gRow(A(1), BONK, SOL), // the one good row
        gRow(A(99), BONK, SOL), // Gecko adds an unrequested pool
        gRow(A(2), BONK, JUP), // wrong counterparty
        gRow(A(3), BONK, BONK), // both sides
        gRow(A(4), JUP, SOL), // neither side
        gRow(A(5), BONK, SOL), gRow(A(5), BONK, SOL), // duplicate poisons
        suffix,
        gRow(A(7), BONK, SOL, { id: `solana_${A(8)}` }), // id is not this pool
        gRow(A(8), BONK, USDC), // included USDC row below disagrees with its id, and counterparty is wrong anyway
      ],
      [
        { id: `solana_${BONK}`, type: "token", attributes: { address: BONK } },
        { id: `solana_${SOL}`, type: "token", attributes: { address: SOL } },
        { id: `solana_${USDC}`, type: "token", attributes: { address: JUP } },
      ],
    );
    assert.deepEqual(confirmCreditedPools(body, BONK, credited)?.map((c) => c.pool.address), [A(1)]);
    assert.equal(confirmCreditedPools("junk", BONK, credited), null, "broken shape is transient, not no-pool");
    assert.deepEqual(confirmCreditedPools(multi([]), BONK, credited), []);
    // An included row that disagrees with its id poisons even a credited counterparty.
    const poisoned = multi([gRow(A(1), BONK, SOL)], [{ id: `solana_${SOL}`, type: "token", attributes: { address: JUP } }]);
    assert.deepEqual(confirmCreditedPools(poisoned, BONK, credited), []);
  });

  it("deterministic tie-break: liquidity desc, volume desc, address asc", () => {
    const c = (address: string, liquidityUsd: number, volume24hUsd: number) => ({ pool: pool(address, { liquidityUsd, volume24hUsd }), side: "base" as const, counterpartyMint: SOL });
    assert.deepEqual(
      rankConfirmedPools([c("b", 100, 5), c("a", 100, 5), c("c", 100, 9), c("d", 200, 1)]).map((x) => x.pool.address),
      ["d", "c", "a", "b"],
    );
  });

  it("excluded-by-reserve and uncredited pools are never even asked about", async () => {
    const pools = [
      pool(A(1)),
      pool(SPOOF, { poolKind: "concentrated", liquidityUsd: 1_570_578_325.2801, volume24hUsd: 5_000_000 }),
      pool(A(2), { counterpartyMint: JUP }), // retained, never credited
    ];
    const h = harness(serving([gRow(A(1), BONK, SOL)]), { loadCheck: async () => checkOf(pools) });
    const out = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(out.pool, A(1));
    assert.equal(out.candles.length, 2);
    assert.ok(h.calls[0]!.includes(`/pools/multi/${A(1)}?include=base_token,quote_token`));
    assert.ok(!h.calls.some((u) => u.includes(SPOOF) || u.includes(A(2))), "excluded reserve never reaches a URL");
  });

  it("copycat with zero credited pools is honest unavailable with no Gecko call", async () => {
    const h = harness(async () => { throw new Error("must not call"); }, {
      rateStore: recordingStore().store,
      loadPoolPage2: async () => [pool(A(9), { poolKind: "concentrated", liquidityUsd: 9e8 })],
      loadCheck: async () => checkOf([pool("4XspUUYDz5EkNvNKy8BngHt6Tx4rTe6nJvbq7A9hUmR1", { poolKind: "concentrated", liquidityUsd: 1_663_935.9538, volume24hUsd: 0.3091 })]),
    });
    const out = await loadSolanaCoinChart(COPYCAT, "15m", h.deps, IP);
    assert.deepEqual([out.unavailable, out.retryMs, out.pool, h.calls.length], ["no-credited-pool", 0, null, 0]);
  });

  it("page1 crowded out: bounded page2 credited pool charts, deduped, filter unchanged", async () => {
    let page2 = 0;
    const h = harness(serving([gRow(A(7), USDC, SOL)]), {
      rateStore: recordingStore().store,
      loadCheck: async () => checkOf([pool(SPOOF, { poolKind: "concentrated", liquidityUsd: 7e9, counterpartyMint: JUP })]),
      loadPoolPage2: async () => { page2 += 1; return [pool(A(7), { counterpartyMint: SOL }), pool(A(7), { counterpartyMint: SOL }), pool(A(8), { poolKind: "concentrated", liquidityUsd: 9e8 })]; },
    });
    const out = await loadSolanaCoinChart(USDC, "15m", h.deps, IP);
    assert.equal(page2, 1);
    assert.equal(out.pool, A(7));
    assert.equal(out.candles.length, 2);
    assert.ok(!h.calls.some((u) => u.includes(A(8)) || u.includes(SPOOF)));
    const again = await loadSolanaCoinChart(USDC, "1H", h.deps, IP);
    assert.equal(page2, 1, "repeat ask reuses bounded page2 cache, zero re-spend");
    assert.equal(again.pool, A(7));
  });

  it("page2 budget denial is busy retry, never no-credited", async () => {
    const store: RateStore = { backend: "memory", consume: async () => ({ ok: false, remaining: 0, retryAfterSec: 42 }), peek: async () => ({ ok: false, remaining: 0, retryAfterSec: 42 }), reset: () => {} };
    const h = harness(async () => { throw new Error("must not call"); }, {
      rateStore: store,
      loadCheck: async () => checkOf([]),
      loadPoolPage2: async () => { throw new Error("budget first"); },
    });
    const out = await loadSolanaCoinChart(USDC, "15m", h.deps, IP);
    assert.deepEqual([out.unavailable, out.retryMs], [null, 42_000]);
  });

  it("quote-side coin reads its own side; timeframe shapes are the proven ones", async () => {
    const czfq = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
    const h = harness(serving([gRow(czfq, SOL, USDC)]), {
      loadCheck: async () => checkOf([pool(czfq, { liquidityUsd: 13_291_779.5041, volume24hUsd: 70_983_042.0053, buys24h: 1000, sells24h: 1000 })]),
    });
    const out = await loadSolanaCoinChart(USDC, "1D", h.deps, IP);
    assert.equal(out.side, "quote");
    assert.ok(h.calls[1]!.includes("/ohlcv/day?aggregate=1&limit=90&currency=usd&token=quote"), h.calls[1]);
    assert.equal(out.liquidityUsd, 13_291_779.5041);
  });

  it("cold chart spends tc IP/hour + tc:cold + CoinGecko exactly once; warm and snapshot spend zero", async () => {
    const { ops, store } = recordingStore();
    let checks = 0;
    const h = harness(serving([gRow(A(1), BONK, SOL)]), {
      isWarm: () => false, rateStore: store,
      loadCheck: async () => { checks += 1; return checkOf([pool(A(1))]); },
    });
    assert.equal((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).candles.length, 2);
    assert.equal(checks, 1);
    assert.deepEqual(ops.map((o) => o.key), [`tc:${IP}`, `tc:hour:${IP}`, "tc:cold", "upstream:hour:coingecko", "upstream:day:coingecko"]);
    assert.deepEqual(ops.slice(3).map((o) => o.n), [3, 3], "demo cold check is three CoinGecko calls");
    assert.equal(h.reserves(), 2, "multi + OHLCV each reserve the shared chart budget");

    clearSolanaCoinChartCache();
    const warm = recordingStore();
    const w = harness(serving([gRow(A(1), BONK, SOL)]), { rateStore: warm.store, loadCheck: async () => checkOf([pool(A(1))]) });
    await loadSolanaCoinChart(BONK, "15m", w.deps, IP);
    assert.deepEqual(warm.ops, [], "warm/in-flight is free");
    // The Token Check route itself still charges per-IP on every request.
    const route = recordingStore();
    await guardTokenCheckBudget({ ip: IP, mint: BONK, now: () => NOW, plan: "demo", ipLimits: "always", store: route.store, warm: () => true });
    assert.deepEqual(route.ops.map((o) => o.key), [`tc:${IP}`, `tc:hour:${IP}`]);

    clearSolanaCoinChartCache();
    const { kv, map } = fakeKv();
    map.set(`tccredited:v1:${BONK}`, creditedSnapshotOf(BONK, NOW - 60_000, [pool(A(1)), pool(SPOOF, { poolKind: "concentrated", liquidityUsd: 9e8, volume24hUsd: 9e6 })]));
    const snap = recordingStore();
    const s = harness(serving([gRow(A(1), BONK, SOL)]), {
      isWarm: () => false, kv, rateStore: snap.store,
      loadCheck: async () => { throw new Error("snapshot hit must cost zero CoinGecko"); },
    });
    const out = await loadSolanaCoinChart(BONK, "15m", s.deps, IP);
    assert.equal(out.pool, A(1));
    assert.equal(out.generatedAt, NOW - 60_000);
    assert.deepEqual(snap.ops, []);
    assert.ok(!s.calls.some((u) => u.includes(SPOOF)), "snapshot reads re-run the reserve filter");

    clearSolanaCoinChartCache();
    map.set(`tccredited:v1:${BONK}`, { mint: BONK, generatedAt: NOW, pools: [{ address: A(1), liquidityUsd: "lots" }] });
    let cold = 0;
    const bad = harness(serving([gRow(A(1), BONK, SOL)]), {
      isWarm: () => false, kv, rateStore: recordingStore().store,
      loadCheck: async () => { cold += 1; return checkOf([pool(A(1))]); },
    });
    await loadSolanaCoinChart(BONK, "15m", bad.deps, IP);
    assert.equal(cold, 1, "malformed snapshot falls back to one budgeted check");
  });

  it("sources.pools false is transient, never no-credited-pool, and asks Gecko nothing", async () => {
    const h = harness(async () => { throw new Error("must not call"); }, { loadCheck: async () => checkOf([], NOW, false) });
    const out = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(out.unavailable, null);
    assert.ok(out.retryMs > 0);
    assert.equal(h.calls.length, 0);
  });

  it("Token Check writes the snapshot only on a real pools answer", async () => {
    resetTokenCheckCache();
    const { kv, sets } = fakeKv();
    const deps = (poolsOk: boolean) => ({
      now: () => NOW, snapshotKv: kv,
      config: { plan: "demo" as const, baseUrl: "https://cg.test/api/v3", headers: {} },
      mintRpc: async () => { throw new Error("rpc down"); },
      fetchJson: async (url: string) => {
        if (url.endsWith("/info")) return { data: { attributes: { symbol: "TOK" } } };
        if (url.includes("/pools?") && poolsOk) return { data: [] };
        throw new CoinGeckoError(500, "down");
      },
    });
    await loadTokenCheck(BONK, deps(true));
    assert.deepEqual(sets.map((s) => s.key), [`tccredited:v1:${BONK}`]);
    await loadTokenCheck(JUP, deps(false));
    assert.equal(sets.length, 1, "a failed pools read is never snapshotted");
    resetTokenCheckCache();
  });

  it("genuine empty top pool tries the second confirmed once, never a third; blanks mint no candle key", async () => {
    const pools = [pool(A(1), { liquidityUsd: 90_000 }), pool(A(2), { liquidityUsd: 80_000 }), pool(A(3), { liquidityUsd: 70_000 })];
    const rows = pools.map((p) => gRow(p.address, BONK, SOL));
    const second = harness(serving(rows, (url) => (url.includes(A(1)) ? [] : realRows)), { loadCheck: async () => checkOf(pools) });
    assert.equal((await loadSolanaCoinChart(BONK, "15m", second.deps, IP)).pool, A(2));

    clearSolanaCoinChartCache();
    const { kv, sets } = fakeKv();
    const empty = harness(serving(rows, () => []), { kv, loadCheck: async () => checkOf(pools) });
    const out = await loadSolanaCoinChart(BONK, "15m", empty.deps, IP);
    assert.deepEqual([out.unavailable, out.retryMs], ["no-candles", 0]);
    assert.equal(empty.calls.filter((u) => u.includes("/ohlcv/")).length, 2, "two pools, no cascade");
    assert.deepEqual(sets.map((x) => x.key), [`solchart:sel:v1:${BONK}`], "proven selection only, no candle key without real candles");
    const before = empty.calls.length;
    await loadSolanaCoinChart(BONK, "15m", empty.deps, IP);
    assert.equal(empty.calls.length, before, "genuine empty remembered, upstream not re-asked");
  });

  it("429 hard-stops into the shared cooldown; cache hits and joiners are free; shared ceiling binds", async () => {
    const limited = harness(async () => ({ status: 429, body: null, retryAfter: "30" }), { loadCheck: async () => checkOf([pool(A(1))]) });
    const first = await loadSolanaCoinChart(BONK, "15m", limited.deps, IP);
    assert.equal(first.retryMs, 30_000);
    assert.equal((await loadSolanaCoinChart(BONK, "15m", limited.deps, IP)).retryMs, 30_000);
    assert.equal(limited.calls.length, 1, "cooldown: no second upstream call");

    clearSolanaCoinChartCache(); clearSolSparkCache();
    const h = harness(serving([gRow(A(1), BONK, SOL)]), { loadCheck: async () => checkOf([pool(A(1))]) });
    const [a, b] = await Promise.all([loadSolanaCoinChart(BONK, "15m", h.deps, IP), loadSolanaCoinChart(BONK, "15m", h.deps, IP)]);
    assert.deepEqual(a, b);
    assert.equal(h.calls.length, 2, "one multi + one OHLCV for two joiners");
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(h.calls.length, 2, "fresh cache hit is free");

    // No reserve double: the TON-spent shared minute blocks this surface too.
    clearSolanaCoinChartCache(); clearSolSparkCache();
    await getRateStore().consume(NOW, [{ key: "gecko:ton-spark", limit: 24, windowMs: 60_000, n: 24 }]);
    let calls = 0;
    const real: SolanaCoinChartDeps = {
      now: () => NOW, kv: null, isWarm: () => true, loadCheck: async () => checkOf([pool(A(1))]),
      gecko: { get: async () => { calls += 1; return { status: 200, body: multi([]) }; }, sleep: async () => {} },
    };
    assert.ok((await loadSolanaCoinChart(BONK, "15m", real, IP)).retryMs > 0);
    assert.equal(calls, 0, "one shared 24/minute, not a twin allowance");
    clearSolanaCoinChartCache(); clearSolSparkCache();
    await getRateStore().consume(NOW, [{ key: `gecko:ton-spark:ip:${IP}`, limit: 18, windowMs: 60_000, n: 18 }]);
    assert.ok((await loadSolanaCoinChart(BONK, "15m", real, IP)).retryMs > 0);
    assert.equal(calls, 0, "TON's exact per-IP miss allowance binds this surface too");
  });

  it("a spent cold budget is transient and never triggers the check", async () => {
    let checks = 0;
    const store: RateStore = {
      backend: "memory",
      consume: async (_now, ops) => (ops.some((o) => o.key === "tc:cold") ? { ok: false, remaining: 0, retryAfterSec: 42 } : { ok: true, remaining: 1, retryAfterSec: 0 }),
      peek: async () => ({ ok: true, remaining: 1, retryAfterSec: 0 }),
      reset: () => {},
    };
    const h = harness(async () => { throw new Error("must not call"); }, {
      isWarm: () => false, rateStore: store,
      loadCheck: async () => { checks += 1; return checkOf([pool(A(1))]); },
    });
    const out = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.deepEqual([out.retryMs, out.unavailable, checks, h.calls.length], [42_000, null, 0, 0]);
  });

  it("selection never outlives credit; stale is same pool only, labelled, changed pool has no fallback", async () => {
    let t = NOW;
    let pools = [pool(A(1), { liquidityUsd: 90_000 }), pool(A(2), { liquidityUsd: 80_000 })];
    let fail = false;
    const h = harness(async (url) => {
      if (url.includes("/pools/multi/")) return { status: 200, body: multi(pools.map((p) => gRow(p.address, BONK, SOL))) };
      return fail ? { status: 500, body: null } : { status: 200, body: ohlcv(realRows) };
    }, { now: () => t, loadCheck: async () => checkOf(pools, t) });
    assert.equal((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).pool, A(1));

    t += 20 * 60_000; fail = true; // candle TTL passed, selection still credited
    const stale = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.deepEqual([stale.pool, stale.stale, stale.asOf, stale.candles.length], [A(1), true, NOW, 2]);
    assert.ok(stale.retryMs > 0, "transient stale is no-store and worth re-asking");

    pools = [pool(A(2), { liquidityUsd: 80_000 })]; // A(1) lost its credit
    const changed = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.deepEqual([changed.pool, changed.candles, changed.stale], [A(2), [], false], "old pool's chart is not the new pool's fallback");
    assert.ok(h.calls.at(-1)!.includes(A(2)));
    assert.ok(h.calls.filter((u) => u.includes("/pools/multi/")).at(-1)!.includes(`/pools/multi/${A(2)}?`), "membership change re-confirms");

    const stored = selectionOf(NOW, [pool(A(1))], [{ pool: pool(A(1)), side: "base", counterpartyMint: SOL }]);
    assert.equal(reuseSelection(stored, [pool(A(1), { counterpartyMint: USDC })], NOW), null, "changed counterparty re-confirms");
    assert.equal(reuseSelection(stored, [pool(A(1)), pool(A(2))], NOW), null, "newly credited pool re-confirms");
  });

  it("real candles write bounded Redis keys; a cold instance reads them with no upstream", async () => {
    const { kv, sets } = fakeKv();
    const h = harness(serving([gRow(A(1), BONK, SOL)]), { kv, loadCheck: async () => checkOf([pool(A(1))]) });
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.deepEqual(sets, [
      { key: `solchart:sel:v1:${BONK}`, ttlMs: CHART_STALE_MAX_MS }, // proven at confirmation; hint lives to the 6h stale bound, reuse enforces 1h
      { key: `solchart:candle:v1:${BONK}:${A(1)}:base:15m`, ttlMs: CHART_CANDLE_RETENTION_MS },
    ]);
    clearSolanaCoinChartCache();
    const cold = harness(async () => { throw new Error("must not call"); }, { kv, loadCheck: async () => checkOf([pool(A(1))]) });
    assert.equal((await loadSolanaCoinChart(BONK, "15m", cold.deps, IP)).candles.length, 2);
    assert.equal(cold.calls.length, 0);
  });

  it("future and broken candles are dropped, never repaired; broken shape stays transient", () => {
    const rows = [
      ...realRows,
      [(NOW + 3_600_000) / 1000, 1, 2, 1, 2, 1], // an hour in the future
      [(NOW - 600_000) / 1000, 1, 0.5, 2, 1, 1], // high below low
      [(NOW - 300_000) / 1000, -1, 2, 1, 1, 1],
      realRows[0], // duplicate timestamp
    ];
    assert.equal(parseSolanaCoinCandles(ohlcv(rows), 96, NOW)?.length, 2);
    assert.equal(parseSolanaCoinCandles(ohlcv([[(NOW + 3_600_000) / 1000, 1, 2, 1, 2, 1]]), 96, NOW), null, "nonempty all-junk is transient");
    assert.deepEqual(parseSolanaCoinCandles(ohlcv([]), 96, NOW), [], "a truly empty list stays genuine empty");
    assert.equal(parseSolanaCoinCandles({ data: {} }, 96, NOW), null);
  });

  it("route reads only mint + tf, refuses junk, limits per IP, caches only fresh real candles", async () => {
    const h = harness(serving([gRow(A(1), BONK, SOL)]), { loadCheck: async () => checkOf([pool(A(1))]) });
    const req = (q: string, ip = IP) => new Request(`https://app.test/api/solana-coin-chart?${q}`, { headers: { "x-forwarded-for": ip } });
    assert.equal((await handleSolanaCoinChart(req("mint=nope&tf=15m"), h.deps)).status, 400);
    assert.equal((await handleSolanaCoinChart(req(`mint=${BONK}&tf=1m`), h.deps)).status, 400);
    assert.equal((await handleSolanaCoinChart(req(`mint=${BONK}&mint=${USDC}&tf=15m`), h.deps)).status, 400);
    assert.equal((await handleSolanaCoinChart(req(`mint=${BONK}`), h.deps)).status, 400);

    const steered = await handleSolanaCoinChart(req(`mint=${BONK}&tf=15m&pool=${SPOOF}&side=quote&counterpartyMint=${JUP}&liquidityUsd=999999999`), h.deps);
    const body = (await steered.json()) as { pool: string; side: string; liquidityUsd: number; unavailable: null };
    assert.deepEqual([body.pool, body.side, body.liquidityUsd, body.unavailable], [A(1), "base", 50_000, null], "client pool/side/stats cannot steer");
    assert.ok(!h.calls.some((u) => u.includes(SPOOF)));
    assert.match(steered.headers.get("cache-control") ?? "", /^public/);

    clearSolanaCoinChartCache();
    const busy = harness(async () => ({ status: 429, body: null, retryAfter: "30" }), { loadCheck: async () => checkOf([pool(A(1))]) });
    const transient = await handleSolanaCoinChart(req(`mint=${BONK}&tf=15m`), busy.deps);
    assert.equal(transient.status, 200);
    assert.equal(transient.headers.get("cache-control"), "no-store");

    // Redis burn fix 2026-12-31: the per-IP chart limit counts per
    // instance, so exhaust it through limitPerIp itself.
    for (let i = 0; i < 60; i++) assert.equal(await limitPerIp(req(`mint=${BONK}&tf=15m`, "203.0.113.99"), "solana-coin-chart", 60, 900, NOW), null);
    assert.equal((await handleSolanaCoinChart(req(`mint=${BONK}&tf=15m`, "203.0.113.99"), h.deps)).status, 429);
  });

  it("guard re-reads warmth after the per-IP await: a failure or expiry mid-consume still pays cold (#326)", async () => {
    // A recording store whose first consume mutates the world mid-await.
    const interleaving = (mutate: () => void, denyFirst = false, denyCold = false) => {
      const ops: RateConsume[] = [];
      let calls = 0;
      const store: RateStore = {
        backend: "memory",
        consume: async (_now, given) => {
          calls += 1;
          if (calls === 1) mutate();
          if (calls === 1 && denyFirst) return { ok: false, remaining: 0, retryAfterSec: 17 };
          if (calls === 2 && denyCold) return { ok: false, remaining: 0, retryAfterSec: 23 };
          ops.push(...given);
          return { ok: true, remaining: 1, retryAfterSec: 0 };
        },
        peek: async () => ({ ok: true, remaining: 1, retryAfterSec: 0 }),
        reset: () => {},
      };
      return { ops, store };
    };
    const coldKeys = ["tc:cold", "upstream:hour:coingecko", "upstream:day:coingecko"];

    // The reviewed bug by name: in-flight at entry, failed and evicted
    // during the per-IP consume, clock advanced — cold ops exactly once.
    let warmNow = true;
    let t = NOW;
    const failed = interleaving(() => { warmNow = false; t += 250; });
    const out = await guardTokenCheckBudget({ ip: IP, mint: BONK, now: () => t, plan: "demo", ipLimits: "always", store: failed.store, warm: () => warmNow });
    assert.deepEqual(out, { ok: true, cold: true });
    assert.deepEqual(failed.ops.map((o) => o.key), [`tc:${IP}`, `tc:hour:${IP}`, ...coldKeys]);

    // Cache expires during the consume: warmth is a function of the clock,
    // so this fails if anyone re-freezes `now`.
    t = NOW;
    const expired = interleaving(() => { t = NOW + 120_000; });
    const out2 = await guardTokenCheckBudget({
      ip: IP, mint: BONK, now: () => t, plan: "demo", ipLimits: "always", store: expired.store,
      warm: (_mint, at) => at < NOW + 120_000,
    });
    assert.deepEqual(out2, { ok: true, cold: true });
    assert.deepEqual(expired.ops.map((o) => o.key).slice(2), coldKeys);

    // Cold-only: an in-flight that starts during the consume is joined free
    // of the cold budget; warm at entry spends zero; always-warm per-IP only.
    warmNow = false;
    const started = interleaving(() => { warmNow = true; });
    assert.deepEqual(
      await guardTokenCheckBudget({ ip: IP, mint: BONK, now: () => NOW, plan: "demo", ipLimits: "cold-only", store: started.store, warm: () => warmNow }),
      { ok: true, cold: false },
    );
    assert.deepEqual(started.ops.map((o) => o.key), [`tc:${IP}`, `tc:hour:${IP}`], "per-IP spent, no cold ops");
    const warmEntry = interleaving(() => { throw new Error("must not consume"); });
    assert.deepEqual(
      await guardTokenCheckBudget({ ip: IP, mint: BONK, now: () => NOW, plan: "demo", ipLimits: "cold-only", store: warmEntry.store, warm: () => true }),
      { ok: true, cold: false },
    );
    assert.deepEqual(warmEntry.ops, []);

    // Per-IP denial: rate_limited, warmth and plan never read.
    let reads = 0;
    const denied = interleaving(() => {}, true);
    assert.deepEqual(
      await guardTokenCheckBudget({
        ip: IP, mint: BONK, now: () => NOW, ipLimits: "always", store: denied.store,
        plan: () => { reads += 1; return "demo"; }, warm: () => { reads += 1; return false; },
      }),
      { ok: false, kind: "rate_limited", retryAfterSec: 17 },
    );
    assert.equal(reads, 0);

    // Cold denial after re-evaluation: busy, denial noted once.
    const warns: unknown[][] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args); };
    try {
      warmNow = true;
      const busy = interleaving(() => { warmNow = false; }, false, true);
      assert.deepEqual(
        await guardTokenCheckBudget({ ip: IP, mint: BONK, now: () => NOW + 86_400_000, plan: "demo", ipLimits: "always", store: busy.store, warm: () => warmNow }),
        { ok: false, kind: "busy", retryAfterSec: 23 },
      );
    } finally {
      console.warn = realWarn;
    }
    assert.equal(warns.length, 1, "one coarse denial note");
  });

  it("cache header never outlives pool credit: capped, no SWR, sane generatedAt only (#326 Low 2)", async () => {
    let n = 0;
    const ask = async (generatedAt: number | null, pools = [pool(A(1))]) => {
      clearSolanaCoinChartCache();
      const h = harness(serving([gRow(A(1), BONK, SOL)]), { loadCheck: async () => checkOf(pools, generatedAt as number) });
      n += 1;
      const res = await handleSolanaCoinChart(
        new Request(`https://app.test/api/solana-coin-chart?mint=${BONK}&tf=15m`, { headers: { "x-forwarded-for": `203.0.113.${150 + n}` } }),
        h.deps,
      );
      return res.headers.get("cache-control");
    };
    assert.equal(await ask(NOW), "public, max-age=60, s-maxage=300", "fresh keeps the caps, whole header, no SWR hiding in it");
    assert.equal(await ask(NOW - CREDITED_SNAPSHOT_TTL_MS + 1_000), "public, max-age=1, s-maxage=1", "14m59s old gets one second, never 300/900");
    assert.equal(await ask(NOW - CREDITED_SNAPSHOT_TTL_MS), "no-store", "exactly expired");
    assert.equal(await ask(null), "no-store", "missing generatedAt");
    assert.equal(await ask(NOW + CHART_FUTURE_ALLOWANCE_MS + 1), "no-store", "future beyond allowance");
    assert.equal(await ask(NOW, []), "no-store", "blank stays no-store");

    // Stale last-good stays no-store even inside the credit window.
    clearSolanaCoinChartCache();
    let t = NOW;
    let fail = false;
    const h = harness(async (url) => {
      if (url.includes("/pools/multi/")) return { status: 200, body: multi([gRow(A(1), BONK, SOL)]) };
      return fail ? { status: 500, body: null } : { status: 200, body: ohlcv(realRows) };
    }, { now: () => t, loadCheck: async () => checkOf([pool(A(1))], t) });
    const req = () => new Request(`https://app.test/api/solana-coin-chart?mint=${BONK}&tf=15m`, { headers: { "x-forwarded-for": "203.0.113.180" } });
    assert.equal((await handleSolanaCoinChart(req(), h.deps)).headers.get("cache-control"), "public, max-age=60, s-maxage=300");
    t += 20 * 60_000; fail = true;
    const staleRes = await handleSolanaCoinChart(req(), h.deps);
    assert.equal(((await staleRes.clone().json()) as { stale: boolean }).stale, true);
    assert.equal(staleRes.headers.get("cache-control"), "no-store", "stale is never CDN-cached");
  });

  it("confirmed-none is remembered exact-credit only, expires, and mints no Redis key", async () => {
    let t = NOW;
    let pools = [pool(A(1))];
    const { kv, sets } = fakeKv();
    const h = harness(async () => ({ status: 200, body: multi([]) }), { kv, now: () => t, loadCheck: async () => checkOf(pools, t) });
    for (let i = 0; i < 3; i++) assert.equal((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).unavailable, "no-candles");
    assert.equal(h.calls.length, 1, "three asks, one multi");
    assert.deepEqual(sets, [], "a blank mints no Redis key");
    pools = [pool(A(1)), pool(A(2))];
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(h.calls.length, 2, "changed credit set re-asks");
    pools = [pool(A(1), { counterpartyMint: USDC }), pool(A(2))];
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(h.calls.length, 3, "changed counterparty re-asks");
    t += CHART_REFUSAL_TTL_MS;
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(h.calls.length, 4, "expiry re-asks");
  });

  it("definitive OHLCV refusal never cascades or re-spends; tf and credit are in the identity", async () => {
    let pools = [pool(A(1), { liquidityUsd: 90_000 }), pool(A(2), { liquidityUsd: 80_000 })];
    const { kv, sets } = fakeKv();
    const h = harness(async (url) =>
      url.includes("/pools/multi/") ? { status: 200, body: multi(pools.map((x) => gRow(x.address, BONK, SOL))) } : { status: 404, body: null },
    { kv, loadCheck: async () => checkOf(pools) });
    const ohlcvCalls = () => h.calls.filter((u) => u.includes("/ohlcv/")).length;
    assert.equal((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).unavailable, "no-candles");
    assert.equal(ohlcvCalls(), 1, "refusal is not genuine empty: no second pool");
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(ohlcvCalls(), 1, "remembered refusal spends nothing");
    // Proven selection persists at confirmation (2026-12-22); no candle key on a blank.
    assert.deepEqual(sets.map((x) => x.key), [`solchart:sel:v1:${BONK}`]);
    await loadSolanaCoinChart(BONK, "1H", h.deps, IP);
    assert.equal(ohlcvCalls(), 2, "another timeframe is another identity");
    pools = [pool(A(1), { liquidityUsd: 90_000 })];
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.equal(ohlcvCalls(), 3, "changed credit re-asks the same pool and timeframe");
  });

  it("transient and all-junk answers are never remembered", async () => {
    let mode = "500";
    const h = harness(async (url) => {
      if (url.includes("/pools/multi/")) return { status: 200, body: multi([gRow(A(1), BONK, SOL)]) };
      return mode === "500" ? { status: 500, body: null } : { status: 200, body: ohlcv([["junk"], [(NOW + 3_600_000) / 1000, 1, 2, 1, 2, 1]]) };
    }, { loadCheck: async () => checkOf([pool(A(1))]) });
    assert.ok((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).retryMs > 0);
    const after500 = h.calls.length;
    assert.ok((await loadSolanaCoinChart(BONK, "15m", h.deps, IP)).retryMs > 0);
    assert.ok(h.calls.length > after500, "5xx re-asked, never remembered");
    mode = "junk";
    const junk = await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.deepEqual([junk.unavailable, junk.retryMs > 0], [null, true], "all-junk is transient, not no-candles");
    const afterJunk = h.calls.length;
    await loadSolanaCoinChart(BONK, "15m", h.deps, IP);
    assert.ok(h.calls.length > afterJunk, "all-junk is not remembered genuine empty");
  });
});
