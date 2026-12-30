// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules for the Solana coin sheet opened from Swap (Joe, 2026-12-16).
 *
 * The chart route already proves its pool server-side (a Token Check
 * credited pool, re-confirmed by GeckoTerminal), but the sheet still
 * trusts nothing blind: an answer must name the exact mint and timeframe
 * on screen, candles are re-cleaned, candles without a proven pool and
 * side are refused, and a stale chart without its time is never drawn.
 * A chart is evidence about one credited pool, never endorsement of a
 * coin, a pinned pool, or the route Jupiter will take.
 */
import {
  chartGeometry,
  cleanCoinCandles,
  COIN_TIMEFRAME_QUERY,
  type ChartGeometry,
  type CoinCandle,
  type CoinTimeframe,
} from "@/lib/telegram/coin-chart";
import { isSolanaAddress } from "@/lib/vela/address";
import { formatPriceUsd } from "@/lib/vela/format";
import { USDC_MINT, WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { CHART_FUTURE_ALLOWANCE_MS } from "@/lib/vela/solana-coin-chart";
import { sparkMinSpanFraction } from "@/lib/vela/sparklines";

export type SolanaCoinChartAnswer = {
  mint: string;
  tf: CoinTimeframe;
  candles: CoinCandle[];
  pool: string | null;
  side: "base" | "quote" | null;
  /** CoinGecko-reported for that one pool only; null whenever there is no pool. */
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  generatedAt: number | null;
  stale: boolean;
  asOf: number | null;
  retryMs: number;
  unavailable: "no-credited-pool" | "no-candles" | null;
  candleSource?: "geckoterminal" | "birdeye";
  poolSource?: "coingecko" | "dexscreener";
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const nonNegative = (v: unknown): number | null => {
  const n = finite(v);
  return n !== null && n >= 0 ? n : null;
};
const timestamp = (v: unknown): number | null => {
  const n = finite(v);
  return n !== null && n > 0 ? n : null;
};

/**
 * One chart answer, only for the exact mint + timeframe asked for. A late
 * answer for a coin the user already left (or another timeframe) is null,
 * never drawn under the new coin's name. Candles survive only beside a
 * valid pool address and a proven side; reported pool numbers survive
 * only beside that pool. A stale series must carry its time or it is
 * refused, so an old chart can never pass as live.
 */
export function parseSolanaCoinChart(body: unknown, mint: string, tf: CoinTimeframe, now: number = Date.now()): SolanaCoinChartAnswer | null {
  const root = rec(body);
  if (!root || root.mint !== mint || root.tf !== tf) return null;
  const pool = typeof root.pool === "string" && isSolanaAddress(root.pool) ? root.pool : null;
  const side = pool && (root.side === "base" || root.side === "quote") ? root.side : null;
  const stale = root.stale === true;
  const asOf = timestamp(root.asOf);
  const candles = pool && side && !(stale && asOf === null) ? cleanCoinCandles(root.candles) : [];
  // Pool, side and reported numbers survive only beside candles that
  // actually draw: a refused or empty series never keeps a pool stats
  // card or a "one credited pool" source line.
  const provenPool = candles.length ? pool : null;
  const generated = timestamp(root.generatedAt);
  const retry = finite(root.retryMs);
  return {
    mint,
    tf,
    candles,
    pool: provenPool,
    side: provenPool ? side : null,
    liquidityUsd: provenPool ? nonNegative(root.liquidityUsd) : null,
    volume24hUsd: provenPool ? nonNegative(root.volume24hUsd) : null,
    // Clock skew only, same allowance as the server; further future is broken.
    generatedAt: generated !== null && generated <= now + CHART_FUTURE_ALLOWANCE_MS ? generated : null,
    stale: stale && candles.length > 0,
    asOf: stale && candles.length > 0 ? asOf : null,
    retryMs: retry !== null && retry >= 0 ? retry : 5_000,
    unavailable: root.unavailable === "no-credited-pool" || root.unavailable === "no-candles" ? root.unavailable : null,
    ...(candles.length ? { candleSource: root.candleSource === "birdeye" ? "birdeye" as const : "geckoterminal" as const, poolSource: root.poolSource === "dexscreener" ? "dexscreener" as const : "coingecko" as const } : {}),
  };
}

/** The /api/price answer, only when it names the exact mint on screen. */
export function parseJupiterCoinPrice(
  body: unknown,
  mint: string,
): { priceUsd: number | null; change24hPct: number | null } {
  const root = rec(body);
  if (!root || root.mint !== mint) return { priceUsd: null, change24hPct: null };
  const price = finite(root.priceUsd);
  const change = finite(root.change24hPct);
  return {
    priceUsd: price !== null && price > 0 ? price : null,
    change24hPct: change !== null && Math.abs(change) <= 100_000 ? change : null,
  };
}

const TIMEFRAME_MS: Record<CoinTimeframe, number> = {
  "15m": 15 * 60_000,
  "1H": 60 * 60_000,
  "4H": 4 * 60 * 60_000,
  "1D": 24 * 60 * 60_000,
};

/**
 * Line mode segments, by candle index. Neighbours more than four candle
 * intervals apart are never joined — a straight line through hours or
 * days that never traded would invent a price. A lone close stays a
 * one-candle segment so the sheet draws a dot, never a full-width line.
 */
export function coinSheetLineSegments(candles: readonly CoinCandle[], tf: CoinTimeframe): number[][] {
  const segments: number[][] = [];
  candles.forEach((candle, index) => {
    const last = segments.at(-1);
    const previous = last ? candles[last.at(-1)!] : undefined;
    if (last && previous && candle.t - previous.t <= 4 * TIMEFRAME_MS[tf]) last.push(index);
    else segments.push([index]);
  });
  return segments;
}

/**
 * The TON chart's geometry with the Solana sparkline span floor: exact
 * USDC/USDT draw at least a 2% range, every other mint at least 0.5%, so
 * a stablecoin's noise is never magnified into a crash. Matched by exact
 * mint only — a look-alike called USDC gets no stablecoin treatment.
 * TON's own geometry is untouched; a wider real range passes through.
 */
export function solanaChartGeometry(
  candles: readonly CoinCandle[],
  mint: string,
  width: number,
  height: number,
  top = 6,
): ChartGeometry | null {
  const base = chartGeometry(candles, width, height, top);
  if (!base) return null;
  const rawHi = Math.max(...candles.map((c) => c.h));
  const minSpan = rawHi * sparkMinSpanFraction(mint);
  if (base.max - base.min >= minSpan) return base;
  const mid = (base.min + base.max) / 2;
  const lo = mid - minSpan / 2;
  const hi = mid + minSpan / 2;
  return {
    ...base,
    min: lo,
    max: hi,
    y: (price) => top + (1 - (price - lo) / (hi - lo)) * height,
    axis: [0, 0.25, 0.5, 0.75, 1].map((f) => hi - f * (hi - lo)),
  };
}

/** 24h change without a signed zero: a move rounding to 0.00% carries no arrow sign. */
export function coinSheetChangeText(change: number | null): string {
  if (change === null || !Number.isFinite(change)) return "— 24h";
  if (Number(change.toFixed(2)) === 0) return "0.00% 24h";
  return `${change > 0 ? "↗ +" : "↘ "}${change.toFixed(2)}% 24h`;
}

/** Big sheet price: plain decimals, never scientific notation, dash when missing. */
export function coinSheetPriceText(value: number | null | undefined): string {
  return formatPriceUsd(value);
}

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";

function plainPrice(value: number, significant: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  // Below a billionth, spelled-out zeros cannot fit an axis or pill and a
  // decimal cap collapses distinct ticks. Use the Market rail's zero-count
  // form ($0.0₁₂5000 is $0.0000000000005000 — the subscript counts every
  // zero after the decimal point), at the asked precision, so ticks stay
  // distinct as precision rises instead of repeating one capped label.
  if (value < 1e-9) {
    const [mantissa, exponent] = value.toExponential(significant - 1).split("e");
    const zeros = -Number(exponent) - 1;
    const digits = mantissa!.replace(".", "");
    const count = [...String(zeros)].map((digit) => SUBSCRIPT[Number(digit)]).join("");
    return `$0.0${count}${digits}`;
  }
  const exponent = Math.floor(Math.log10(value));
  const decimals = Math.max(0, significant - 1 - exponent);
  const text = value.toFixed(decimals);
  const [whole, frac] = text.split(".");
  return `$${Number(whole).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

/** Last-price pill text: same tiny-price form as the axis, so it fits its pill. */
export function coinSheetChartPriceText(value: number): string {
  return plainPrice(value, 4);
}

/**
 * Axis labels that cannot repeat and never leave plain decimals:
 * precision rises until every tick reads differently, so a tiny
 * memecoin range spells its zeros out instead of "$1.8e-6" five times.
 * Identical ticks stay identical — precision cannot invent a difference.
 */
export function coinSheetAxisPriceTexts(values: readonly number[]): string[] {
  const distinct = new Set(values).size;
  for (let significant = 4; significant <= 9; significant++) {
    const texts = values.map((v) => plainPrice(v, significant));
    if (new Set(texts).size >= distinct || significant === 9) return texts;
  }
  return values.map((v) => plainPrice(v, 4));
}

/**
 * A sparse series says how many real candles it has. Fewer than the
 * timeframe's full limit is sparse — 40 15m candles over 20 hours is
 * not a full day — and the date labels beside it make the span obvious.
 */
export function coinSheetSparseNote(candles: readonly CoinCandle[], tf: CoinTimeframe): string | null {
  if (!candles.length || candles.length >= COIN_TIMEFRAME_QUERY[tf].limit) return null;
  return `Only ${candles.length} real ${tf} candle${candles.length === 1 ? "" : "s"} in this window. Gaps mean no trades, not a flat price.`;
}

/**
 * Exact last-candle date and age, always: real thin history is never
 * blanked by a guessed cutoff, and ancient candles can never pass as a
 * fresh chart. Date is UTC so the words match the candle stamp itself.
 */
export function coinSheetCandleAgeNote(candles: readonly CoinCandle[], now: number): string | null {
  const last = candles.at(-1);
  if (!last || !Number.isFinite(now)) return null;
  const date = new Date(last.t).toISOString().slice(0, 10);
  const ageMs = Math.max(0, now - last.t);
  const minutes = Math.floor(ageMs / 60_000);
  const age =
    minutes < 1 ? "under a minute ago"
    : minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"} ago`
    : minutes < 24 * 60 ? `${Math.floor(minutes / 60)} hour${Math.floor(minutes / 60) === 1 ? "" : "s"} ago`
    : `${Math.floor(minutes / (24 * 60))} day${Math.floor(minutes / (24 * 60)) === 1 ? "" : "s"} ago`;
  return `Last real candle ${date} UTC, ${age}.`;
}

/**
 * The unverified line under the mint. Name, ticker and picture are
 * issuer-controlled and copyable, so an unverified coin says so in the
 * header, above the chart — a credited pool never launders a copycat.
 */
export function coinSheetUnverifiedNote(unverified: boolean): string | null {
  return unverified ? "Unverified — the name and picture can be copied. Check the mint." : null;
}

export type CoinSheetHoldings = {
  address: string | null;
  solLamports: number | null;
  tokens: ReadonlyArray<{ mint: string; uiAmount: number }>;
  tokensComplete: boolean;
  loading: boolean;
  error: string | null;
};

/**
 * Proven balances only, or null (a dash). Mainnet, unlocked, and a
 * settled snapshot bound to the exact wallet on screen; SOL needs a
 * non-null read, and a token balance — zero included — needs the raw
 * reply proven complete. Locked, loading, error, another wallet or an
 * incomplete token list is unread, never 0. The exact wSOL mint reads
 * native SOL, as Swap itself does.
 */
export function provenCoinSheetBalances(input: {
  mint: string;
  mainnet: boolean;
  unlocked: boolean;
  address: string | null;
  holdings: CoinSheetHoldings;
}): { coin: number | null; sol: number | null } {
  const { holdings } = input;
  if (!input.mainnet || !input.unlocked || !input.address || holdings.address !== input.address || holdings.loading || holdings.error)
    return { coin: null, sol: null };
  const lamports = holdings.solLamports;
  const sol = lamports !== null && Number.isFinite(lamports) && lamports >= 0 ? lamports / 1e9 : null;
  if (input.mint === WSOL_MINT) return { coin: sol, sol };
  if (holdings.tokensComplete !== true) return { coin: null, sol };
  let coin = 0;
  for (const token of holdings.tokens) {
    if (token.mint !== input.mint) continue;
    if (!Number.isFinite(token.uiAmount) || token.uiAmount < 0) return { coin: null, sol };
    coin += token.uiAmount;
  }
  return { coin, sol };
}

/**
 * Sticky Sell, by exact mint: the coin on screen becomes the pay side
 * and SOL the receive side — USDC when the coin is SOL itself, and
 * selling exact USDC receives SOL. Never matched by symbol, so a
 * look-alike called SOL still sells into real SOL. The caller clears
 * the amount and lets Swap's existing mint proof, quote, caps, fees
 * and signer run unchanged.
 */
export function coinSheetSellPair(mint: string): { payMint: string; receiveMint: string; receiveSymbol: "SOL" | "USDC" } {
  return mint === WSOL_MINT
    ? { payMint: mint, receiveMint: USDC_MINT, receiveSymbol: "USDC" }
    : { payMint: mint, receiveMint: WSOL_MINT, receiveSymbol: "SOL" };
}

/**
 * Client chart retry while the sheet stays open (Joe, 2026-12-22: a
 * 3-retry cap turned a one-minute budget wait into a permanently busy
 * chart). No count cap — the sheet closing is the stop — but pacing is
 * strict: always respect the server's wait (its Retry-After equivalent,
 * retryMs), backoff doubling from a 2s floor to a 64s floor, one
 * in-flight ask, 5-minute bound. A definitive answer (retryMs 0) is
 * never retried. Solana-sheet only — Telegram's chart retry is untouched.
 */
export function solanaChartRetryDelay(retryMs: unknown, retriesDone: number): number | null {
  if (!Number.isInteger(retriesDone) || retriesDone < 0) return null;
  if (retryMs === 0) return null;
  const serverWait = typeof retryMs === "number" && Number.isFinite(retryMs) && retryMs > 0 ? retryMs : 5_000;
  const backoff = 2_000 * 2 ** Math.min(retriesDone, 5);
  return Math.min(Math.max(serverWait, backoff, 1_000), 5 * 60_000);
}

export type CoinSheetHeaderPrice = {
  priceUsd: number | null;
  change24hPct: number | null;
  /** live = Jupiter now; known = price already on screen (Market row); chart = last real close; none = honest dash. */
  source: "live" | "known" | "chart" | "none";
};

/**
 * The sheet's big price, never a permanent dash when a real price is
 * already known elsewhere: live Jupiter first, then the price the user
 * tapped through from (exact mint row), then the chart's last real
 * close, then an honest dash. Junk at any step falls through, never 0.
 */
export function coinSheetHeaderPrice(
  live: { priceUsd: number | null; change24hPct: number | null },
  known: { priceUsd: number | null; change24hPct: number | null } | null | undefined,
  chartLastClose: number | null | undefined,
): CoinSheetHeaderPrice {
  const sane = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const change = (v: number | null | undefined) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100_000 ? v : null;
  const livePrice = sane(live.priceUsd);
  if (livePrice !== null) return { priceUsd: livePrice, change24hPct: change(live.change24hPct), source: "live" };
  const knownPrice = sane(known?.priceUsd);
  if (knownPrice !== null) return { priceUsd: knownPrice, change24hPct: change(known?.change24hPct), source: "known" };
  const close = sane(chartLastClose);
  if (close !== null) return { priceUsd: close, change24hPct: null, source: "chart" };
  return { priceUsd: null, change24hPct: null, source: "none" };
}

/** In-chart delayed label for a bounded-stale series: age said plainly, never posing live. */
export function coinSheetDelayedNote(asOf: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - asOf) / 60_000));
  const age = minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
  return `Delayed · updated ${age}. Live chart is busy right now.`;
}
