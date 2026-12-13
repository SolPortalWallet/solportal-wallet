// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import test from "node:test";
import {
  SURVIVAL_COHORTS,
  buildCohort,
  cohortSlices,
  dailyReportText,
  dedupePools,
  median,
  survivalInsight,
  survivalState,
  type SurvivalPool,
  type SurvivalRadarResponse,
} from "@/lib/vela/survival-radar";
import { SurvivalUnavailableError, loadSurvivalRadar, megafilterUrl, parseMegafilterPage, resetSurvivalCache } from "@/lib/vela/survival-radar.server";
import { handleSurvivalRequest, resetSurvivalLimits } from "@/lib/vela/survival-radar-api.server";
import { CoinGeckoError, type CoinGeckoConfig } from "@/lib/vela/token-check.server";

const pool = (over: Partial<SurvivalPool> = {}): SurvivalPool => ({
  address: `pool-${Math.random()}`,
  name: "T / SOL",
  dexId: "raydium",
  dexName: "Raydium",
  baseTokenAddress: "Mint111",
  baseSymbol: "T",
  createdAt: 0,
  liquidityUsd: 50_000,
  volume24hUsd: 5_000,
  buys24h: 10,
  sells24h: 8,
  fdvUsd: null,
  state: "alive",
  ...over,
});
const coverage = { slicesRequested: 6, slicesReturned: 6, pagesRead: 6, truncated: false, failedSlices: 0 };
const PRO: CoinGeckoConfig = { plan: "pro", baseUrl: "https://pro-api.coingecko.com/api/v3", headers: { accept: "application/json" } };

