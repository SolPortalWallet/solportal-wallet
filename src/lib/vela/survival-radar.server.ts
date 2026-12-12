// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana Survival Radar loader: CoinGecko on-chain Megafilter, network `solana`.
 * Built Dec 11 2026 for the Long Tail Analytics, Data & Media track, separate from Token Check.
 *
 * Endpoint (https://docs.coingecko.com/reference/pools-megafilter.md):
 *   GET /onchain/pools/megafilter?networks=solana&pool_created_hour_min=&pool_created_hour_max=
 *       &sort=pool_created_at_desc&page=&include=base_token,quote_token,dex,network
 * Analyst / Lite / Pro / Enterprise only, up to 20 pools per page. It is the only documented
 * route to retrospective age cohorts: new_pools covers 48 hours with no age filters, and
 * trending/search have no creation-age filter. No GeckoTerminal core or hidden fallback.
 *
 * Auth reuses coingeckoConfig() from token-check.server.ts, so the key stays server-side and
 * only ever goes to api.coingecko.com / pro-api.coingecko.com over https. Megafilter needs the
 * paid base, so a Demo/keyless deployment answers unavailable without spending a call.
 *
 * Budget: 3 cohorts × 6 slices × at most 2 pages = at most 36 calls for one cold report,
 * cached 30 minutes in memory (plus CDN headers in the API handler) with in-flight dedupe.
 */
import {
  SURVIVAL_COHORTS,
  SURVIVAL_DISCLAIMER,
  SURVIVAL_MAX_CREDIBLE_LIQUIDITY_USD,
  SURVIVAL_METHODOLOGY,
  SURVIVAL_PAGE_SIZE,
  SURVIVAL_PAGES_PER_SLICE,
  buildCohort,
  cohortSlices,
  survivalInsight,
  survivalState,
  type CohortCoverage,
  type SurvivalCohortDef,
  type SurvivalPool,
  type SurvivalRadarResponse,
} from "@/lib/vela/survival-radar";
import { COINGECKO_ATTRIBUTION } from "@/lib/vela/token-check";
import { CoinGeckoError, coingeckoConfig, num, parseTime, type CoinGeckoConfig, type FetchJson } from "@/lib/vela/token-check.server";

export const SURVIVAL_CACHE_MS = 30 * 60_000;
export const SURVIVAL_UPSTREAM_TIMEOUT_MS = 8_000;
const CONCURRENCY = 6;

const defaultFetchJson: FetchJson = async (url, headers) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(SURVIVAL_UPSTREAM_TIMEOUT_MS) });
  if (!res.ok) throw new CoinGeckoError(res.status, `CoinGecko ${res.status}`);
  return res.json();
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** One Megafilter page → pools. Included records supply DEX names and base-token identity. */
export function parseMegafilterPage(body: unknown): SurvivalPool[] {
  const root = obj(body);
  const dexNames = new Map<string, string>();
  const tokens = new Map<string, { address: string | null; symbol: string | null }>();
  for (const inc of arr(root.included)) {
    const i = obj(inc);
    const a = obj(i.attributes);
    if (i.type === "dex") dexNames.set(String(i.id), str(a.name) ?? String(i.id));
    if (i.type === "token") tokens.set(String(i.id), { address: str(a.address), symbol: str(a.symbol) });
  }
  const pools: SurvivalPool[] = [];
  for (const item of arr(root.data)) {
    const p = obj(item);
    const a = obj(p.attributes);
    const rel = obj(p.relationships);
    const dexId = str(obj(obj(rel.dex).data).id);
    const baseId = str(obj(obj(rel.base_token).data).id);
    const base = baseId ? tokens.get(baseId) : undefined;
    // Relationship ids look like "solana_<mint>"; only use that when no included token answered.
    const baseFromId = baseId?.startsWith("solana_") ? baseId.slice("solana_".length) : null;
    const tx = obj(obj(a.transactions).h24);
    const rawLiquidity = num(a.reserve_in_usd);
    const liquidityUsd = rawLiquidity !== null && rawLiquidity <= SURVIVAL_MAX_CREDIBLE_LIQUIDITY_USD ? rawLiquidity : null;
    const volume24hUsd = num(obj(a.volume_usd).h24);
    const address = str(a.address) ?? "";
    if (!address) continue;
    pools.push({
      address,
      name: str(a.name) ?? "Pool",
      dexId,
      dexName: dexId ? (dexNames.get(dexId) ?? dexId) : null,
      baseTokenAddress: base?.address ?? baseFromId,
      baseSymbol: base?.symbol ?? null,
      createdAt: parseTime(a.pool_created_at),
      liquidityUsd,
      volume24hUsd,
      buys24h: num(tx.buys),
      sells24h: num(tx.sells),
      fdvUsd: num(a.fdv_usd),
      state: survivalState(liquidityUsd, volume24hUsd),
    });
  }
  return pools;
}

export function megafilterUrl(baseUrl: string, slice: { minHours: number; maxHours: number }, page: number): string {
  const q = new URLSearchParams({
    networks: "solana",
    pool_created_hour_min: String(slice.minHours),
    pool_created_hour_max: String(slice.maxHours),
    sort: "pool_created_at_desc",
    page: String(page),
    include: "base_token,quote_token,dex,network",
  });
  return `${baseUrl}/onchain/pools/megafilter?${q.toString()}`;
}

