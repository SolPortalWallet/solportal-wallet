// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure visual model for Token Check's Trap Map. It rearranges only data already returned by
 * CoinGecko; it makes no requests and deliberately produces no overall numeric safety score.
 */
import {
  AGE_DANGER_MS,
  AGE_WARN_MS,
  DEEP_LISTED_USD,
  FDV_LIQUIDITY_DANGER_RATIO,
  FDV_LIQUIDITY_WARN_RATIO,
  LIQUIDITY_DANGER_USD,
  LIQUIDITY_WARN_USD,
  MIN_TXNS_FOR_PRESSURE,
  ONE_POOL_WARN_PCT,
  TOP10_DANGER_PCT,
  TOP10_WARN_PCT,
  VOLUME_THIN_USD,
  ageText,
  biggestPool,
  biggestSimplePool,
  crediblePoolSelection,
  creditedPools,
  isCreditedTokenCheckPool,
  TOKEN_CHECK_KNOWN_MINTS,
  estimatedExit,
  firstPoolAt,
  isOfficialUsdc,
  officialUsdcHoneypotGap,
  pctText,
  tokenCheckCoverage,
  topCreditedPoolTrades,
  totalLiquidity,
  usdShort,
  type TokenCheckData,
  type TokenCheckPool,
} from "@/lib/vela/token-check";

export type TrapStatus = "good" | "info" | "caution" | "danger" | "unknown";
export type TrapDimension = {
  key: "liquidity" | "holders" | "controls" | "age" | "trading";
  label: string;
  status: TrapStatus;
  headline: string;
  detail: string;
  /** Visual reach only (0–1), never shown as a score. Unknown stays near the centre. */
  reach: number;
};

const REACH: Record<TrapStatus, number> = { good: 1, info: 0.78, caution: 0.58, danger: 0.32, unknown: 0.14 };
const dim = (key: TrapDimension["key"], label: string, status: TrapStatus, headline: string, detail: string): TrapDimension => ({
  key,
  label,
  status,
  headline,
  detail,
  reach: REACH[status],
});

function sum(values: (number | null)[]): number | null {
  const ok = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return ok.length ? ok.reduce((a, b) => a + b, 0) : null;
}

