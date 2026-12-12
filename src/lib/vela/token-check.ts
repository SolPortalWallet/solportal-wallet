// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Token Check ("Check before you swap"): shared types and the plain-English verdict.
 *
 * Long Tail hackathon feature (CoinGecko x Superteam), built from Dec 1 2026. The server
 * (token-check.server.ts) reads CoinGecko's on-chain API for the `solana` network and
 * normalises it into `TokenCheckData`; `buildVerdict` turns that into "Looks OK",
 * "Be careful" or "High risk" with a few short reasons a newcomer can read.
 *
 * Pure: no fetches, no env, safe to import on the client and in tests.
 */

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
};

export type TokenCheckHolder = { address: string; label: string | null; pct: number };

export type TokenCheckTrades = {
  /** "token" = trades across all pools (paid plans); "pool" = trades in the token's top pool. */
  source: "token" | "pool";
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
  holderCount: number | null;
  /** % of supply held by the 10 largest holders. */
  top10Pct: number | null;
  top10Source: "top_holders" | "info" | null;
  topHolders: TokenCheckHolder[] | null;
  pools: TokenCheckPool[];
  trades: TokenCheckTrades | null;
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
  disclaimer: string;
};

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

export function totalLiquidity(pools: TokenCheckPool[]): number | null {
  const values = pools.map((p) => p.liquidityUsd).filter((v): v is number => v !== null && Number.isFinite(v));
  return values.length ? values.reduce((a, b) => a + b, 0) : null;
}

/** The deepest returned pool: the pool a single unrouted trade would most plausibly use. */
export function biggestPool(pools: TokenCheckPool[]): TokenCheckPool | null {
  return pools.filter((p) => p.liquidityUsd !== null && Number.isFinite(p.liquidityUsd) && p.liquidityUsd > 0).sort((a, b) => b.liquidityUsd! - a.liquidityUsd!)[0] ?? null;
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
  const checks: [string, boolean][] = [
    ["pool liquidity", totalLiquidity(d.pools) !== null],
    ["mint and freeze controls", d.mintAuthority !== null && d.freezeAuthority !== null],
    ["holder concentration", d.top10Pct !== null],
    ["pool age", firstPoolAt(d.pools) !== null],
    ["recent trading", d.trades !== null || d.pools.some((p) => p.volume24hUsd !== null || p.buys24h !== null || p.sells24h !== null)],
  ];
  const present = checks.filter(([, ok]) => ok).map(([name]) => name);
  const missing = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return { present, missing, level: missing.length === 0 ? "full" : present.length >= 3 ? "partial" : "limited" };
}

function sum(values: (number | null)[]): number | null {
  const ok = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return ok.length ? ok.reduce((a, b) => a + b, 0) : null;
}

