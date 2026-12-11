// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for DeDust TON <-> USDT QUOTES ONLY. Swapping is not enabled:
 * nothing here signs, builds a swap message, broadcasts, or talks to a signer,
 * and there is no execution path for a quote produced from this module.
 *
 * Identity is pinned, never symbol- or API-chosen:
 * - Factory EQBfBWT7X2BHg9tXAxzhz2aKiNTU1tpt5NsiK0uSDW_YAJ67, re-verified
 *   2026-12-11 on DeDust's official docs (docs.dedust.io/reference/factory and
 *   hub.dedust.io/contracts/v2/reference/core/factory/).
 * - USDT is the existing pinned Tether master from ton-jetton.ts.
 * - Pool/vault addresses are derived on-chain through that factory in
 *   dedust-quote.server.ts, never hardcoded from an explorer or REST API.
 *
 * Single-hop, given-in only (DeDust implements only given_in). Integer
 * elementary units everywhere: nanotons for TON, 6-decimal micro-units for
 * USDT. Display caps reuse the beta signer caps (75 TON / 50 USDT) so a quote
 * can never advertise a size the beta would refuse; whether a future signing
 * PR counts attached gas inside the 75 TON is that PR's decision, not made here.
 */
import { TON_SEND_CAP_NANO, TON_SEND_CAP_TON, USDT_SEND_CAP, USDT_SEND_CAP_UNITS } from "./mainnet-core.ts";
import { USDT_MASTER } from "./ton-jetton.ts";

export const DEDUST_FACTORY = "EQBfBWT7X2BHg9tXAxzhz2aKiNTU1tpt5NsiK0uSDW_YAJ67";
export { USDT_MASTER };
/** DeDust PoolType TL-B: volatile$0, stable$1. Only the volatile pool is quoted. */
export const DEDUST_POOL_TYPE_VOLATILE = 0;

export const QUOTE_SLIPPAGE_DEFAULT_BPS = 50; // 0.5%
export const QUOTE_SLIPPAGE_MAX_BPS = 100; // 1%
/** Refuse a quote whose input is more than 1% of the input reserve. */
export const QUOTE_MAX_INPUT_RESERVE_BPS = 100n;
export const QUOTE_FRESH_MS = 30_000;
export const QUOTES_ONLY_MESSAGE = "Quotes only — swapping not enabled.";

export type DedustAsset = "native" | "usdt";
export type DedustDirection = "TON_TO_USDT" | "USDT_TO_TON";

export const directionAssets = (d: DedustDirection): { assetIn: DedustAsset; assetOut: DedustAsset } =>
  d === "TON_TO_USDT" ? { assetIn: "native", assetOut: "usdt" } : { assetIn: "usdt", assetOut: "native" };

export type DedustQuoteRequest = { direction: DedustDirection; amountIn: bigint; slippageBps: number };

/**
 * Bounded request: exact direction, integer elementary units as a decimal
 * string (no floats, exponents, signs, or symbols), beta cap, slippage an
 * integer 0..100 bps defaulting to 50. Unknown fields are ignored by the
 * caller; nothing here can name a pool, vault, token, or recipient.
 */
export function parseDedustQuoteRequest(input: unknown): { ok: true; request: DedustQuoteRequest } | { ok: false; error: string } {
  const b = input as { direction?: unknown; amountUnits?: unknown; slippageBps?: unknown } | null;
  if (!b || typeof b !== "object") return { ok: false, error: "Bad request." };
  if (b.direction !== "TON_TO_USDT" && b.direction !== "USDT_TO_TON") return { ok: false, error: "Only TON and USDT quotes are available." };
  if (typeof b.amountUnits !== "string" || !/^\d{1,20}$/.test(b.amountUnits)) return { ok: false, error: "Enter an amount." };
  const amountIn = BigInt(b.amountUnits);
  if (amountIn <= 0n) return { ok: false, error: "Enter an amount above zero." };
  if (b.direction === "TON_TO_USDT" && amountIn > TON_SEND_CAP_NANO)
    return { ok: false, error: `Beta cap: quotes up to ${TON_SEND_CAP_TON} TON.` };
  if (b.direction === "USDT_TO_TON" && amountIn > USDT_SEND_CAP_UNITS)
    return { ok: false, error: `Beta cap: quotes up to ${USDT_SEND_CAP} USDT.` };
  const slippageBps = b.slippageBps === undefined ? QUOTE_SLIPPAGE_DEFAULT_BPS : b.slippageBps;
  if (typeof slippageBps !== "number" || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > QUOTE_SLIPPAGE_MAX_BPS)
    return { ok: false, error: "Slippage must be between 0% and 1%." };
  return { ok: true, request: { direction: b.direction, amountIn, slippageBps } };
}