export function trapMap(d: TokenCheckData, now = Date.now()): TrapDimension[] {
  const listed = Boolean(d.coingeckoCoinId);
  const exactKnown = TOKEN_CHECK_KNOWN_MINTS.has(d.address);
  // Trap Map evidence is credited depth only, same gate as the verdict.
  const pools = creditedPools(d.pools);
  const unverifiedUsd = totalLiquidity(crediblePoolSelection(d.pools).credible.filter((x) => !isCreditedTokenCheckPool(x)));
  const liq = totalLiquidity(pools);
  const biggest = biggestPool(pools);
  const deepListed = listed && liq !== null && liq >= DEEP_LISTED_USD;
  const src = d.marketSource === "dexscreener" ? "DexScreener" : "CoinGecko";

  let liquidity: TrapDimension;
  if (d.pools.length === 0) liquidity = dim("liquidity", "Liquidity", "danger", "No pool found", `${src} returned no trading pool.`);
  else if (liq === null || !biggest?.liquidityUsd) liquidity = dim("liquidity", "Liquidity", "unknown", unverifiedUsd !== null ? "No credited depth" : "Depth unknown", unverifiedUsd !== null ? `${src} reports ${usdShort(unverifiedUsd)}, but the other side is not a known or listed coin, so it is not counted as credited depth.` : "Pools returned without usable liquidity.");
  else {
    const share = (biggest.liquidityUsd / liq) * 100;
    const ratio = !listed && d.fdvUsd && liq < DEEP_LISTED_USD ? d.fdvUsd / liq : null;
    const status: TrapStatus =
      liq < LIQUIDITY_DANGER_USD || (ratio !== null && ratio >= FDV_LIQUIDITY_DANGER_RATIO)
        ? "danger"
        : liq < LIQUIDITY_WARN_USD || (share >= ONE_POOL_WARN_PCT && liq < 500_000) || (ratio !== null && ratio >= FDV_LIQUIDITY_WARN_RATIO)
          ? "caution"
          : "good";
    liquidity = dim("liquidity", "Liquidity", status, usdShort(liq), `Biggest credited pool ${usdShort(biggest.liquidityUsd)} · ${pctText(share)} of ${src}-reported credited depth`);
  }

  let holders: TrapDimension;
  if (d.top10Pct === null) holders = dim("holders", "Holders", "unknown", "Top 10 unknown", d.holderCount === null ? "No holder concentration returned." : `${d.holderCount.toLocaleString("en-US")} holders, concentration missing.`);
  else {
    const status: TrapStatus = d.top10Pct >= TOP10_DANGER_PCT ? "danger" : d.top10Pct >= TOP10_WARN_PCT || (d.holderCount !== null && d.holderCount < 100) ? "caution" : "good";
    holders = dim("holders", "Holders", status, `Top 10 ${pctText(d.top10Pct)}`, d.holderCount === null ? "Can include pools and exchanges." : `${d.holderCount.toLocaleString("en-US")} holders · can include pools and exchanges`);
  }

  // Controls means the whole surface (audit M-A1): mint/freeze, the honeypot
  // answer, and the mint account's program + Token-2022 extensions. Anything
  // unread stays unknown, never "stronger".
  const extensionDanger = d.mintCheck?.risks.find((r) => r.severity === "danger");
  const extensionWarn = d.mintCheck?.risks.find((r) => r.severity === "warn");
  let controls: TrapDimension;
  if (d.isHoneypot === "yes") controls = dim("controls", "Controls", "danger", "Possible honeypot", "CoinGecko flagged a possible honeypot.");
  else if (extensionDanger) controls = dim("controls", "Controls", "danger", extensionDanger.title, extensionDanger.detail);
  else if (!exactKnown && (d.mintAuthority === "yes" || d.freezeAuthority === "yes"))
    controls = dim("controls", "Controls", "danger", d.mintAuthority === "yes" && d.freezeAuthority === "yes" ? "Mint + freeze on" : d.mintAuthority === "yes" ? "Mint on" : "Freeze on", "Someone still holds a powerful control.");
  else if (d.mintAuthority === null || d.freezeAuthority === null) controls = dim("controls", "Controls", "unknown", "Controls incomplete", "Mint and freeze controls could not be read from Solana.");
  else if (d.isHoneypot !== "no" && !officialUsdcHoneypotGap(d)) {
    // RPC authorities did read (the unread branch is above): show that fact
    // beside the missing honeypot answer, still unknown, never green.
    const facts = d.mintAuthority === "no" && d.freezeAuthority === "no" ? "Mint + freeze off" : d.mintAuthority === "yes" && d.freezeAuthority === "yes" ? "Mint + freeze on" : d.mintAuthority === "yes" ? "Mint on, freeze off" : "Mint off, freeze on";
    // Display only: CoinGecko-reported aggregates from the exact top credited
    // pool can include wash trades, so sells never change status or verdict.
    const sample = topCreditedPoolTrades(d);
    const sells = sample && Number.isSafeInteger(sample.count) && Number.isSafeInteger(sample.buys) && Number.isSafeInteger(sample.sells) && sample.count > 0 && sample.buys >= 0 && sample.sells >= 0 && sample.buys + sample.sells === sample.count
      ? ` CoinGecko reports ${sample.sells} sells in the latest ${sample.count} trades in the top credited pool. Past sells don't guarantee yours.`
      : "";
    controls = dim("controls", "Controls", "unknown", "Honeypot unknown", `${facts} on Solana. ${src} did not answer the honeypot check.${sells}`);
  }
  else if (!d.mintCheck || d.mintCheck.unchecked.length)
    controls = dim("controls", "Controls", "unknown", "Extensions unchecked", d.mintCheck ? `Token-2022 extension not read: ${d.mintCheck.unchecked.join(", ")}.` : "The mint account could not be read, so Token-2022 extensions are unchecked.");
  else if (extensionWarn) controls = dim("controls", "Controls", "caution", extensionWarn.title, extensionWarn.detail);
  else if (d.mintAuthority === "yes" || d.freezeAuthority === "yes") controls = dim("controls", "Controls", "info", "Issuer controls", isOfficialUsdc(d) ? `Official Circle USDC mint; ${d.mintAuthority === "yes" && d.freezeAuthority === "yes" ? "Circle can mint and freeze" : d.freezeAuthority === "yes" ? "Circle can freeze" : "Circle can mint"}.${officialUsdcHoneypotGap(d) ? ` ${src}'s honeypot field is missing, not answered.` : ""}` : "Exact known mint; mint or freeze authority remains on.");
  else
    controls = dim(
      "controls",
      "Controls",
      "good",
      "Mint + freeze off",
      d.mintCheck.program === "token-2022" ? "Token-2022 mint checked; no risky extension found." : "Ordinary SPL mint; no Token-2022 extensions exist.",
    );

  const first = firstPoolAt(pools);
  let age: TrapDimension;
  if (first === null) age = dim("age", "Age", "unknown", "Age unknown", "No pool creation time returned.");
  else {
    const ms = Math.max(0, now - first);
    if (ms >= AGE_WARN_MS) age = dim("age", "Age", "good", ageText(ms), "Age of the oldest credited pool.");
    else if (deepListed) age = dim("age", "Age", "info", "Recent busy pools", "Top pools are activity-ranked, not age-ranked.");
    else if (ms < AGE_DANGER_MS) age = dim("age", "Age", "danger", ageText(ms), "Brand-new oldest credited pool.");
    else age = dim("age", "Age", "caution", ageText(ms), "Still a young oldest credited pool.");
  }

  const flow = buyersVsSellers(d);
  const vol = sum(pools.map((p) => p.volume24hUsd));
  const change = biggest?.priceChange24hPct ?? null;
  const buys24 = sum(pools.map((p) => p.buys24h));
  const sells24 = sum(pools.map((p) => p.sells24h));
  const pressure24 = buys24 !== null && sells24 !== null && buys24 + sells24 >= MIN_TXNS_FOR_PRESSURE && sells24 > buys24 * 1.25;
  // The 24h headline is retained pools only; a latest-trades sample is a separate scope.
  const tradingDetail = change !== null && change <= -50 ? "24h change in the biggest credited pool" : `24h across credited pools returned${flow?.source === "recent-trades" ? ` · sample: ${flow.sourceLabel}` : ""}`;
  let trading: TrapDimension;
  if (vol === null) trading = dim("trading", "Trading", "unknown", "Trading unknown", "No credited-pool trades or 24h activity returned.");
  else if ((vol !== null && vol < VOLUME_THIN_USD && pools.length > 0) || (!deepListed && (flow?.sellPressure || pressure24)) || (change !== null && change <= -50))
    trading = dim("trading", "Trading", "caution", vol !== null && vol < VOLUME_THIN_USD ? `${usdShort(vol)} in 24h` : change !== null && change <= -50 ? `Down ${pctText(Math.abs(change))} in 24h` : "Sell pressure", tradingDetail);
  else trading = dim("trading", "Trading", "good", `${usdShort(vol!)} in 24h`, tradingDetail);

  return [liquidity, holders, controls, age, trading];
}

export type FlowInsight = {
  source: "recent-trades" | "24h-pools";
  sourceLabel: string;
  buys: number;
  sells: number;
  buyWeight: number;
  sellWeight: number;
  weightLabel: "dollars" | "trades";
  buyUsd: number | null;
  sellUsd: number | null;
  volume24hUsd: number | null;
  /** Credited-pool 24h counts, kept separate from any latest-trades sample above. */
  buys24h: number | null;
  sells24h: number | null;
  sellPressure: boolean;
};

export function buyersVsSellers(d: TokenCheckData): FlowInsight | null {
  const pools = creditedPools(d.pools);
  const vol = sum(pools.map((p) => p.volume24hUsd));
  // Counts are totals only when every credited pool reported them.
  const buys24h = pools.length && pools.every((p) => p.buys24h !== null) ? sum(pools.map((p) => p.buys24h)) : null;
  const sells24h = pools.length && pools.every((p) => p.sells24h !== null) ? sum(pools.map((p) => p.sells24h)) : null;
  // Exact top credited pool only: a token-wide or unbound sample falls through to
  // credited-pool 24h counts, so unknown-pool wash buys cannot move the needle or
  // hide credited sell pressure.
  const trades = topCreditedPoolTrades(d);
  if (trades && trades.count > 0) {
    const dollars = trades.buyUsd + trades.sellUsd > 0;
    return {
      source: "recent-trades",
      sourceLabel: `Latest ${trades.count} trades in the top credited pool (recent sample, not 24h)`,
      buys: trades.buys,
      sells: trades.sells,
      buyWeight: dollars ? trades.buyUsd : trades.buys,
      sellWeight: dollars ? trades.sellUsd : trades.sells,
      weightLabel: dollars ? "dollars" : "trades",
      buyUsd: trades.buyUsd,
      sellUsd: trades.sellUsd,
      volume24hUsd: vol,
      buys24h,
      sells24h,
      sellPressure: trades.count >= 20 && trades.sellUsd > trades.buyUsd * 2 && trades.sellUsd > 1_000,
    };
  }
  const buys = buys24h;
  const sells = sells24h;
  if (buys === null || sells === null || buys + sells === 0) return null;
  return {
    source: "24h-pools",
    sourceLabel: "24h counts across credited pools",
    buys,
    sells,
    buyWeight: buys,
    sellWeight: sells,
    weightLabel: "trades",
    buyUsd: null,
    sellUsd: null,
    volume24hUsd: vol,
    buys24h,
    sells24h,
    sellPressure: buys + sells >= MIN_TXNS_FOR_PRESSURE && sells > buys * 1.25,
  };
}

/** A credited pool, with its share of credited depth only. */
export type PoolMapItem = { pool: TokenCheckPool; liquidityUsd: number; sharePct: number; credited: true };
/** A retained unverified pool. No share exists for it, by construction. */
export type UnverifiedPoolMapItem = { pool: TokenCheckPool; liquidityUsd: number; sharePct: null; credited: false };

/**
 * Pool Map model. Shares, bars and the headline use a credited-only denominator:
 * a $500K paper pool alone gets no items, no share and no full bar, and beside a
 * credited pool it cannot shrink that pool's share. Unverified pools travel in
 * their own list with `sharePct: null`, so the view can only show them separately
 * as CoinGecko-reported and not counted. Reserves are CoinGecko-reported figures,
 * not balances Token Check read on-chain.
 */
export function poolMap(d: TokenCheckData, limit = 5): {
  items: PoolMapItem[];
  unverifiedItems: UnverifiedPoolMapItem[];
  creditedUsd: number | null;
  unverifiedUsd: number | null;
  biggestSharePct: number | null;
  creditedPoolCount: number;
  unverifiedPoolCount: number;
  excludedPools: number;
} {
  const selection = crediblePoolSelection(d.pools);
  const usable = selection.credible.filter((p) => p.liquidityUsd !== null && Number.isFinite(p.liquidityUsd) && p.liquidityUsd > 0);
  const byDepth = (a: TokenCheckPool, b: TokenCheckPool) => b.liquidityUsd! - a.liquidityUsd!;
  const credited = usable.filter(isCreditedTokenCheckPool).sort(byDepth);
  const unverified = usable.filter((p) => !isCreditedTokenCheckPool(p)).sort(byDepth);
  const creditedUsd = credited.length ? credited.reduce((a, p) => a + p.liquidityUsd!, 0) : null;
  return {
    items: creditedUsd ? credited.slice(0, limit).map((pool) => ({ pool, liquidityUsd: pool.liquidityUsd!, sharePct: (pool.liquidityUsd! / creditedUsd) * 100, credited: true as const })) : [],
    unverifiedItems: unverified.slice(0, limit).map((pool) => ({ pool, liquidityUsd: pool.liquidityUsd!, sharePct: null, credited: false as const })),
    creditedUsd,
    unverifiedUsd: unverified.length ? unverified.reduce((a, p) => a + p.liquidityUsd!, 0) : null,
    biggestSharePct: creditedUsd && credited[0] ? (credited[0].liquidityUsd! / creditedUsd) * 100 : null,
    creditedPoolCount: credited.length,
    unverifiedPoolCount: unverified.length,
    excludedPools: selection.excluded.length,
  };
}

export type WhaleInsight = {
  largestPct: number | null;
  largestLabel: string | null;
  top10Pct: number | null;
  markedUsd: number | null;
  estimate: ReturnType<typeof estimatedExit>;
  estimateWithheld: string | null;
};

const INFRA_LABEL = /pool|exchange|raydium|orca|meteora|pump|jupiter|binance|coinbase|kraken|bybit|okx|vault|treasury|liquidity/i;

/**
 * A marked-to-FDV whale estimate is shown only for an unlisted, unlabelled largest holder
 * whose position does not exceed the biggest pool. Larger or infrastructure-like holdings
 * get concentration context, not a theatrical crash percentage.
 */
export function whaleInsight(d: TokenCheckData): WhaleInsight {
  const largest = d.topHolders?.length ? [...d.topHolders].sort((a, b) => b.pct - a.pct)[0] : null;
  const biggest = biggestSimplePool(creditedPools(d.pools));
  let markedUsd: number | null = null;
  let estimate: WhaleInsight["estimate"] = null;
  let withheld: string | null = null;
  if (!largest) withheld = "Largest-holder detail was not returned.";
  else if (d.coingeckoCoinId) withheld = "No dump estimate for a listed token: FDV and holders can span venues or chains.";
  else if (largest.label && INFRA_LABEL.test(largest.label)) withheld = "The largest holder looks like a pool, exchange or treasury, so no dump estimate is shown.";
  else if (!d.fdvUsd || !(largest.pct > 0 && largest.pct <= 100)) withheld = "FDV is missing or unusable, so no dollar estimate is shown.";
  else {
    markedUsd = (d.fdvUsd * largest.pct) / 100;
    if (!biggest?.liquidityUsd) withheld = "No usable simple pool (concentrated total reserve is not in-range depth), so no impact estimate is shown.";
    else if (markedUsd > biggest.liquidityUsd) withheld = "That marked holding is larger than the biggest simple pool, so a precise crash number would be theatre.";
    else estimate = estimatedExit(biggest.liquidityUsd, markedUsd);
  }
  return { largestPct: largest?.pct ?? null, largestLabel: largest?.label ?? null, top10Pct: d.top10Pct, markedUsd, estimate, estimateWithheld: withheld };
}

export function tokenCheckInsights(d: TokenCheckData, now = Date.now()) {
  return { dimensions: trapMap(d, now), coverage: tokenCheckCoverage(d), flow: buyersVsSellers(d), pools: poolMap(d), whale: whaleInsight(d), biggest: biggestPool(creditedPools(d.pools)), exitPool: biggestSimplePool(creditedPools(d.pools)) };
}
