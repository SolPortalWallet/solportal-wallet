// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Values the SPL tokens a transaction sends out of the wallet, in SOL, so the mainnet beta cap
 * covers token drains and not only native SOL. Prices come from SolPortal's /api/prices
 * (Jupiter, server-side); a token that can't be priced is reported as unpriced, and the caller
 * treats it like a failed simulation (explicit confirm) instead of letting it through silently.
 */
import type { TokenChange, TxSummary } from "./summary.ts";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const PRICES_ORIGIN = "https://app.solportalwallet.com";

/** USD per whole token, keyed by mint. Must include SOL_MINT to convert. */
export type UsdPrices = Record<string, number | null | undefined>;
export type TokenOutflow = { outSol: number; unpriced: string[] };

function outflows(changes: TokenChange[]): TokenChange[] {
  return changes.filter((c) => /^-\d+$/.test(c.delta));
}

/** Mints whose outflow needs a price (everything but wrapped SOL). */
export function mintsToPrice(summaries: TxSummary[]): string[] {
  const set = new Set<string>();
  for (const s of summaries) {
    if (!s.simulation.ok) continue;
    for (const c of outflows(s.simulation.tokenChanges)) if (c.mint !== SOL_MINT) set.add(c.mint);
  }
  return [...set];
}

export function tokenOutflowSol(changes: TokenChange[], prices: UsdPrices): TokenOutflow {
  let outSol = 0;
  const unpriced = new Set<string>();
  const solUsd = prices[SOL_MINT];
  for (const c of outflows(changes)) {
    const raw = -BigInt(c.delta);
    if (c.mint === SOL_MINT) {
      outSol += Number(raw) / 1e9;
      continue;
    }
    const usd = prices[c.mint];
    if (c.decimals === undefined || typeof usd !== "number" || !(usd > 0) || typeof solUsd !== "number" || !(solUsd > 0)) {
      unpriced.add(c.mint);
      continue;
    }
    outSol += ((Number(raw) / 10 ** c.decimals) * usd) / solUsd;
  }
  return { outSol, unpriced: [...unpriced] };
}

export type PriceFetcher = (mints: string[]) => Promise<UsdPrices>;

/** GET {origin}/api/prices?mints=… (max 50 per call). Missing prices stay undefined. */
export function pricesFetcher(origin = "", fetchImpl: typeof fetch = (...a) => fetch(...a)): PriceFetcher {
  return async (mints) => {
    const out: UsdPrices = {};
    const all = [...new Set([SOL_MINT, ...mints])];
    for (let i = 0; i < all.length; i += 50) {
      const chunk = all.slice(i, i + 50);
      const res = await fetchImpl(`${origin}/api/prices?mints=${chunk.map(encodeURIComponent).join(",")}`, { cache: "no-store" });
      if (!res.ok) continue;
      const body = (await res.json()) as { prices?: Record<string, { priceUsd?: number | null }> };
      for (const [mint, q] of Object.entries(body.prices ?? {})) out[mint] = q?.priceUsd ?? null;
    }
    return out;
  };
}

/** One TokenOutflow per summary (failed simulations get zero; their own confirm covers them). */
export async function valueSummaries(summaries: TxSummary[], getPrices: PriceFetcher): Promise<TokenOutflow[]> {
  const mints = mintsToPrice(summaries);
  let prices: UsdPrices = {};
  try {
    prices = mints.length ? await getPrices(mints) : {};
  } catch {
    prices = {};
  }
  return summaries.map((s) => (s.simulation.ok ? tokenOutflowSol(s.simulation.tokenChanges, prices) : { outSol: 0, unpriced: [] }));
}