/** Minimum-output limit a future signing PR would put in SwapStepParams: floor(out * (10000-bps)/10000). */
export function slippageLimit(amountOut: bigint, slippageBps: number): bigint | null {
  if (amountOut <= 0n || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > QUOTE_SLIPPAGE_MAX_BPS) return null;
  const limit = (amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  return limit > 0n ? limit : null;
}

/** Pool assets must be exactly native + pinned USDT, in either order. Returns native's index. */
export function checkPoolAssets(assets: readonly (DedustAsset | null)[]): { nativeIndex: 0 | 1 } | null {
  if (assets.length !== 2) return null;
  if (assets[0] === "native" && assets[1] === "usdt") return { nativeIndex: 0 };
  if (assets[0] === "usdt" && assets[1] === "native") return { nativeIndex: 1 };
  return null;
}

export function isQuoteFresh(quotedAtMs: number, nowMs: number): boolean {
  return Number.isFinite(quotedAtMs) && Number.isFinite(nowMs) && nowMs >= quotedAtMs && nowMs - quotedAtMs <= QUOTE_FRESH_MS;
}

export type DedustQuote = {
  quotesOnly: true;
  swappingEnabled: false;
  message: typeof QUOTES_ONLY_MESSAGE;
  kind: "given_in";
  hops: 1;
  direction: DedustDirection;
  /** Elementary units, decimal strings. */
  amountIn: string;
  amountOut: string;
  /** Slippage floor for display; not a promise and not signable in this PR. */
  minimumOut: string;
  /** Pool trade fee, in the input asset's units (estimate_swap_out). */
  tradeFee: string;
  slippageBps: number;
  reserveIn: string;
  reserveOut: string;
  /** Input as basis points of the input reserve (integer, floored). */
  inputReserveBps: string;
  caps: { ton: number; usdt: number };
  quotedAtMs: number;
  expiresAtMs: number;
};

/**
 * Every guard on an estimate_swap_out answer before it may be shown. Any
 * failure is unavailable (null), never a repaired or approximate quote:
 * wrong output asset, empty reserves, output at/above the output reserve,
 * fee at/above the input, input over 1% of its reserve, stale/future quote,
 * or a zero slippage limit.
 */
export function evaluateDedustQuote(args: {
  request: DedustQuoteRequest;
  reserveIn: bigint;
  reserveOut: bigint;
  assetOut: DedustAsset | null;
  amountOut: bigint;
  tradeFee: bigint;
  quotedAtMs: number;
  nowMs: number;
}): DedustQuote | null {
  const { request, reserveIn, reserveOut, amountOut, tradeFee } = args;
  if (args.assetOut !== directionAssets(request.direction).assetOut) return null;
  if (reserveIn <= 0n || reserveOut <= 0n) return null;
  if (amountOut <= 0n || amountOut >= reserveOut) return null;
  if (tradeFee < 0n || tradeFee >= request.amountIn) return null;
  // Exact integer check, not the floored display value: in/reserveIn <= 1%.
  if (request.amountIn * 10_000n > reserveIn * QUOTE_MAX_INPUT_RESERVE_BPS) return null;
  if (!isQuoteFresh(args.quotedAtMs, args.nowMs)) return null;
  const minimumOut = slippageLimit(amountOut, request.slippageBps);
  if (minimumOut === null) return null;
  return {
    quotesOnly: true,
    swappingEnabled: false,
    message: QUOTES_ONLY_MESSAGE,
    kind: "given_in",
    hops: 1,
    direction: request.direction,
    amountIn: request.amountIn.toString(),
    amountOut: amountOut.toString(),
    minimumOut: minimumOut.toString(),
    tradeFee: tradeFee.toString(),
    slippageBps: request.slippageBps,
    reserveIn: reserveIn.toString(),
    reserveOut: reserveOut.toString(),
    inputReserveBps: ((request.amountIn * 10_000n) / reserveIn).toString(),
    caps: { ton: TON_SEND_CAP_TON, usdt: USDT_SEND_CAP },
    quotedAtMs: args.quotedAtMs,
    expiresAtMs: args.quotedAtMs + QUOTE_FRESH_MS,
  };
}