export class SurvivalUnavailableError extends Error {
  readonly reason: "plan" | "rate_limited" | "unavailable";
  constructor(reason: "plan" | "rate_limited" | "unavailable") {
    super(`SURVIVAL_${reason.toUpperCase()}`);
    this.reason = reason;
  }
}

export type SurvivalDeps = { fetchJson?: FetchJson; config?: CoinGeckoConfig; now?: () => number };

type SliceResult = { pools: SurvivalPool[]; pagesRead: number; truncated: boolean; failed: boolean; status: number };

async function loadSlice(cfg: CoinGeckoConfig, get: FetchJson, slice: { minHours: number; maxHours: number }): Promise<SliceResult> {
  const pools: SurvivalPool[] = [];
  let pagesRead = 0;
  for (let page = 1; page <= SURVIVAL_PAGES_PER_SLICE; page += 1) {
    let body: unknown;
    try {
      body = await get(megafilterUrl(cfg.baseUrl, slice, page), cfg.headers);
    } catch (e) {
      return { pools, pagesRead, truncated: false, failed: pagesRead === 0, status: e instanceof CoinGeckoError ? e.status : 0 };
    }
    pagesRead += 1;
    const rows = parseMegafilterPage(body);
    pools.push(...rows);
    // Raw page length decides "more may exist", not the parsed count (a row without an address is dropped).
    const rawCount = arr(obj(body).data).length;
    if (rawCount < SURVIVAL_PAGE_SIZE) return { pools, pagesRead, truncated: false, failed: false, status: 200 };
    if (page === SURVIVAL_PAGES_PER_SLICE) return { pools, pagesRead, truncated: true, failed: false, status: 200 };
  }
  return { pools, pagesRead, truncated: false, failed: false, status: 200 };
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next;
        next += 1;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

let cached: { at: number; value: SurvivalRadarResponse } | null = null;
let inflight: Promise<SurvivalRadarResponse> | null = null;

export function isSurvivalWarm(now = Date.now()): boolean {
  return Boolean(cached && now - cached.at < SURVIVAL_CACHE_MS) || inflight !== null;
}

export function resetSurvivalCache(): void {
  cached = null;
  inflight = null;
}

export async function loadSurvivalRadar(deps: SurvivalDeps = {}): Promise<SurvivalRadarResponse> {
  const now = deps.now ?? Date.now;
  if (cached && now() - cached.at < SURVIVAL_CACHE_MS) return cached.value;
  if (inflight) return inflight;
  inflight = fetchSurvivalRadar(deps, now).then((value) => {
    cached = { at: now(), value };
    return value;
  });
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

async function fetchSurvivalRadar(deps: SurvivalDeps, now: () => number): Promise<SurvivalRadarResponse> {
  const cfg = deps.config ?? coingeckoConfig();
  // Megafilter is Analyst and above on the paid base. Demo/keyless gets a clean unavailable
  // state instead of 36 doomed calls.
  if (cfg.plan !== "pro") throw new SurvivalUnavailableError("plan");
  const get = deps.fetchJson ?? defaultFetchJson;

  const jobs: { def: SurvivalCohortDef; slice: { minHours: number; maxHours: number } }[] = SURVIVAL_COHORTS.flatMap((def) =>
    cohortSlices(def).map((slice) => ({ def, slice })),
  );
  const results = await mapLimited(jobs, CONCURRENCY, (j) => loadSlice(cfg, get, j.slice));

  if (results.every((r) => r.failed)) {
    const statuses = results.map((r) => r.status);
    if (statuses.some((s) => s === 401 || s === 403)) throw new SurvivalUnavailableError("plan");
    throw new SurvivalUnavailableError(statuses.some((s) => s === 429) ? "rate_limited" : "unavailable");
  }

  const notes: string[] = [];
  const cohorts = SURVIVAL_COHORTS.map((def) => {
    const mine = results.filter((_, i) => jobs[i].def.id === def.id);
    const coverage: CohortCoverage = {
      slicesRequested: mine.length,
      slicesReturned: mine.filter((r) => !r.failed).length,
      pagesRead: mine.reduce((s, r) => s + r.pagesRead, 0),
      truncated: mine.some((r) => r.truncated),
      failedSlices: mine.filter((r) => r.failed).length,
    };
    if (coverage.failedSlices) notes.push(`${def.short}: ${coverage.failedSlices} of ${coverage.slicesRequested} 4-hour slices did not answer, so this cohort is partial.`);
    if (coverage.truncated) notes.push(`${def.short}: at least one slice hit the ${SURVIVAL_PAGES_PER_SLICE}-page budget on a full page. More pools existed in that slice.`);
    return buildCohort(def, mine.flatMap((r) => r.pools), coverage);
  });

  return {
    network: "solana",
    generatedAt: now(),
    cohorts,
    insight: survivalInsight(cohorts),
    coverage: cohorts.some((c) => c.failedSlices > 0) ? "partial" : "full",
    notes,
    methodology: SURVIVAL_METHODOLOGY,
    attribution: COINGECKO_ATTRIBUTION,
    disclaimer: SURVIVAL_DISCLAIMER,
  };
}
