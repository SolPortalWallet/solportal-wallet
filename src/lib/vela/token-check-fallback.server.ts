// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * CoinGecko backup loader (2026-12-29): DexScreener pairs + Jupiter price
 * for Token Check / chart pool discovery, Birdeye OHLCV for charts.
 * CoinGecko stays first — callers invoke this only after a CoinGecko
 * info/pools failure (or a chart page-2 with zero credited pools).
 *
 * Every upstream call spends the shared budget first (DexScreener 60/min
 * self-cap, Jupiter existing ceiling, Birdeye CU units), answers cache
 * briefly, concurrent asks join one job, and a 429 is a hard stop: no
 * retry, that provider cools down for a minute on this instance, and the
 * caller degrades to honest unknown/dash. Birdeye is optional env only
 * (`BIRDEYE_API_KEY`, server-only, sent only to public-api.birdeye.so);
 * no key = no Birdeye call, ever. `COINGECKO_BACKUP=off` disables the
 * whole fallback (kill switch; CoinGecko-only behaviour returns).
 */
import { env } from "@/lib/env.server";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { headersFor, JUP_BASE } from "@/lib/vela/jupiter-api.server";
import {
  parseBirdeyeCandles,
  parseDexScreenerPairs,
  parseJupiterPrice,
  pickFallbackPrice,
  type DexFallback,
} from "@/lib/vela/token-check-fallback";
import type { CoinCandle, CoinTimeframe } from "@/lib/telegram/coin-chart";

export const FALLBACK_CACHE_MS = 60_000;
export const BIRDEYE_CACHE_MS = 5 * 60_000;
export const FALLBACK_TIMEOUT_MS = 7_000;
const COOLDOWN_MS = 60_000;
const MAX_MEMORY = 500;
/** Birdeye OHLCV compute-unit cost charged per call (<=100 candles tier). */
export const BIRDEYE_OHLCV_CU = 25;

export type TokenCheckFallback = DexFallback & {
  priceSource: "jupiter" | "dexscreener" | null;
  dexscreener: boolean;
  jupiter: boolean;
};

export type FallbackDeps = {
  now?: () => number;
  /** GET JSON; throws {status} or Error on failure. Injectable for tests. */
  fetchJson?: (url: string, headers: Record<string, string>) => Promise<unknown>;
  /** Spend shared budget for a URL; injectable for tests. */
  spend?: (url: string, n: number) => Promise<boolean>;
  readEnv?: (key: string) => string | undefined;
};

class UpstreamError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`upstream ${status}`);
    this.status = status;
  }
}

const defaultFetchJson = async (url: string, headers: Record<string, string>): Promise<unknown> => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(FALLBACK_TIMEOUT_MS) });
  if (!res.ok) throw new UpstreamError(res.status);
  return res.json();
};

const cache = new Map<string, { at: number; value: TokenCheckFallback }>();
const inflight = new Map<string, Promise<TokenCheckFallback>>();
const birdeyeCache = new Map<string, { at: number; candles: CoinCandle[] }>();
const cooldownUntil = new Map<string, number>();

export function resetFallbackCache(): void {
  cache.clear();
  inflight.clear();
  birdeyeCache.clear();
  cooldownUntil.clear();
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  if (map.size >= MAX_MEMORY) map.delete(map.keys().next().value as K);
  map.set(key, value);
}

const statusOf = (e: unknown): number =>
  e instanceof UpstreamError ? e.status : typeof (e as { status?: unknown })?.status === "number" ? (e as { status: number }).status : 0;

/** One budgeted, cooldown-aware GET. Null on budget denial/cooldown/failure; 429 arms cooldown, never retries. */
async function budgetedGet(
  provider: string,
  url: string,
  headers: Record<string, string>,
  cost: number,
  deps: FallbackDeps,
  now: () => number,
): Promise<unknown | null> {
  if ((cooldownUntil.get(provider) ?? 0) > now()) return null;
  const spend = deps.spend ?? ((u: string, n: number) => spendUpstream(u, n, now()));
  if (!(await spend(url, cost).catch(() => false))) return null;
  try {
    return await (deps.fetchJson ?? defaultFetchJson)(url, headers);
  } catch (e) {
    if (statusOf(e) === 429) cooldownUntil.set(provider, now() + COOLDOWN_MS);
    return null;
  }
}

