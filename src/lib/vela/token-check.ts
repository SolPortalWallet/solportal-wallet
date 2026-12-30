// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Token Check ("Check before you swap"): shared types and the plain-English verdict.
 *
 * The server
 * (token-check.server.ts) reads CoinGecko's on-chain API for the `solana` network and
 * normalises it into `TokenCheckData`; `buildVerdict` turns that into "Looks OK",
 * "Be careful" or "High risk" with a few short reasons a newcomer can read.
 *
 * Pure: no fetches, no env, safe to import on the client and in tests.
 */
import { isSolanaAddress } from "@/lib/vela/address";

export const COINGECKO_ATTRIBUTION = { text: "Data provided by CoinGecko", url: "https://www.coingecko.com/en/api?utm_source=solportal&utm_medium=referral" } as const;

export type TokenCheckLevel = "ok" | "careful" | "high" | "unknown";
export type ReasonSeverity = "good" | "info" | "warn" | "danger";
export type AuthorityFlag = "yes" | "no" | null;

export type TokenCheckPool = {
  address: string;
  name: string;
  dex: string | null;
  liquidityUsd: number | null;
  createdAt: number | null;
  volume24hUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  priceChange24hPct: number | null;
  /** Three-state venue class. Unknown never feeds simple-pool math. */
  poolKind?: "concentrated" | "simple" | "unknown";
  /**
   * Both pool tokens have a CoinGecko coin id (or are an exact known SOL/USDC/USDT mint).
   * Identity only: the pool payload has no side balances, so this never proves depth.
   */
  bothTokensCoinGeckoListed?: boolean;
  counterpartyMint?: string | null;
  /** Pool relationships proved exactly one side is the mint being checked, the
   *  other side a different valid mint. Missing is never "we are base". */
  namesCheckedMint?: boolean;
  /** The exact counterparty mint (never its symbol) had a CoinGecko coin id in
   *  a matching included token row. Exact known mints are derived separately. */
  counterpartyCoinGeckoListed?: boolean;
  /** Provider that reported this pool row. Absent = CoinGecko (legacy). */
  source?: "coingecko" | "dexscreener";
};

export type TokenCheckHolder = { address: string; label: string | null; pct: number };

/**
 * The mint account itself, read from Solana RPC (not CoinGecko): which token program
 * owns it, and for Token-2022 which extensions are present. `unchecked` names any
 * extension this code does not know how to read, so it can block an unqualified
 * "Looks OK" instead of being silently ignored. Null on the data means the mint
 * account could not be read at all.
 */
export type TokenCheckMintCheck = {
  program: "spl-token" | "token-2022";
  extensions: string[];
  risks: { key: string; severity: "warn" | "danger"; title: string; detail: string }[];
  unchecked: string[];
};

export type TokenCheckTrades = {
  /**
   * "pool" = trades fetched from one exact pool (see `poolAddress`). "token" is the
   * legacy token-wide shape only: unknown pools can be in it, so it is never verdict
   * or flow evidence and the loader no longer fetches it.
   */
  source: "token" | "pool";
  /** Exact pool the trades were fetched from. Missing is never credited evidence. */
  poolAddress?: string;
  count: number;
  buys: number;
  sells: number;
  buyUsd: number;
  sellUsd: number;
  /** Oldest and newest trade in the sample (ms). */
  fromMs: number | null;
  toMs: number | null;
};

export type TokenCheckData = {
  address: string;
  name: string | null;
  symbol: string | null;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  /** GeckoTerminal trust score, 0–100. */
  gtScore: number | null;
  mintAuthority: AuthorityFlag;
  freezeAuthority: AuthorityFlag;
  isHoneypot: "yes" | "no" | "unknown" | null;
  /** Mint program + Token-2022 extension check from Solana RPC; null when unread. */
  mintCheck: TokenCheckMintCheck | null;
  holderCount: number | null;
  /** % of supply held by the 10 largest holders. */
  top10Pct: number | null;
  top10Source: "top_holders" | "info" | null;
  topHolders: TokenCheckHolder[] | null;
  pools: TokenCheckPool[];
  trades: TokenCheckTrades | null;
  /** Which provider supplied pools/price: CoinGecko first, DexScreener backup. Absent = CoinGecko (legacy). */
  marketSource?: "coingecko" | "dexscreener";
};

export type TokenCheckReason = { key: string; severity: ReasonSeverity; title: string; detail: string };

export type TokenCheckVerdict = {
  level: TokenCheckLevel;
  label: string;
  summary: string;
  reasons: TokenCheckReason[];
};

/** Which CoinGecko endpoints answered. Anything false was unavailable on this plan or failed. */
export type TokenCheckSources = {
  info: boolean;
  pools: boolean;
  topHolders: boolean;
  trades: boolean;
  /** Solana RPC mint account (program + Token-2022 extensions). */
  mintAccount: boolean;
  /** Backup providers that actually answered (absent on CoinGecko-only checks). */
  dexscreener?: boolean;
  jupiter?: boolean;
};

