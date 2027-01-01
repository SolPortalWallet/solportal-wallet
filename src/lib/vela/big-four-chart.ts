// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Big-four coin page charts (Joe, 2026-12-26: "All the solana charts
 * work but the big 4 don't"). BTC/ETH/BNB/GRAM get the same real
 * candle panel Solana coins get, from the exact pinned sources the
 * Home graphs already prove: WBTC/WETH/WBNB wrapped contracts' proven
 * GeckoTerminal pools, and GRAM's pinned DeDust pool (Telegram loader).
 * Identity is the exact Instaswap target id, never a symbol — a
 * look-alike "BTC" elsewhere charts nothing. Candles are real or the
 * panel says unavailable; nothing is invented, inverted or borrowed.
 */
import { cleanCoinCandles, type CoinCandle, type CoinTimeframe } from "@/lib/telegram/coin-chart";

export type BigFourChartId = "btc" | "eth" | "bnb" | "gram" | "usdt-eth" | "usdc-eth" | "link-eth" | "uni-eth" | "pepe-eth" | "aave-eth" | "shib-eth" | "usdt-bsc" | "usdc-bsc" | "aster-bsc" | "cake-bsc" | "twt-bsc";

const TARGET_IDS: Record<string, BigFourChartId> = {
  "btc.btc": "btc",
  "eth.eth": "eth",
  "bsc.bnb": "bnb",
  "ton.gram": "gram",
  "ton.ton": "gram",
  "eth.usdt": "usdt-eth",
  "eth.usdc": "usdc-eth",
  // ETH Market 5 (Joe, 2027-01-01 polish): exact pinned ERC-20 ids
  // only — a same-symbol copycat target charts nothing.
  "eth.link": "link-eth",
  "eth.uni": "uni-eth",
  "eth.pepe": "pepe-eth",
  "eth.aave": "aave-eth",
  "eth.shib": "shib-eth",
  // BNB Market 5 (Joe, 2027-01-01 polish): exact pinned BEP-20 ids
  // only — a same-symbol copycat target charts nothing.
  "bsc.usdt": "usdt-bsc",
  "bsc.usdc": "usdc-bsc",
  "bsc.aster": "aster-bsc",
  "bsc.cake": "cake-bsc",
  "bsc.twt": "twt-bsc",
};

/** Exact target id -> chart coin, or null (no chart door for that coin). */
export function bigFourChartId(targetId: string | null | undefined): BigFourChartId | null {
  return targetId ? (TARGET_IDS[targetId] ?? null) : null;
}

export function isBigFourChartId(value: unknown): value is BigFourChartId {
  return value === "btc" || value === "eth" || value === "bnb" || value === "gram" || value === "usdt-eth" || value === "usdc-eth" || value === "link-eth" || value === "uni-eth" || value === "pepe-eth" || value === "aave-eth" || value === "shib-eth" || value === "usdt-bsc" || value === "usdc-bsc" || value === "aster-bsc" || value === "cake-bsc" || value === "twt-bsc";
}

/** Honest source line under the chart: what actually traded to draw it. */
export const BIG_FOUR_CHART_SOURCE: Record<BigFourChartId, string> = {
  btc: "Chart: real GeckoTerminal candles for WBTC on Ethereum (custodied BTC wrapper, tracks BTC). Swap shows a live quote before anything moves.",
  eth: "Chart: real GeckoTerminal candles for WETH on Ethereum (wrapped native ETH). Swap shows a live quote before anything moves.",
  bnb: "Chart: real GeckoTerminal candles for WBNB on BNB Chain (wrapped native BNB). Swap shows a live quote before anything moves.",
  gram: "Chart: real GeckoTerminal candles for GRAM's pinned DeDust pool on TON. Swap shows a live quote before anything moves.",
  "usdt-eth": "Chart: real GeckoTerminal candles for the pinned USDT contract on Ethereum. Swap shows a live quote before anything moves.",
  "usdc-eth": "Chart: real GeckoTerminal candles for the pinned USDC contract on Ethereum. Swap shows a live quote before anything moves.",
  // ETH Market 5 trade doors open the direct Uniswap ETH swap, so
  // their source line must never claim a live swap quote.
  "link-eth": "Chart: real GeckoTerminal candles for the pinned LINK contract on Ethereum. Swap with ETH on Uniswap in-wallet; Send and Receive work too.",
  "uni-eth": "Chart: real GeckoTerminal candles for the pinned UNI contract on Ethereum. Swap with ETH on Uniswap in-wallet; Send and Receive work too.",
  "pepe-eth": "Chart: real GeckoTerminal candles for the pinned PEPE contract on Ethereum. Swap with ETH on Uniswap in-wallet; Send and Receive work too.",
  "aave-eth": "Chart: real GeckoTerminal candles for the pinned AAVE contract on Ethereum. Swap with ETH on Uniswap in-wallet; Send and Receive work too.",
  "shib-eth": "Chart: real GeckoTerminal candles for the pinned SHIB contract on Ethereum. Swap with ETH on Uniswap in-wallet; Send and Receive work too.",
  // BNB Market 5 trade doors gate until the BNB swap lands, so their
  // source line must never claim a live swap quote.
  "usdt-bsc": "Chart: real GeckoTerminal candles for the pinned USDT contract on BNB Chain. Swap with BNB on PancakeSwap; Send and Receive work today.",
  "usdc-bsc": "Chart: real GeckoTerminal candles for the pinned USDC contract on BNB Chain. Swap with BNB on PancakeSwap; Send and Receive work today.",
  "aster-bsc": "Chart: real GeckoTerminal candles for the pinned ASTER contract on BNB Chain. Swap with BNB on PancakeSwap; Send and Receive work today.",
  "cake-bsc": "Chart: real GeckoTerminal candles for the pinned CAKE contract on BNB Chain. Swap with BNB on PancakeSwap; Send and Receive work today.",
  "twt-bsc": "Chart: real GeckoTerminal candles for the pinned TWT contract on BNB Chain. Swap with BNB on PancakeSwap; Send and Receive work today.",
};

export type BigFourChartAnswer = {
  coin: BigFourChartId;
  tf: CoinTimeframe;
  candles: CoinCandle[];
  pool: string | null;
  side: "base" | "quote" | null;
  stale: boolean;
  asOf: number | null;
  retryMs: number;
  unavailable: "no-candles" | null;
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const timestamp = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/** Our own route's answer, re-validated and identity-bound to coin + tf. */
export function parseBigFourChart(body: unknown, coin: BigFourChartId, tf: CoinTimeframe): BigFourChartAnswer | null {
  const root = rec(body);
  if (!root || root.coin !== coin || root.tf !== tf) return null;
  const stale = root.stale === true;
  const asOf = timestamp(root.asOf);
  const candles = stale && asOf === null ? [] : cleanCoinCandles(root.candles);
  const pool = typeof root.pool === "string" && root.pool ? root.pool : null;
  const side = pool && (root.side === "base" || root.side === "quote") ? root.side : null;
  const retryMs =
    typeof root.retryMs === "number" && Number.isFinite(root.retryMs) && root.retryMs > 0 ? root.retryMs : 0;
  return {
    coin,
    tf,
    candles,
    pool,
    side,
    stale: stale && candles.length > 0,
    asOf: stale ? asOf : null,
    retryMs,
    unavailable: root.unavailable === "no-candles" ? "no-candles" : null,
  };
}