function page(rows: { address: string; liq?: number | null; vol?: number | null; dex?: string }[]) {
  return {
    data: rows.map((r) => ({
      id: `solana_${r.address}`,
      type: "pool",
      attributes: {
        address: r.address,
        name: "T / SOL",
        pool_created_at: "2026-11-11T00:00:00Z",
        reserve_in_usd: r.liq === undefined ? "50000" : r.liq,
        volume_usd: { h24: r.vol === undefined ? "5000" : r.vol },
        transactions: { h24: { buys: 3, sells: 2 } },
        fdv_usd: null,
      },
      relationships: {
        dex: { data: { id: r.dex ?? "raydium", type: "dex" } },
        base_token: { data: { id: "solana_Mint111", type: "token" } },
      },
    })),
    included: [
      { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
      { id: "solana_Mint111", type: "token", attributes: { address: "Mint111", symbol: "T" } },
    ],
  };
}

test("cohort windows are predeclared and split into six 4-hour slices", () => {
  assert.deepEqual(SURVIVAL_COHORTS.map((c) => [c.minHours, c.maxHours]), [[0, 24], [168, 192], [720, 744]]);
  for (const def of SURVIVAL_COHORTS) {
    const slices = cohortSlices(def);
    assert.equal(slices.length, 6);
    assert.equal(slices[0].minHours, def.minHours);
    assert.equal(slices[5].maxHours, def.maxHours);
    slices.forEach((s, i) => i && assert.equal(s.minHours, slices[i - 1].maxHours));
  }
});

test("megafilter URL has no liquidity or volume floor in the denominator", () => {
  const url = megafilterUrl(PRO.baseUrl, { minHours: 720, maxHours: 724 }, 2);
  assert.match(url, /\/onchain\/pools\/megafilter\?/);
  assert.match(url, /networks=solana/);
  assert.match(url, /pool_created_hour_min=720/);
  assert.match(url, /pool_created_hour_max=724/);
  assert.match(url, /sort=pool_created_at_desc/);
  assert.doesNotMatch(url, /reserve|volume|fdv/);
});

test("thresholds: alive, thin, dormant, and missing stays unknown", () => {
  assert.equal(survivalState(10_000, 1_000), "alive");
  assert.equal(survivalState(9_999, 5_000), "thin");
  assert.equal(survivalState(50_000, 999), "thin");
  assert.equal(survivalState(999, 50_000), "dormant");
  assert.equal(survivalState(500_000, 9), "dormant");
  assert.equal(survivalState(null, 5_000), "unknown");
  assert.equal(survivalState(50_000, null), "unknown");
});

test("dedupe is exact and case-sensitive; median handles even samples", () => {
  assert.equal(dedupePools([pool({ address: "Ab" }), pool({ address: "Ab" }), pool({ address: "ab" }), pool({ address: "" })]).length, 2);
  assert.equal(median([1, 3, 2, 100]), 2.5);
  assert.equal(median([]), null);
});

test("cohort maths: percents include unknowns, concentration and DEX ids only", () => {
  const pools = [
    pool({ address: "a", liquidityUsd: 900_000 }),
    pool({ address: "b", liquidityUsd: 100_000, dexId: "orca", dexName: "Orca" }),
    pool({ address: "c", liquidityUsd: 10, volume24hUsd: 0, state: "dormant", dexId: null, dexName: null }),
    pool({ address: "d", liquidityUsd: null, volume24hUsd: null, state: "unknown" }),
  ];
  const c = buildCohort(SURVIVAL_COHORTS[2], pools, coverage);
  assert.equal(c.sampleSize, 4);
  assert.equal(c.percents.alive, 50);
  assert.equal(c.percents.unknown, 25);
  assert.ok(Math.abs((c.largestPoolSharePct ?? 0) - 90) < 0.01);
  assert.deepEqual(c.dexes.map((d) => d.dexId).sort(), ["orca", "raydium"]);
  assert.equal(c.medianLiquidityUsd, 100_000);
});

test("insight follows the numbers, including a healthier older cohort", () => {
  const day = buildCohort(SURVIVAL_COHORTS[0], [pool({ address: "a", state: "dormant", liquidityUsd: 1, volume24hUsd: 0 }), pool({ address: "b" })], coverage);
  const month = buildCohort(SURVIVAL_COHORTS[2], [pool({ address: "c" }), pool({ address: "d" })], coverage);
  const lines = survivalInsight([day, month]).join(" ");
  assert.match(lines, /actually .* higher/);
  assert.match(lines, /flatter older cohorts/);
  assert.doesNotMatch(lines, /most .* die/i);
});

test("parseMegafilterPage reads documented fields and included records", () => {
  const [p] = parseMegafilterPage(page([{ address: "Pool1", liq: null }]));
  assert.equal(p.dexName, "Raydium");
  assert.equal(p.baseTokenAddress, "Mint111");
  assert.equal(p.baseSymbol, "T");
  assert.equal(p.state, "unknown");
  assert.equal(p.buys24h, 3);
  const [fake] = parseMegafilterPage(page([{ address: "Pool2", liq: 5_900_000_000 }]));
  assert.equal(fake.liquidityUsd, null); // implausible CLMM reserve, not money
  assert.equal(fake.state, "unknown");
});

test("loader paginates slices, marks full-page truncation, and dedupes boundaries", async () => {
  resetSurvivalCache();
  let calls = 0;
  const fetchJson = async (url: string) => {
    calls += 1;
    const q = new URL(url).searchParams;
    const slice = `${q.get("pool_created_hour_min")}`;
    const pg = Number(q.get("page"));
    if (slice === "0") return page(Array.from({ length: 20 }, (_, i) => ({ address: `busy-${pg}-${i}` }))); // full both pages
    return page([{ address: `s-${slice}` }, { address: "shared-boundary" }]);
  };
  const result = await loadSurvivalRadar({ fetchJson, config: PRO, now: () => 1_000 });
  const day = result.cohorts[0];
  assert.equal(day.truncated, true);
  assert.equal(day.pagesRead, 7); // busy slice 2 pages + five short slices
  assert.equal(result.coverage, "full");
  assert.ok(calls <= 36);
  // shared-boundary appears in five day slices but counts once
  assert.equal(day.pools.filter((p) => p.address === "shared-boundary").length, 1);
  assert.match(result.notes.join(" "), /truncated|full page/);
  assert.match(dailyReportText(result), /Data provided by CoinGecko/);
  assert.match(dailyReportText(result), /not every Solana launch/);
});

test("partial failure stays a report; total plan failure and demo plan are unavailable", async () => {
  resetSurvivalCache();
  const flaky = async (url: string) => {
    if (url.includes("pool_created_hour_min=720&")) throw new CoinGeckoError(500, "x");
    return page([{ address: `p-${url.length}-${new URL(url).searchParams.get("pool_created_hour_min")}` }]);
  };
  const partial = await loadSurvivalRadar({ fetchJson: flaky, config: PRO, now: () => 2_000 });
  assert.equal(partial.coverage, "partial");
  assert.equal(partial.cohorts[2].failedSlices, 1);

  resetSurvivalCache();
  await assert.rejects(
    loadSurvivalRadar({ fetchJson: async () => { throw new CoinGeckoError(403, "x"); }, config: PRO }),
    (e: unknown) => e instanceof SurvivalUnavailableError && e.reason === "plan",
  );
  resetSurvivalCache();
  let called = false;
  await assert.rejects(
    loadSurvivalRadar({ fetchJson: async () => { called = true; return {}; }, config: { plan: "demo", baseUrl: "https://api.coingecko.com/api/v3", headers: {} } }),
    (e: unknown) => e instanceof SurvivalUnavailableError && e.reason === "plan",
  );
  assert.equal(called, false);
});

test("API returns cached report shape and clean plan error", async () => {
  resetSurvivalCache();
  resetSurvivalLimits();
  const ok = await handleSurvivalRequest(new Request("https://app.test/api/survival-radar"), {
    fetchJson: async (url: string) => page([{ address: `x-${new URL(url).searchParams.get("pool_created_hour_min")}` }]),
    config: PRO,
  });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /s-maxage=1800/);
  const body = (await ok.json()) as SurvivalRadarResponse;
  assert.equal(body.cohorts.length, 3);
  assert.equal(body.attribution.text, "Data provided by CoinGecko");
  assert.ok(body.methodology.length >= 6);

  resetSurvivalCache();
  resetSurvivalLimits();
  const plan = await handleSurvivalRequest(new Request("https://app.test/api/survival-radar"), {
    config: { plan: "keyless", baseUrl: "https://api.coingecko.com/api/v3", headers: {} },
  });
  assert.equal(plan.status, 503);
  assert.equal(((await plan.json()) as { code: string }).code, "plan");
});

test("Radar polish keeps real logo/art, bold frames and read-only wallet route", async () => {
  const { readFileSync } = await import("node:fs");
  const view = readFileSync(
    new URL("../../components/vela/survival-radar-view.tsx", import.meta.url),
    "utf8",
  );
  assert.match(view, /\/icons\/icon-512\.png/);
  assert.match(view, /\/more-art\/survival-radar\.svg/);
  assert.match(view, /border-2 border-accent/);
  assert.match(view, /href="\/"[^>]*>[\s\S]*?Open SolPortal \(optional\)/);
  assert.match(view, /Radar is read-only — no wallet required/);
  assert.match(view, /never a census/);
  assert.equal(view.match(/<WalletCta \/>/g)?.length, 1);
  assert.ok(view.indexOf("<WalletCta />") > view.indexOf("sr-method"));
  assert.match(view, /not the same pools followed over time/);
  assert.match(view, /solportal-wallet#methodology-and-limits/);
  assert.doesNotMatch(view, /launch survival, measured|Connect or create wallet/);
});