export type TokenCheckResponse = {
  address: string;
  network: "solana";
  generatedAt: number;
  plan: "pro" | "demo" | "keyless";
  data: TokenCheckData;
  verdict: TokenCheckVerdict;
  sources: TokenCheckSources;
  /** Plain notes about data that couldn't be read (shown in the details sheet). */
  notes: string[];
  attribution: typeof COINGECKO_ATTRIBUTION;
  /** Attribution for every provider whose data is in this answer, in use order. */
  attributions?: { text: string; url: string }[];
  disclaimer: string;
};

/**
 * Circle's official Solana USDC mint (developers.circle.com/stablecoins/usdc-contract-addresses).
 * Identity is this exact, case-sensitive mint only — never a symbol, name or CoinGecko id,
 * so a fake "USDC" gets nothing from it.
 */
export const OFFICIAL_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/** Exact mints whose identity needs no CoinGecko coin id in the pool row. Never symbols. */
export const TOKEN_CHECK_KNOWN_MINTS = new Set([
  "So11111111111111111111111111111111111111112",
  OFFICIAL_USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
]);

/**
 * Venue class from the provider dex id/name (Solana dex list checked 2026-12-13:
 * plain `meteora` is the DLMM venue; Byreal, PancakeSwap V3 and DeFiTuna are
 * concentrated too). Only known constant-product venues are "simple"; bonding
 * curves, order books, missing and unknown venues stay unknown and never feed
 * simple-pool exit math.
 */
const CONCENTRATED_DEX_IDS = new Set(["raydium-clmm", "orca", "meteora", "meteora-dlmm-pro", "saros-dlmm", "byreal", "pancakeswap-v3-solana", "defituna"]);
const SIMPLE_DEX_IDS = new Set(["raydium", "pumpswap", "saros-amm"]);
export function tokenCheckPoolKind(dexId: string | null, dexName: string | null): "concentrated" | "simple" | "unknown" {
  const id = (dexId ?? "").toLowerCase();
  if (CONCENTRATED_DEX_IDS.has(id)) return "concentrated";
  if (SIMPLE_DEX_IDS.has(id)) return "simple";
  const name = (dexName ?? "").trim();
  if (/^(?:meteora|orca|byreal|defituna)$/i.test(name) || /(?:^|[^a-z])(?:clmm|dlmm)(?:[^a-z]|$)|whirlpool|concentrated|pancakeswap v3/i.test(name)) return "concentrated";
  return "unknown";
}
export const isOfficialUsdc = (d: TokenCheckData): boolean => d.address === OFFICIAL_USDC_MINT;

/**
 * CoinGecko returns no honeypot answer for official USDC (seen live 2026-12-13), which made
 * the plain SOL -> USDC swap say "Be careful" for that one missing field. The gap is excused
 * only for the exact Circle mint whose mint account was actually read as an ordinary SPL mint
 * with no risks or unchecked extensions. This is not a whitelist and not a safe claim:
 * coverage still lists the honeypot check as missing, a "yes" answer still dangers, Circle's
 * mint/freeze controls are still stated, and every other missing or bad check still warns.
 */
export function officialUsdcHoneypotGap(d: TokenCheckData): boolean {
  return isOfficialUsdc(d) && d.isHoneypot !== "yes" && d.isHoneypot !== "no" &&
    d.mintCheck?.program === "spl-token" && d.mintCheck.risks.length === 0 && d.mintCheck.unchecked.length === 0;
}

/**
 * CoinGecko pool rows for official USDC can all fail the credited identity/reserve filters
 * on a given check (seen live 2026-12-21), which made SOL -> USDC say "Be careful — No
 * credited pool depth" for CoinGecko data drift, not USDC illiquidity. Excused only for the
 * exact Circle mint read as an ordinary SPL mint with no risks/unchecked extensions, and
 * only when no credited depth was found: coverage still lists the pool fields missing, a
 * credited thin pool still warns, and a fake USDC (wrong mint) still warns.
 */
export function officialUsdcPoolGap(d: TokenCheckData): boolean {
  return isOfficialUsdc(d) &&
    d.mintCheck?.program === "spl-token" && d.mintCheck.risks.length === 0 && d.mintCheck.unchecked.length === 0 &&
    totalLiquidity(creditedPools(d.pools)) === null;
}

export const TOKEN_CHECK_DISCLAIMER = "A quick safety check from public market data, not financial advice. A token can look fine and still lose value.";

export const LEVEL_LABEL: Record<TokenCheckLevel, string> = {
  ok: "Looks OK",
  careful: "Be careful",
  high: "High risk",
  unknown: "Couldn't check",
};

// ---------- formatting ----------

