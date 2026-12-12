// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana Survival Radar (Long Tail hackathon, Analytics, Data & Media; built Dec 11 2026).
 *
 * A market-wide data story, deliberately separate from Token Check (one token, Consumer Apps)
 * and from the older GeckoTerminal Market/memecoin feed. The server
 * (survival-radar.server.ts) reads CoinGecko's on-chain Megafilter for the `solana` network;
 * this file is the pure, unit-tested cohort maths. No wallet data, no tracking, no buy signal.
 *
 * Honesty rules baked in here:
 *  - The denominator is pools CoinGecko Megafilter still returns for a stated age window,
 *    never "every Solana launch". CoinGecko does not guarantee a total count, archive
 *    completeness, or retention of inactive pools.
 *  - Each 24-hour cohort window is split into six 4-hour slices and each slice reads at most
 *    two creation-descending pages, so a capped result is a systematic age-sliced sample —
 *    never random, never complete — and truncation is reported per cohort.
 *  - States use current liquidity and 24h volume only. CoinGecko documents no initial
 *    liquidity, so nothing here claims a decline from launch. Missing data stays unknown.
 */
import { COINGECKO_ATTRIBUTION } from "@/lib/vela/token-check";

export { COINGECKO_ATTRIBUTION };

export const SURVIVAL_DISCLAIMER =
  "Analytics, not financial advice. Survival states are SolPortal's own labels from current liquidity and 24h volume; they are not CoinGecko fields, a safety grade, or a reason to buy anything.";

/** Transparent thresholds, shown in the UI and README. */
export const SURVIVAL_THRESHOLDS = {
  aliveLiquidityUsd: 10_000,
  aliveVolume24hUsd: 1_000,
  dormantLiquidityUsd: 1_000,
  dormantVolume24hUsd: 10,
} as const;

export const SURVIVAL_SLICE_HOURS = 4;
export const SURVIVAL_PAGES_PER_SLICE = 2;
export const SURVIVAL_PAGE_SIZE = 20;
/** CoinGecko CLMM reserves can be implausibly inflated (seen live Dec 11: a $5.9B pool).
 *  A single Solana DEX pool above this is treated as unknown liquidity, never as money. */
export const SURVIVAL_MAX_CREDIBLE_LIQUIDITY_USD = 1_000_000_000;

export type SurvivalCohortId = "day" | "week" | "month";
export type SurvivalState = "alive" | "thin" | "dormant" | "unknown";

export type SurvivalCohortDef = {
  id: SurvivalCohortId;
  label: string;
  short: string;
  /** pool_created_hour_min / max for the whole cohort window. */
  minHours: number;
  maxHours: number;
  windowText: string;
};

/**
 * Predeclared windows. CoinGecko's docs do not say whether the hour bounds are inclusive,
 * so the UI says "about" and dedupe by pool address absorbs any boundary overlap.
 */
export const SURVIVAL_COHORTS: SurvivalCohortDef[] = [
  { id: "day", label: "Launched in the last 24 hours", short: "24h", minHours: 0, maxHours: 24, windowText: "pools created about 0–24 hours ago" },
  { id: "week", label: "Launched 7 days ago", short: "7d", minHours: 168, maxHours: 192, windowText: "pools created about 168–192 hours ago (7–8 days)" },
  { id: "month", label: "Launched 30 days ago", short: "30d", minHours: 720, maxHours: 744, windowText: "pools created about 720–744 hours ago (30–31 days)" },
];

/** Six 4-hour slices across a cohort's 24-hour window, oldest slice last. */
export function cohortSlices(def: SurvivalCohortDef): { minHours: number; maxHours: number }[] {
  const slices: { minHours: number; maxHours: number }[] = [];
  for (let start = def.minHours; start < def.maxHours; start += SURVIVAL_SLICE_HOURS) {
    slices.push({ minHours: start, maxHours: Math.min(start + SURVIVAL_SLICE_HOURS, def.maxHours) });
  }
  return slices;
}

export type SurvivalPool = {
  address: string;
  name: string;
  dexId: string | null;
  dexName: string | null;
  baseTokenAddress: string | null;
  baseSymbol: string | null;
  createdAt: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  fdvUsd: number | null;
  state: SurvivalState;
};

export function survivalState(liquidityUsd: number | null, volume24hUsd: number | null): SurvivalState {
  if (liquidityUsd === null || volume24hUsd === null) return "unknown";
  if (liquidityUsd < SURVIVAL_THRESHOLDS.dormantLiquidityUsd || volume24hUsd < SURVIVAL_THRESHOLDS.dormantVolume24hUsd) return "dormant";
  if (liquidityUsd >= SURVIVAL_THRESHOLDS.aliveLiquidityUsd && volume24hUsd >= SURVIVAL_THRESHOLDS.aliveVolume24hUsd) return "alive";
  return "thin";
}

export const STATE_LABEL: Record<SurvivalState, string> = {
  alive: "Alive",
  thin: "Thin",
  dormant: "Dead or dormant",
  unknown: "Unknown",
};