const EMPTY: TokenCheckFallback = {
  pools: [], name: null, symbol: null, imageUrl: null,
  priceUsd: null, fdvUsd: null, marketCapUsd: null,
  priceSource: null, dexscreener: false, jupiter: false,
};

export async function loadTokenCheckFallback(mint: string, deps: FallbackDeps = {}): Promise<TokenCheckFallback> {
  const read = deps.readEnv ?? env;
  if (read("COINGECKO_BACKUP")?.toLowerCase() === "off") return EMPTY;
  const now = deps.now ?? Date.now;
  const hit = cache.get(mint);
  if (hit && now() - hit.at < FALLBACK_CACHE_MS) return hit.value;
  const running = inflight.get(mint);
  if (running) return running;
  const job = (async (): Promise<TokenCheckFallback> => {
    const dexUrl = `https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`;
    const jupUrl = `${JUP_BASE}/price/v3?ids=${encodeURIComponent(mint)}`;
    const [dexBody, jupBody] = await Promise.all([
      budgetedGet("dexscreener", dexUrl, { accept: "application/json" }, 1, deps, now),
      budgetedGet("jupiter", jupUrl, headersFor(jupUrl), 1, deps, now),
    ]);
    const dex = dexBody !== null ? parseDexScreenerPairs(dexBody, mint, now()) : null;
    const jupiterUsd = jupBody !== null ? parseJupiterPrice(jupBody, mint) : null;
    const picked = pickFallbackPrice(jupiterUsd, dex?.priceUsd ?? null);
    const value: TokenCheckFallback = {
      pools: dex?.pools ?? [],
      name: dex?.name ?? null,
      symbol: dex?.symbol ?? null,
      imageUrl: dex?.imageUrl ?? null,
      priceUsd: picked.priceUsd,
      fdvUsd: dex?.fdvUsd ?? null,
      marketCapUsd: dex?.marketCapUsd ?? null,
      priceSource: picked.source,
      dexscreener: dexBody !== null,
      jupiter: jupiterUsd !== null,
    };
    // Only a real DexScreener answer is cached; a busy/429 blank must not
    // be remembered as "no pools" for the next minute.
    if (value.dexscreener) setBounded(cache, mint, { at: now(), value });
    return value;
  })().finally(() => inflight.delete(mint));
  inflight.set(mint, job);
  return job;
}

const BIRDEYE_TYPE: Record<CoinTimeframe, string> = { "15m": "15m", "1H": "1H", "4H": "4H", "1D": "1D" };

/**
 * Birdeye candles for one exact mint, only when BIRDEYE_API_KEY is set.
 * Null = not configured / budget / cooldown / failure (caller dashes);
 * [] = Birdeye answered with no usable candles.
 */
export async function loadBirdeyeCandles(
  mint: string,
  tf: CoinTimeframe,
  limit: number,
  deps: FallbackDeps = {},
): Promise<CoinCandle[] | null> {
  const read = deps.readEnv ?? env;
  if (read("COINGECKO_BACKUP")?.toLowerCase() === "off") return null;
  const key = read("BIRDEYE_API_KEY")?.trim();
  if (!key) return null;
  const now = deps.now ?? Date.now;
  const cacheKey = `${mint}:${tf}`;
  const hit = birdeyeCache.get(cacheKey);
  if (hit && now() - hit.at < BIRDEYE_CACHE_MS) return hit.candles;
  const to = Math.floor(now() / 1000);
  const spanSec = tf === "15m" ? 15 * 60 : tf === "1H" ? 3600 : tf === "4H" ? 4 * 3600 : 86_400;
  const from = to - spanSec * (limit + 2);
  const url = `https://public-api.birdeye.so/defi/ohlcv?address=${encodeURIComponent(mint)}&type=${BIRDEYE_TYPE[tf]}&time_from=${from}&time_to=${to}`;
  const body = await budgetedGet(
    "birdeye",
    url,
    { accept: "application/json", "x-chain": "solana", "X-API-KEY": key },
    BIRDEYE_OHLCV_CU,
    deps,
    now,
  );
  if (body === null) return null;
  const candles = parseBirdeyeCandles(body, limit, now());
  if (candles.length) setBounded(birdeyeCache, cacheKey, { at: now(), candles });
  return candles;
}