export function usdShort(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${trim(value / 1e9)}B`;
  if (abs >= 1e6) return `$${trim(value / 1e6)}M`;
  if (abs >= 1e4) return `$${Math.round(value / 1e3).toLocaleString("en-US")}K`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

function trim(n: number): string {
  return n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, "");
}

export function ageText(ms: number): string {
  const days = ms / 86_400_000;
  if (days < 1) {
    const hours = Math.max(1, Math.round(ms / 3_600_000));
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  if (days < 60) {
    const d = Math.floor(days);
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  if (days < 730) {
    const m = Math.floor(days / 30.4);
    return `${m} month${m === 1 ? "" : "s"}`;
  }
  return `${(days / 365).toFixed(1).replace(/\.0$/, "")} years`;
}

export function pctText(value: number): string {
  if (value >= 10) return `${Math.round(value)}%`;
  return `${value.toFixed(1).replace(/\.0$/, "")}%`;
}

// ---------- maths ----------

/** Example trade size used to explain thin liquidity. */
export const EXAMPLE_BUY_USD = 500;

/**
 * Rough price move from a buy of `buyUsd` into a simple 50/50 constant-product pool holding
 * `liquidityUsd` in total. Concentrated-liquidity pools can move more or less; it's an
 * illustration for newcomers, labelled "about".
 */
export function estimatedPriceMovePct(liquidityUsd: number, buyUsd = EXAMPLE_BUY_USD): number {
  if (!(liquidityUsd > 0)) return Infinity;
  const side = liquidityUsd / 2;
  return (((side + buyUsd) / side) ** 2 - 1) * 100;
}

/**
 * CoinGecko can return concentrated-liquidity reserves valued from a manipulated or
 * worthless counterpart token (seen live 2026-12-11: several multi-billion-dollar
 * USDC CLMM pools). Depth needs trading evidence before it may drive a verdict or
 * an exit estimate. This is deliberately conservative and token-agnostic
 * (audit 2026-12-12 M-A1):
 *
 * - no usable positive reserve, or no known 24h volume: never retained, at any
 *   size. A missing figure is not evidence, so a null-reserve or activity-less
 *   pool cannot supply liquidity, age, activity, price or FDV either;
 * - under $100K with known volume: retained, so thin/new tokens stay visible
 *   and warned;
 * - $100K-$1M: quarantined when 24h volume is <= $100 unless known buys+sells
 *   show real activity (more than 2);
 * - $1M+: 24h volume must be at least 0.1% of reserve;
 * - $10M+: at least 0.2%, and at least 10 trades when counts are known;
 * - $100M+: at least 0.5%; $1B+: at least 1% (same trade-count rule).
 *
 * Wash trading can still manufacture volume and counts, so this removes
 * unsupported reserves; it does not prove a retained pool is genuine. User copy
 * therefore says "retained after the reserve filter", never "credible".
 * Jetton Check reuses the same floors for TON pools.
 *
 * Concentrated liquidity gets one harder rule (seen live 2026-12-13: a 16-hour
 * NBR/USDC CLMM read $236M on about $3M / 62 trades, while public sources put it
 * under $10K). CoinGecko's pool row carries only total `reserve_in_usd` — no side
 * balances and no in-range depth — so a one-sided or out-of-range deposit of an
 * unlisted token, valued at the pool's own price, can invent the reserve, and
 * manufactured volume must not vouch for it. A concentrated reserve of $100K+ is
 * therefore credited only when both tokens are CoinGecko-listed (or exact known
 * SOL/USDC/USDT mints), at any volume or trade count. One thin unlisted
 * concentrated pool stays visible and warned (selection below keeps only the
 * largest, so many sub-$100K spoofs cannot aggregate into deep liquidity), and
 * no flagged concentrated total feeds simple-pool exit math.
 */
export function isReserveSupportedByTrading(pool: {
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  buys24h?: number | null;
  sells24h?: number | null;
  poolKind?: TokenCheckPool["poolKind"];
  bothTokensCoinGeckoListed?: boolean;
}): boolean {
  const reserve = pool.liquidityUsd;
  if (reserve === null || !Number.isFinite(reserve) || reserve <= 0) return false;
  if (pool.poolKind === "concentrated" && !pool.bothTokensCoinGeckoListed && reserve >= 100_000) return false;
  const volume = pool.volume24hUsd !== null && Number.isFinite(pool.volume24hUsd) && pool.volume24hUsd >= 0 ? pool.volume24hUsd : null;
  if (volume === null) return false;
  if (reserve < 100_000) return true;
  const trades =
    (pool.buys24h ?? null) === null && (pool.sells24h ?? null) === null
      ? null
      : Math.max(0, pool.buys24h ?? 0) + Math.max(0, pool.sells24h ?? 0);
  // Near-zero volume needs known trade counts to stay; missing counts are not support.
  if (reserve < 1_000_000) return volume > 100 || (trades !== null && trades > 2);
  const requiredShare = reserve >= 1_000_000_000 ? 0.01 : reserve >= 100_000_000 ? 0.005 : reserve >= 10_000_000 ? 0.002 : 0.001;
  if (volume < reserve * requiredShare) return false;
  return !(reserve >= 10_000_000 && trades !== null && trades < 10);
}

/**
 * One GeckoTerminal pool's display stats for coin detail (Joe,
 * 2026-12-30): reserve counts only when real trading supports it (the
 * spoof-pool rule above — billions claimed on near-zero volume dash),
 * and 24h transactions need BOTH buy and sell counts, summed, > 0.
 * Zero/missing is null = honest dash, never a fake 0. Callers prove
 * the pool's identity first (exact pinned contract on a proven side);
 * this only judges the numbers.
 */
export function geckoPoolDisplayStats(input: {
  reserveUsd: number | null;
  volume24hUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
}): { poolLiquidityUsd: number | null; txns24h: number | null } {
  const count = (v: number | null): number | null =>
    v !== null && Number.isFinite(v) && v >= 0 && v <= 1e8 ? v : null;
  const buys = count(input.buys24h);
  const sells = count(input.sells24h);
  const txns24h = buys !== null && sells !== null && buys + sells > 0 ? buys + sells : null;
  const reserve =
    input.reserveUsd !== null && Number.isFinite(input.reserveUsd) && input.reserveUsd > 0 && input.reserveUsd <= 1e12
      ? input.reserveUsd
      : null;
  const poolLiquidityUsd =
    reserve !== null &&
    isReserveSupportedByTrading({
      liquidityUsd: reserve,
      volume24hUsd: input.volume24hUsd,
      buys24h: buys,
      sells24h: sells,
    })
      ? reserve
      : null;
  return { poolLiquidityUsd, txns24h };
}

export type CrediblePoolSelection = { credible: TokenCheckPool[]; excluded: TokenCheckPool[]; duplicates: number };

/**
 * Pools retained for display after the identity and reserve filters.
 * (`credible` is the historical field name; user copy says "retained after the
 * reserve filter".) A row must name the exact mint checked and carry a valid
 * 32-byte Solana pool address; any other string is not an identity. Rows are
 * deduped by pool address first — the first row for an address wins, later
 * copies never add depth.
 */
export function crediblePoolSelection(pools: TokenCheckPool[]): CrediblePoolSelection {
  const seen = new Set<string>();
  const credible: TokenCheckPool[] = [];
  const excluded: TokenCheckPool[] = [];
  let duplicates = 0;
  for (const pool of pools) {
    const address = pool.address.trim();
    if (address) {
      if (seen.has(address)) {
        duplicates += 1;
        continue;
      }
      seen.add(address);
    }
    if (address && isSolanaAddress(address) && pool.namesCheckedMint === true && isReserveSupportedByTrading(pool)) credible.push(pool);
    else excluded.push(pool);
  }
  const thinUnlisted = credible.filter((p) => p.poolKind === "concentrated" && !p.bothTokensCoinGeckoListed);
  if (thinUnlisted.length > 1) {
    const keep = [...thinUnlisted].sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))[0];
    for (const p of thinUnlisted) if (p !== keep) excluded.push(p);
    return { credible: credible.filter((p) => !thinUnlisted.includes(p) || p === keep), excluded, duplicates };
  }
  return { credible, excluded, duplicates };
}

/**
 * Depth that may carry a verdict: retained, and the other side is an exact
 * known mint or an exact mint CoinGecko lists. A symbol, a pool name, or the
 * checked token's own coin id never credits a counterparty. Other retained
 * pools stay visible as unverified, however many or however large they are.
 */
export function isCreditedTokenCheckPool(pool: TokenCheckPool): boolean {
  const other = pool.counterpartyMint;
  return pool.namesCheckedMint === true && typeof other === "string" && other === other.trim() && isSolanaAddress(other) &&
    (TOKEN_CHECK_KNOWN_MINTS.has(other) || pool.counterpartyCoinGeckoListed === true);
}

export function creditedPools(pools: TokenCheckPool[]): TokenCheckPool[] {
  return crediblePoolSelection(pools).credible.filter(isCreditedTokenCheckPool);
}

/**
 * The only recent-trades sample that may drive a verdict, Trap Map or flow display:
 * trades fetched from the exact top credited pool. A token-wide sample is refused
 * outright — even filtering its `pool_address` rows could not fix it, because that
 * feed is one capped page across every pool, so wash trades in an unknown pool can
 * dilute the dollars or crowd the credited pool's sells out of the page entirely.
 * An unbound or other-pool sample is refused the same way.
 */
export function topCreditedPoolTrades(d: TokenCheckData): TokenCheckTrades | null {
  const trades = d.trades;
  if (!trades || trades.source !== "pool" || !trades.poolAddress) return null;
  return biggestPool(creditedPools(d.pools))?.address === trades.poolAddress ? trades : null;
}

export function totalLiquidity(pools: TokenCheckPool[]): number | null {
  const values = crediblePoolSelection(pools).credible.map((p) => p.liquidityUsd).filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  return values.length ? values.reduce((a, b) => a + b, 0) : null;
}

/** The deepest pool retained after the reserve filter: the pool a single unrouted trade would most plausibly use. */
export function biggestPool(pools: TokenCheckPool[]): TokenCheckPool | null {
  return crediblePoolSelection(pools).credible.filter((p) => p.liquidityUsd !== null && Number.isFinite(p.liquidityUsd) && p.liquidityUsd > 0).sort((a, b) => b.liquidityUsd! - a.liquidityUsd!)[0] ?? null;
}

/** Biggest retained simple (non-concentrated) pool: the only pool Exit Check math may use. */
export function biggestSimplePool(pools: TokenCheckPool[]): TokenCheckPool | null {
  return crediblePoolSelection(pools).credible.filter((p) => p.poolKind === "simple" && p.liquidityUsd !== null && Number.isFinite(p.liquidityUsd) && p.liquidityUsd > 0).sort((a, b) => b.liquidityUsd! - a.liquidityUsd!)[0] ?? null;
}

export type ExitEstimate = { sellUsd: number; proceedsUsd: number; priceDropPct: number; shortfallPct: number };

/**
 * Rough exit from one simple 50/50 constant-product pool. `sellUsd` is the holding's value
 * at the starting price, not guaranteed proceeds. Routing, fees, concentrated ranges and
 * other traders can all change the real result.
 */
export function estimatedExit(liquidityUsd: number, sellUsd: number): ExitEstimate | null {
  if (!(liquidityUsd > 0) || !(sellUsd > 0) || !Number.isFinite(liquidityUsd) || !Number.isFinite(sellUsd)) return null;
  const side = liquidityUsd / 2;
  const proceedsUsd = (side * sellUsd) / (side + sellUsd);
  return {
    sellUsd,
    proceedsUsd,
    priceDropPct: (1 - (side / (side + sellUsd)) ** 2) * 100,
    shortfallPct: (1 - proceedsUsd / sellUsd) * 100,
  };
}

export type TokenCheckCoverage = {
  present: string[];
  missing: string[];
  level: "full" | "partial" | "limited";
};

/** Core evidence coverage, deliberately separate from whether the token looks good or bad. */
export function tokenCheckCoverage(d: TokenCheckData): TokenCheckCoverage {
  // Core pool evidence is credited depth only: an unverified paper pool cannot
  // supply the liquidity, age or activity an unqualified verdict needs.
  const pools = creditedPools(d.pools);
  const checks: [string, boolean][] = [
    ["pool liquidity", totalLiquidity(pools) !== null],
    ["mint and freeze controls", d.mintAuthority !== null && d.freezeAuthority !== null],
    // Audit M-A1: "controls off" is not the whole control surface. An unknown
    // honeypot answer, an unread mint account, or a Token-2022 extension this
    // code cannot read must block an unqualified "Looks OK".
    ["honeypot check", d.isHoneypot === "yes" || d.isHoneypot === "no"],
    ["mint program and Token-2022 extensions", d.mintCheck != null && d.mintCheck.unchecked.length === 0],
    ["holder concentration", d.top10Pct !== null],
    ["pool age", firstPoolAt(pools) !== null],
    ["recent trading", pools.some((p) => p.volume24hUsd !== null || p.buys24h !== null || p.sells24h !== null)],
  ];
  const present = checks.filter(([, ok]) => ok).map(([name]) => name);
  const missing = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return { present, missing, level: missing.length === 0 ? "full" : present.length >= 3 ? "partial" : "limited" };
}

function sum(values: (number | null)[]): number | null {
  const ok = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return ok.length ? ok.reduce((a, b) => a + b, 0) : null;
}

/** Oldest creation time among pools retained after the reserve filter: how long this token has been trading. */
export function firstPoolAt(pools: TokenCheckPool[]): number | null {
  const times = crediblePoolSelection(pools).credible.map((p) => p.createdAt).filter((v): v is number => v !== null && Number.isFinite(v));
  return times.length ? Math.min(...times) : null;
}

// ---------- thresholds ----------

export const LIQUIDITY_DANGER_USD = 10_000;
export const LIQUIDITY_WARN_USD = 100_000;
export const AGE_DANGER_MS = 3 * 86_400_000;
export const AGE_WARN_MS = 30 * 86_400_000;
export const TOP10_DANGER_PCT = 70;
export const TOP10_WARN_PCT = 45;
export const VOLUME_THIN_USD = 1_000;
/** Below this many 24h trades, buy/sell counts are too few to read anything into. */
export const MIN_TXNS_FOR_PRESSURE = 30;
/** Listed tokens with at least this much liquidity skip the buy/sell pressure check, and a recent top pool isn't read as a new token. */
export const DEEP_LISTED_USD = 1_000_000;
/** Unlisted-only: listed FDV can cover many chains, so comparing it with Solana pools would mislead. */
export const FDV_LIQUIDITY_WARN_RATIO = 50;
export const FDV_LIQUIDITY_DANGER_RATIO = 200;
export const ONE_POOL_WARN_PCT = 90;

// ---------- verdict ----------

const ORDER: Record<ReasonSeverity, number> = { danger: 0, warn: 1, info: 2, good: 3 };

/**
 * Plain-English verdict. `now` is injectable for tests.
 *   any danger → High risk · any warn → Be careful · otherwise Looks OK.
 *   Nothing usable from CoinGecko → Couldn't check.
 */
export function buildVerdict(d: TokenCheckData, now = Date.now()): TokenCheckVerdict {
  const reasons: TokenCheckReason[] = [];
  const add = (key: string, severity: ReasonSeverity, title: string, detail: string) => reasons.push({ key, severity, title, detail });
  const listed = Boolean(d.coingeckoCoinId);
  // A CoinGecko coin id alone never downgrades an on-chain control: only an
  // exact known mint (SOL / Circle USDC / USDT, by mint, never symbol) has
  // issuer controls stated as info. The facts still show either way.
  const exactKnown = TOKEN_CHECK_KNOWN_MINTS.has(d.address);
  const officialUsdc = isOfficialUsdc(d);
  const name = d.symbol ?? "this token";
  const src = d.marketSource === "dexscreener" ? "DexScreener" : "CoinGecko";

  const hasAnything = d.pools.length > 0 || d.mintAuthority !== null || d.holderCount !== null || d.top10Pct !== null || d.gtScore !== null;
  if (!hasAnything) {
    return {
      level: "unknown",
      label: LEVEL_LABEL.unknown,
      summary: `${src} has no market data for this address yet. If it's a brand-new token, that alone is a reason to wait.`,
      reasons: [],
    };
  }

  if (d.isHoneypot === "yes") {
    add("honeypot", "danger", "CoinGecko flagged a possible honeypot", "That is CoinGecko's reported field, not a SolPortal sell test. Honeypot tokens let you buy but block you from selling, so you could be stuck with it.");
  }

  const honeypotGap = officialUsdcHoneypotGap(d);
  const poolGap = officialUsdcPoolGap(d);
  if (honeypotGap) {
    add("official-usdc", "info", "Official Circle USDC mint", `This is Circle's exact Solana USDC mint, and its mint account read as an ordinary SPL mint. ${src} did not answer its honeypot check, so that missing field alone is not treated as a warning here. That is identity, not a safety guarantee.`);
  }

  // Token-2022 extensions read from the mint account itself (audit M-A1): a
  // permanent delegate or transfer hook matters even when mint/freeze are off.
  // An unread mint or an extension we cannot read is missing core data below.
  for (const risk of d.mintCheck?.risks ?? []) add(risk.key, risk.severity, risk.title, risk.detail);

  // Liquidity: only credited depth (exact known or CoinGecko-listed mint on
  // the other side) may set the warning, age or activity. Other retained
  // pools are reported as unverified and never summed into the verdict, so
  // one $500K paper pool or many sub-$100K unknown rows cannot buy a top
  // label. One trade does not use every pool at once, so the dollar example
  // uses only the biggest credited simple pool.
  const { credible: retained, excluded: excludedPools } = crediblePoolSelection(d.pools);
  const pools = retained.filter(isCreditedTokenCheckPool);
  const unverified = retained.filter((x) => !isCreditedTokenCheckPool(x));
  const unverifiedUsd = totalLiquidity(unverified);
  const unverifiedText = unverifiedUsd !== null ? ` Another ${usdShort(unverifiedUsd)} is reported, but the other side of ${unverified.length === 1 ? "that pool" : "those pools"} is not a known or listed coin, so we do not count it as credited depth.` : "";
  const liq = totalLiquidity(pools);
  const biggest = biggestPool(pools);
  const excludedText = excludedPools.length ? ` Excluded ${excludedPools.length} pool reserve${excludedPools.length === 1 ? "" : "s"} that failed the identity or reserve filter (missing or wrong mint, invalid pool address, missing, non-positive, unsupported by 24h trading, or an unlisted concentrated-liquidity reserve).` : "";
  if (d.pools.length === 0) {
    if (poolGap) add("liquidity", "info", "Official Circle USDC mint", `${src} credited no pool depth for this check. That is missing ${src} pool data for Circle's exact mint, not a pool-depth warning. Identity is not a safety guarantee.`);
    else add("liquidity", "danger", "No trading pool found", `${src} lists no pool for ${name}. You may not be able to sell it later.`);
  } else if (liq !== null && biggest?.liquidityUsd) {
    const simple = biggestSimplePool(pools);
    const move = simple?.liquidityUsd ? estimatedPriceMovePct(simple.liquidityUsd) : null;
    const moveText = move === null ? null : move >= 1000 ? "more than 10×" : `about ${pctText(move)}`;
    // Reserves are CoinGecko-reported figures, not balances Token Check read on-chain.
    const poolText = `${src} reports ${usdShort(biggest.liquidityUsd)} in the biggest credited pool (known or listed coin on the other side); pool reserves are not read on-chain by Token Check`;
    const exitText = simple?.liquidityUsd
      ? `Exit Check below uses the biggest simple pool (${usdShort(simple.liquidityUsd)}), not every pool added together.`
      : "No known simple pool was retained, and a concentrated or unknown venue's total reserve does not prove in-range depth, so the exit is unknown.";
    if (liq < LIQUIDITY_DANGER_USD) {
      add("liquidity", "danger", `Only ${usdShort(liq)} of liquidity`, `${poolText}. ${moveText ? `In simple pool math, a $${EXAMPLE_BUY_USD} buy could move the price in the biggest simple pool ${moveText}, and selling later can be just as hard.` : exitText}${unverifiedText}${excludedText}`);
    } else if (liq < LIQUIDITY_WARN_USD) {
      add("liquidity", "warn", `Thin liquidity: ${usdShort(liq)}`, `${poolText}. ${moveText ? `In simple pool math, a $${EXAMPLE_BUY_USD} buy could move the price in the biggest simple pool ${moveText}.` : exitText} Keep trades small.${unverifiedText}${excludedText}`);
    } else {
      add("liquidity", "good", `Credited liquidity: ${usdShort(liq)}`, `${poolText}. ${exitText}${unverifiedText}${excludedText}`);
    }
    const share = (biggest.liquidityUsd / liq) * 100;
    if (share >= ONE_POOL_WARN_PCT && liq < 500_000 && !(listed && liq >= DEEP_LISTED_USD)) {
      add("one-pool", "warn", `${pctText(share)} of credited liquidity is in one pool`, "If that pool dries up or its price breaks, there is little credited depth elsewhere.");
    }
    if (!listed && d.fdvUsd !== null && d.fdvUsd > 0 && liq < DEEP_LISTED_USD) {
      const ratio = d.fdvUsd / liq;
      if (ratio >= FDV_LIQUIDITY_WARN_RATIO) {
        add(
          "fdv-liquidity",
          ratio >= FDV_LIQUIDITY_DANGER_RATIO ? "danger" : "warn",
          `${usdShort(d.fdvUsd)} value on ${usdShort(liq)} of liquidity`,
          `The fully diluted value is about ${Math.round(ratio)}× the credited pool liquidity. That paper value cannot all be sold into these pools.`,
        );
      }
    }
  } else if (unverifiedUsd !== null) {
    if (poolGap) add("liquidity", "info", "Official Circle USDC mint", `${src} credited no pool depth for this check (${usdShort(unverifiedUsd)} reported but not credited). That is missing ${src} pool data for Circle's exact mint, not a pool-depth warning. Identity is not a safety guarantee.${excludedText}`);
    else add("liquidity", "warn", "Liquidity is reported, but not credited", `${src} reports liquidity (${usdShort(unverifiedUsd)}), but the other side of the main pool is not a known or listed coin, so we do not count it as credited depth. Pool reserves are ${src}-reported, not read on-chain by Token Check.${excludedText} Token Check will not use it for an exit estimate or an unqualified verdict.`);
  } else if (excludedPools.length) {
    if (poolGap) add("liquidity", "info", "Official Circle USDC mint", `${src} credited no pool depth for this check. That is missing ${src} pool data for Circle's exact mint, not a pool-depth warning. Identity is not a safety guarantee.${excludedText}`);
    else add("liquidity", "warn", "No credited pool depth", `${src} returned pools, but none passed the identity and reserve filters.${excludedText} Token Check will not use them for an exit estimate.`);
  }

  // Mint / freeze authority, read from the Solana mint account by RPC (never
  // CoinGecko). Unread is missing core data below and blocks the top verdict.
  if (d.mintAuthority === null || d.freezeAuthority === null) {
    add("controls-unread", "warn", "Mint and freeze controls could not be read from Solana", "Token Check will not let market data stand in for chain state, so this cannot get an unqualified verdict.");
  }
  if (d.mintAuthority === "yes") {
    if (exactKnown) add("mint", "info", "Issuer can create more tokens", "This exact known mint still has its mint authority on, so supply can grow.");
    else add("mint", "danger", "Mint authority still on", "Someone can still create more of this token at any time, which can crash its price.");
  } else if (d.mintAuthority === "no") {
    add("mint", "good", "Supply is fixed", "The mint authority is off, so nobody can create more of this token.");
  }
  if (d.freezeAuthority === "yes") {
    if (exactKnown) add("freeze", "info", "Issuer can freeze accounts", officialUsdc ? "Circle's freeze authority is on. Circle could freeze your USDC balance." : "This exact known mint still has its freeze authority on. The issuer could freeze your balance.");
    else add("freeze", "danger", "Freeze authority still on", "The creator can freeze your tokens so you can't sell or move them.");
  }

  // Holder concentration.
  if (d.top10Pct !== null) {
    const t = pctText(d.top10Pct);
    const note = "These can include exchange and pool wallets.";
    if (d.top10Pct >= TOP10_DANGER_PCT) add("holders", "danger", `Top 10 holders own ${t}`, `A few wallets hold most of the supply and could dump it on buyers. ${note}`);
    else if (d.top10Pct >= TOP10_WARN_PCT) add("holders", "warn", `Top 10 holders own ${t}`, `Ownership is concentrated. A big holder selling would hit the price hard. ${note}`);
    else add("holders", "good", `Spread out: top 10 hold ${t}`, `No small group controls most of the supply. ${note}`);
  }
  if (d.holderCount !== null && d.holderCount < 100) {
    add("holder-count", "warn", `Only ${d.holderCount.toLocaleString("en-US")} holders`, "Very few people hold this token, so there may be few buyers when you want to sell.");
  }

  // Deep, listed tokens (stablecoins, majors): see the age and sell-pressure checks below.
  const deepListed = listed && liq !== null && liq >= DEEP_LISTED_USD;

  // Age of the oldest pool CoinGecko returned. That list is ranked by trading activity, not
  // age, and capped at one page, so for a deep listed token a young oldest-in-list pool only
  // means its busiest pools are recent (new USDC pools open constantly) — not that the token
  // is new. Say so plainly instead of warning; unlisted or thin tokens keep the warning.
  const first = firstPoolAt(pools);
  if (first !== null) {
    const age = Math.max(0, now - first);
    if (age >= AGE_WARN_MS) add("age", "good", `Main pool is ${ageText(age)} old`, "Its oldest top pool has been trading a while, so this isn't a brand-new launch.");
    else if (deepListed)
      add(
        "age",
        "info",
        "Busiest pools are recent",
        `The oldest of ${src}'s top pools is ${ageText(age)} old, but that list is ranked by trading activity, not age. New pools open for listed, deeply traded tokens all the time, so this doesn't mean the token itself is new.`,
      );
    else if (age < AGE_DANGER_MS) add("age", "danger", `Pool is ${ageText(age)} old`, "Brand-new tokens are where most rug pulls happen. Waiting a few days costs little.");
    else add("age", "warn", `Pool is ${ageText(age)} old`, "This token is still new. Prices of young tokens swing hard.");
  }

  // Activity and sell pressure.
  const buys = sum(pools.map((p) => p.buys24h));
  const sells = sum(pools.map((p) => p.sells24h));
  const vol = sum(pools.map((p) => p.volume24hUsd));
  if (vol !== null && vol < VOLUME_THIN_USD && pools.length > 0) {
    add("volume", "warn", `Almost no trading: ${usdShort(vol)} in 24h`, "Little trading means it can be hard to sell at a fair price.");
  }
  // Deep, listed tokens (stablecoins, majors) see two-way flow all day; sell counts only mean something for the long tail.
  const pressureMatters = !deepListed;
  if (pressureMatters && buys !== null && sells !== null && buys + sells >= MIN_TXNS_FOR_PRESSURE && sells > buys * 1.25) {
    add(
      "pressure",
      "warn",
      "More sells than buys in the last 24h",
      `${sells.toLocaleString("en-US")} sells vs ${buys.toLocaleString("en-US")} buys. More people are getting out than getting in.`,
    );
  } else if (pressureMatters) {
    // Exact top credited pool only (see topCreditedPoolTrades): a token-wide sample
    // can neither create this warning nor wash it away.
    const poolTrades = topCreditedPoolTrades(d);
    if (poolTrades && poolTrades.count >= 20 && poolTrades.sellUsd > poolTrades.buyUsd * 2 && poolTrades.sellUsd > 1_000) {
      add(
        "pressure",
        "warn",
        "Heavy selling in recent trades",
        `In the latest ${poolTrades.count} trades in the top credited pool, ${usdShort(poolTrades.sellUsd)} was sold vs ${usdShort(poolTrades.buyUsd)} bought.`,
      );
    }
  }

  const change = biggest?.priceChange24hPct ?? null;
  if (change !== null && change <= -50) {
    add("crash", "warn", `Price down ${pctText(Math.abs(change))} in 24h`, "A drop this big often means early holders are cashing out.");
  }

  if (d.gtScore !== null) {
    const s = Math.round(d.gtScore);
    if (s < 20) add("score", "warn", `Low trust score: ${s}/100`, "GeckoTerminal's score (liquidity, transactions, holders, age, info) is low.");
    else if (s >= 70) add("score", "good", `Good trust score: ${s}/100`, "GeckoTerminal's score looks at liquidity, transactions, holders, age and project info.");
  }

  const coverage = tokenCheckCoverage(d);
  const missing = coverage.missing.filter((m) =>
    !(honeypotGap && m === "honeypot check") &&
    !(poolGap && (m === "pool liquidity" || m === "pool age" || m === "recent trading")));
  if (missing.length) {
    add(
      "coverage",
      "warn",
      `Missing core data: ${missing.join(", ")}`,
      `Not every core check could be read (${src} market data and the Solana mint account), so Token Check will not give this an unqualified Looks OK.`,
    );
  }

  reasons.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const dangers = reasons.filter((r) => r.severity === "danger").length;
  const warns = reasons.filter((r) => r.severity === "warn").length;
  const level: TokenCheckLevel = dangers > 0 ? "high" : warns > 0 ? "careful" : "ok";
  const summary =
    level === "high"
      ? `Serious warning signs on ${name}. Only swap money you're ready to lose.`
      : level === "careful"
        ? `Some warning signs on ${name}. Read the reasons before you swap.`
        : `No major warning signs on ${name} in the market data and mint account checked.`;
  return { level, label: LEVEL_LABEL[level], summary, reasons: reasons.slice(0, 6) };
}