/** Dedupe by exact pool address (Solana addresses are case-sensitive); first copy wins. */
export function dedupePools(pools: SurvivalPool[]): SurvivalPool[] {
  const seen = new Set<string>();
  const out: SurvivalPool[] = [];
  for (const p of pools) {
    if (!p.address || seen.has(p.address)) continue;
    seen.add(p.address);
    out.push(p);
  }
  return out;
}

export function median(values: number[]): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export type DexBreakdown = { dexId: string; dexName: string; pools: number; alive: number; alivePct: number | null; liquidityUsd: number };

export type CohortReport = {
  id: SurvivalCohortId;
  label: string;
  short: string;
  windowText: string;
  minHours: number;
  maxHours: number;
  /** Pools in the deduped sample. */
  sampleSize: number;
  slicesRequested: number;
  slicesReturned: number;
  pagesRead: number;
  /** True when any slice hit the page budget on a full page, so more pools existed in that slice. */
  truncated: boolean;
  failedSlices: number;
  counts: Record<SurvivalState, number>;
  /** Percent of the whole sample, unknowns included, so the four states sum to 100. */
  percents: Record<SurvivalState, number | null>;
  medianLiquidityUsd: number | null;
  medianVolume24hUsd: number | null;
  knownLiquidityUsd: number;
  /** Share of known sample liquidity held by the largest pool / ten largest pools. */
  largestPoolSharePct: number | null;
  top10SharePct: number | null;
  dexes: DexBreakdown[];
  pools: SurvivalPool[];
};

export type CohortCoverage = { slicesRequested: number; slicesReturned: number; pagesRead: number; truncated: boolean; failedSlices: number };

export function buildCohort(def: SurvivalCohortDef, rawPools: SurvivalPool[], coverage: CohortCoverage): CohortReport {
  const pools = dedupePools(rawPools);
  const counts: Record<SurvivalState, number> = { alive: 0, thin: 0, dormant: 0, unknown: 0 };
  for (const p of pools) counts[p.state] += 1;
  const pct = (n: number) => (pools.length ? (n / pools.length) * 100 : null);
  const liquidities = pools.map((p) => p.liquidityUsd).filter((v): v is number => v !== null && v >= 0);
  const volumes = pools.map((p) => p.volume24hUsd).filter((v): v is number => v !== null && v >= 0);
  const knownLiquidityUsd = liquidities.reduce((s, v) => s + v, 0);
  const sorted = [...liquidities].sort((a, b) => b - a);
  const share = (n: number) => (knownLiquidityUsd > 0 ? (sorted.slice(0, n).reduce((s, v) => s + v, 0) / knownLiquidityUsd) * 100 : null);

  const byDex = new Map<string, DexBreakdown>();
  for (const p of pools) {
    if (!p.dexId) continue; // documented DEX identifiers only; never guessed from names or suffixes
    const row = byDex.get(p.dexId) ?? { dexId: p.dexId, dexName: p.dexName ?? p.dexId, pools: 0, alive: 0, alivePct: null, liquidityUsd: 0 };
    row.pools += 1;
    if (p.state === "alive") row.alive += 1;
    row.liquidityUsd += p.liquidityUsd ?? 0;
    byDex.set(p.dexId, row);
  }
  const dexes = [...byDex.values()]
    .map((d) => ({ ...d, alivePct: d.pools ? (d.alive / d.pools) * 100 : null }))
    .sort((a, b) => b.pools - a.pools || b.liquidityUsd - a.liquidityUsd)
    .slice(0, 6);

  return {
    id: def.id,
    label: def.label,
    short: def.short,
    windowText: def.windowText,
    minHours: def.minHours,
    maxHours: def.maxHours,
    sampleSize: pools.length,
    ...coverage,
    counts,
    percents: { alive: pct(counts.alive), thin: pct(counts.thin), dormant: pct(counts.dormant), unknown: pct(counts.unknown) },
    medianLiquidityUsd: median(liquidities),
    medianVolume24hUsd: median(volumes),
    knownLiquidityUsd,
    largestPoolSharePct: share(1),
    top10SharePct: share(10),
    dexes,
    pools,
  };
}

export function pct1(v: number | null): string {
  return v === null ? "—" : `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10}%`;
}