/** Oldest creation time among the top pools: how long this token has been trading. */
export function firstPoolAt(pools: TokenCheckPool[]): number | null {
  const times = pools.map((p) => p.createdAt).filter((v): v is number => v !== null && Number.isFinite(v));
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
  // Listed on CoinGecko with its own coin page: issuer controls (like USDC's) are expected, not a red flag.
  const listed = Boolean(d.coingeckoCoinId);
  const name = d.symbol ?? "this token";

  const hasAnything = d.pools.length > 0 || d.mintAuthority !== null || d.holderCount !== null || d.top10Pct !== null || d.gtScore !== null;
  if (!hasAnything) {
    return {
      level: "unknown",
      label: LEVEL_LABEL.unknown,
      summary: "CoinGecko has no market data for this address yet. If it's a brand-new token, that alone is a reason to wait.",
      reasons: [],
    };
  }

  if (d.isHoneypot === "yes") {
    add("honeypot", "danger", "Flagged as a possible honeypot", "Honeypot tokens let you buy but block you from selling. You could be stuck with it.");
  }

  // Liquidity: total depth sets the warning, but one trade does not use every pool at once.
  // The dollar example therefore uses only the biggest returned pool.
  const liq = totalLiquidity(d.pools);
  const biggest = biggestPool(d.pools);
  if (d.pools.length === 0) {
    add("liquidity", "danger", "No trading pool found", `CoinGecko lists no pool for ${name}. You may not be able to sell it later.`);
  } else if (liq !== null && biggest?.liquidityUsd) {
    const move = estimatedPriceMovePct(biggest.liquidityUsd);
    const moveText = move >= 1000 ? "more than 10×" : `about ${pctText(move)}`;
    const poolText = `The biggest returned pool has ${usdShort(biggest.liquidityUsd)}`;
    if (liq < LIQUIDITY_DANGER_USD) {
      add("liquidity", "danger", `Only ${usdShort(liq)} of liquidity`, `${poolText}. In simple pool math, a $${EXAMPLE_BUY_USD} buy could move the price there ${moveText}, and selling later can be just as hard.`);
    } else if (liq < LIQUIDITY_WARN_USD) {
      add("liquidity", "warn", `Thin liquidity: ${usdShort(liq)}`, `${poolText}. In simple pool math, a $${EXAMPLE_BUY_USD} buy could move the price there ${moveText}. Keep trades small.`);
    } else {
      add("liquidity", "good", `Liquidity in top pools: ${usdShort(liq)}`, `${poolText}. Exit Check below uses that pool, not every pool added together.`);
    }
    const share = (biggest.liquidityUsd / liq) * 100;
    if (share >= ONE_POOL_WARN_PCT && liq < 500_000 && !(listed && liq >= DEEP_LISTED_USD)) {
      add("one-pool", "warn", `${pctText(share)} of liquidity is in one pool`, "If that pool dries up or its price breaks, there is little depth elsewhere in CoinGecko's returned pools.");
    }
    if (!listed && d.fdvUsd !== null && d.fdvUsd > 0 && liq < DEEP_LISTED_USD) {
      const ratio = d.fdvUsd / liq;
      if (ratio >= FDV_LIQUIDITY_WARN_RATIO) {
        add(
          "fdv-liquidity",
          ratio >= FDV_LIQUIDITY_DANGER_RATIO ? "danger" : "warn",
          `${usdShort(d.fdvUsd)} value on ${usdShort(liq)} of liquidity`,
          `The fully diluted value is about ${Math.round(ratio)}× the returned pool liquidity. That paper value cannot all be sold into these pools.`,
        );
      }
    }
  }

  // Mint / freeze authority (who can create more tokens or freeze balances).
  if (d.mintAuthority === "yes") {
    if (listed) add("mint", "info", "Issuer can create more tokens", "The mint authority is still on. That's normal for stablecoins and company-run tokens, but it means supply can grow.");
    else add("mint", "danger", "Mint authority still on", "Someone can still create more of this token at any time, which can crash its price.");
  } else if (d.mintAuthority === "no") {
    add("mint", "good", "Supply is fixed", "The mint authority is off, so nobody can create more of this token.");
  }
  if (d.freezeAuthority === "yes") {
    if (listed) add("freeze", "info", "Issuer can freeze accounts", "The freeze authority is on, as with regulated stablecoins. The issuer could freeze your balance.");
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
  const first = firstPoolAt(d.pools);
  if (first !== null) {
    const age = Math.max(0, now - first);
    if (age >= AGE_WARN_MS) add("age", "good", `Main pool is ${ageText(age)} old`, "Its oldest top pool has been trading a while, so this isn't a brand-new launch.");
    else if (deepListed)
      add(
        "age",
        "info",
        "Busiest pools are recent",
        `The oldest of CoinGecko's top pools is ${ageText(age)} old, but that list is ranked by trading activity, not age. New pools open for listed, deeply traded tokens all the time, so this doesn't mean the token itself is new.`,
      );
    else if (age < AGE_DANGER_MS) add("age", "danger", `Pool is ${ageText(age)} old`, "Brand-new tokens are where most rug pulls happen. Waiting a few days costs little.");
    else add("age", "warn", `Pool is ${ageText(age)} old`, "This token is still new. Prices of young tokens swing hard.");
  }

  // Activity and sell pressure.
  const buys = sum(d.pools.map((p) => p.buys24h));
  const sells = sum(d.pools.map((p) => p.sells24h));
  const vol = sum(d.pools.map((p) => p.volume24hUsd));
  if (vol !== null && vol < VOLUME_THIN_USD && d.pools.length > 0) {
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
  } else if (pressureMatters && d.trades && d.trades.count >= 20 && d.trades.sellUsd > d.trades.buyUsd * 2 && d.trades.sellUsd > 1_000) {
    add(
      "pressure",
      "warn",
      "Heavy selling in recent trades",
      `In the latest ${d.trades.count} trades, ${usdShort(d.trades.sellUsd)} was sold vs ${usdShort(d.trades.buyUsd)} bought.`,
    );
  }

  const change = d.pools[0]?.priceChange24hPct ?? null;
  if (change !== null && change <= -50) {
    add("crash", "warn", `Price down ${pctText(Math.abs(change))} in 24h`, "A drop this big often means early holders are cashing out.");
  }

  if (d.gtScore !== null) {
    const s = Math.round(d.gtScore);
    if (s < 20) add("score", "warn", `Low trust score: ${s}/100`, "GeckoTerminal's score (liquidity, transactions, holders, age, info) is low.");
    else if (s >= 70) add("score", "good", `Good trust score: ${s}/100`, "GeckoTerminal's score looks at liquidity, transactions, holders, age and project info.");
  }

  const coverage = tokenCheckCoverage(d);
  if (coverage.missing.length) {
    add(
      "coverage",
      "warn",
      `Missing core data: ${coverage.missing.join(", ")}`,
      "CoinGecko did not return every core check, so Token Check will not give this an unqualified Looks OK.",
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
        : `No major warning signs on ${name} in CoinGecko's on-chain data.`;
  return { level, label: LEVEL_LABEL[level], summary, reasons: reasons.slice(0, 6) };
}