export function usd0(v: number | null): string {
  if (v === null) return "—";
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(v >= 10_000 ? 0 : 1)}k`;
  return `$${Math.round(v)}`;
}

/**
 * Deterministic plain-English insight from the returned numbers only. It never hardcodes
 * "most launches die": every sentence is chosen by what this sample actually shows.
 */
export function survivalInsight(cohorts: CohortReport[]): string[] {
  const day = cohorts.find((c) => c.id === "day");
  const week = cohorts.find((c) => c.id === "week");
  const month = cohorts.find((c) => c.id === "month");
  const lines: string[] = [];
  if (month?.sampleSize) {
    lines.push(
      `Of the ${month.sampleSize} pools CoinGecko still returns from about 30 days ago, ${pct1(month.percents.alive)} are alive by our thresholds, ${pct1(month.percents.thin)} are thin and ${pct1(month.percents.dormant)} are dead or dormant.`,
    );
  }
  if (day?.percents.alive != null && month?.percents.alive != null && day.sampleSize && month.sampleSize) {
    const gap = month.percents.alive - day.percents.alive;
    if (Math.abs(gap) < 2) lines.push("The 30-day sample's alive share is about the same as today's, so this snapshot does not show a survival cliff on its own.");
    else if (gap < 0) lines.push(`The alive share is ${pct1(Math.abs(gap))} lower in the 30-day sample than in today's. Different launch days, not the same pools followed over time, so read it as a comparison, not a death rate.`);
    else lines.push(`The alive share is actually ${pct1(gap)} higher in the 30-day sample than in today's. Pools that vanish from the API are not in either denominator, which can flatter older cohorts.`);
  }
  if (week?.medianLiquidityUsd != null && week.sampleSize) {
    lines.push(`The typical (median) 7-day pool in the sample holds ${usd0(week.medianLiquidityUsd)} of liquidity and did ${usd0(week.medianVolume24hUsd)} of volume in 24 hours. Medians, not averages, so one huge pool cannot dress up the rest.`);
  }
  const focus = month?.sampleSize ? month : day;
  if (focus?.top10SharePct != null && focus.sampleSize > 10) {
    lines.push(`Money is concentrated: the 10 largest pools hold ${pct1(focus.top10SharePct)} of all known liquidity in the ${focus.short} sample.`);
  }
  if (cohorts.some((c) => c.truncated)) lines.push("At least one 4-hour slice hit the page budget, so these are systematic samples of busy windows, not a census.");
  return lines;
}

export type SurvivalRadarResponse = {
  network: "solana";
  generatedAt: number;
  cohorts: CohortReport[];
  insight: string[];
  /** "full" only when every slice answered; truncation is reported separately per cohort. */
  coverage: "full" | "partial";
  notes: string[];
  methodology: string[];
  attribution: typeof COINGECKO_ATTRIBUTION;
  disclaimer: string;
};

export const SURVIVAL_METHODOLOGY: string[] = [
  "Source: CoinGecko on-chain Megafilter (GET /onchain/pools/megafilter), networks=solana, sorted pool_created_at_desc, with base token, quote token, DEX and network included. Megafilter is an Analyst-plan-and-above endpoint. No other market API feeds this page.",
  "Cohorts are predeclared age windows: about 0–24 hours, 168–192 hours (7–8 days) and 720–744 hours (30–31 days) since pool creation. CoinGecko does not document whether the hour bounds are inclusive.",
  "No liquidity or volume floor is sent in the denominator queries, so dead pools are not filtered out before counting.",
  "Each 24-hour window is split into six 4-hour slices. Each slice reads at most 2 pages of up to 20 pools, newest first. A slice that ends on a full page is marked truncated. The result is a systematic age-sliced sample, never random and never complete.",
  "The denominator is pools CoinGecko Megafilter still returns for the stated window, deduped by exact pool address. It is not every Solana launch: CoinGecko guarantees no total count, archive completeness, or retention of inactive pools, and one token can have several pools.",
  "States use current data only. Alive: at least $10,000 liquidity and at least $1,000 of 24h volume. Dead or dormant: under $1,000 liquidity or under $10 of 24h volume. Thin: in between. Unknown: liquidity or volume missing. CoinGecko documents no initial liquidity, so no decline-from-launch is calculated.",
  "Cohorts are different launch days compared side by side, not the same pools followed over time. Older cohorts can look healthier than reality if dead pools stop being returned.",
  "A single-pool liquidity above $1B is treated as unknown: CoinGecko CLMM reserves can be implausibly inflated, and one fake reserve must not poison medians or concentration.",
  "DEX breakdowns use CoinGecko's documented DEX identifiers only. Launchpads are never guessed from token names or address suffixes.",
];

/** Shareable daily report text. Numbers only from the response; attribution included. */
export function dailyReportText(result: SurvivalRadarResponse, url = "https://app.solportalwallet.com/survival-radar"): string {
  const lines = ["Solana Survival Radar — today's Long Tail"];
  for (const c of result.cohorts) {
    lines.push(
      c.sampleSize
        ? `${c.short}: ${c.sampleSize} pools sampled · ${pct1(c.percents.alive)} alive · ${pct1(c.percents.thin)} thin · ${pct1(c.percents.dormant)} dead or dormant · median liquidity ${usd0(c.medianLiquidityUsd)}${c.truncated ? " · sample truncated" : ""}`
        : `${c.short}: no pools returned`,
    );
  }
  if (result.insight[0]) lines.push(result.insight[0]);
  lines.push("Pools CoinGecko still returns for each age window, not every Solana launch. Not financial advice.");
  lines.push(`Data provided by CoinGecko · ${url}`);
  return lines.join("\n");
}
