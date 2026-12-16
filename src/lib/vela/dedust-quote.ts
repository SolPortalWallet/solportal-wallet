// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for DeDust TON <-> pinned jetton quotes. Nothing here signs or
 * broadcasts: the keystore signer (mainnet-multichain.ts) builds the one swap
 * message from pins, and ton-trade-client.ts re-quotes before asking it to.
 *
 * Identity is the id-keyed table in mainnet-core.ts, never symbol- or
 * API-chosen: a request names a local id and nothing else. The server still
 * re-derives pool/vaults through the pinned factory and refuses any answer
 * that is not the pin.
 *
 * Single-hop, given-in only (DeDust implements only given_in). Integer
 * elementary units everywhere. Quote caps are the trading caps (25 GRAM buy,
 * the entry's fixed unit sell cap), so a quote can never advertise a size
 * the signer would refuse.
 */
import {
  DEDUST_SLIPPAGE_DEFAULT_BPS, DEDUST_SLIPPAGE_MAX_BPS, DEDUST_TRADE_CAP_NANO, DEDUST_TRADE_CAP_TON,
  dedustJetton, dedustMinimumOut, marketSellOverCap, type DedustDirection, type TradableJettonId,
} from "./mainnet-core.ts";

export { DEDUST_FACTORY, DEDUST_NATIVE_VAULT, DEDUST_POOL, DEDUST_USDT_VAULT, dedustJetton, tradableJetton, type DedustDirection, type DedustJetton, type TradableJetton, type TradableJettonId } from "./mainnet-core.ts";
/** DeDust PoolType TL-B: volatile$0, stable$1. Only the volatile pool is quoted. */
export const DEDUST_POOL_TYPE_VOLATILE = 0;

export const QUOTE_SLIPPAGE_DEFAULT_BPS = DEDUST_SLIPPAGE_DEFAULT_BPS;
export const QUOTE_SLIPPAGE_MAX_BPS = DEDUST_SLIPPAGE_MAX_BPS;
/** Refuse a quote whose input is more than 1% of the input reserve. */
export const QUOTE_MAX_INPUT_RESERVE_BPS = 100n;
/**
 * Lying-quote bounds (adversarial review 2026-12-12). The pinned pools' real
 * fees are 0.10% (USDT) and 0.25% (every other pin, read on-chain 2026-12-13) and
 * an input capped at 1% of its reserve cannot move a
 * constant-product pool more than about 99 bps, so a fee over 1% of the input
 * or an estimate more than 200 bps from the after-fee spot rate on the SAME
 * answer's reserves is not this pool talking — it is a buggy or lying RPC
 * understating the output the user would review and sign a minimum from.
 * 200 bps leaves headroom for the pool moving between the reserves read and
 * the estimate read. Residual, plainly: reserves and estimate lied about
 * CONSISTENTLY (a fake ratio) still pass — Toncenter is trusted transport,
 * the user reviews the estimate, and the pool enforces the signed minimum.
 */
export const QUOTE_MAX_FEE_BPS = 100n;
export const QUOTE_MAX_IMPACT_BPS = 200n;
export const QUOTE_FRESH_MS = 30_000;

/** Native, or THE entry being quoted — never a named third asset. */
export type DedustAsset = "native" | "jetton";

export const directionAssets = (d: DedustDirection): { assetIn: DedustAsset; assetOut: DedustAsset } =>
  d === "TON_TO_JETTON" ? { assetIn: "native", assetOut: "jetton" } : { assetIn: "jetton", assetOut: "native" };

export type DedustQuoteRequest = { jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; slippageBps: number };

/**
 * Bounded request: an exact table id, exact direction, integer elementary
 * units as a decimal string (no floats, exponents, signs, or symbols), beta
 * cap, slippage an integer 0..100 bps defaulting to 50. Unknown fields are
 * ignored by the caller; nothing here can name a pool, vault, token address,
 * or recipient — an address or symbol where the id belongs is refused. The
 * #215 direction strings are refused cleanly too: a stale cached bundle
 * gets a plain error until it reloads, never a silent alias.
 */
export function parseDedustQuoteRequest(input: unknown): { ok: true; request: DedustQuoteRequest } | { ok: false; error: string } {
  const b = input as { jettonId?: unknown; direction?: unknown; amountUnits?: unknown; slippageBps?: unknown } | null;
  if (!b || typeof b !== "object") return { ok: false, error: "Bad request." };
  const entry = dedustJetton(b.jettonId);
  if (!entry || (b.direction !== "TON_TO_JETTON" && b.direction !== "JETTON_TO_TON"))
    return { ok: false, error: "Quotes are only for GRAM with a coin SolPortal trades. Reload the app if this keeps happening." };
  if (typeof b.amountUnits !== "string" || !/^\d{1,20}$/.test(b.amountUnits)) return { ok: false, error: "Enter an amount." };
  const amountIn = BigInt(b.amountUnits);
  if (amountIn <= 0n) return { ok: false, error: "Enter an amount above zero." };
  if (b.direction === "TON_TO_JETTON" && amountIn > DEDUST_TRADE_CAP_NANO)
    return { ok: false, error: `Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM per trade.` };
  if (b.direction === "JETTON_TO_TON" && amountIn > entry.jettonCapUnits)
    return { ok: false, error: `Beta cap: up to ${entry.jettonCapText} ${entry.symbol} per trade.` };
  const slippageBps = b.slippageBps === undefined ? QUOTE_SLIPPAGE_DEFAULT_BPS : b.slippageBps;
  if (typeof slippageBps !== "number" || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > QUOTE_SLIPPAGE_MAX_BPS)
    return { ok: false, error: "Slippage must be between 0% and 1%." };
  return { ok: true, request: { jettonId: entry.id, direction: b.direction, amountIn, slippageBps } };
}

/** Minimum-output limit the signer recomputes (mainnet-core.ts). */
export const slippageLimit = dedustMinimumOut;

/** Pool assets must be exactly native + the quoted entry, in either order. Returns native's index. */
export function checkPoolAssets(assets: readonly (DedustAsset | null)[]): { nativeIndex: 0 | 1 } | null {
  if (assets.length !== 2) return null;
  if (assets[0] === "native" && assets[1] === "jetton") return { nativeIndex: 0 };
  if (assets[0] === "jetton" && assets[1] === "native") return { nativeIndex: 1 };
  return null;
}

export function isQuoteFresh(quotedAtMs: number, nowMs: number): boolean {
  return Number.isFinite(quotedAtMs) && Number.isFinite(nowMs) && nowMs >= quotedAtMs && nowMs - quotedAtMs <= QUOTE_FRESH_MS;
}

export type DedustQuote = {
  kind: "given_in";
  hops: 1;
  jettonId: TradableJettonId;
  direction: DedustDirection;
  /** Elementary units, decimal strings. */
  amountIn: string;
  amountOut: string;
  /** Slippage floor: the exact limit the signer recomputes and puts on-chain. */
  minimumOut: string;
  /** Pool trade fee, in the input asset's units (estimate_swap_out). */
  tradeFee: string;
  slippageBps: number;
  reserveIn: string;
  reserveOut: string;
  /** Input as basis points of the input reserve (integer, floored). */
  inputReserveBps: string;
  /** Estimated price impact in bps (integer, floored), pool fee excluded: how far
   *  the estimate sits below the spot rate on the after-fee input. Reserves and
   *  estimate are separate reads, so a pool that moved between them can read 0. */
  priceImpactBps: string;
  /** Buy cap in TON; sell cap in elementary units (a JS number cannot hold meme caps). */
  caps: { ton: number; jettonUnits: string };
  quotedAtMs: number;
  expiresAtMs: number;
};

/**
 * Reserve/fee/impact consistency of one quote, shared by the server's
 * evaluate and the client's re-check so the two can never drift: reserves
 * above zero, output inside the output reserve, input at most 1% of its
 * reserve (exact integer check, not the floored display value), fee at most
 * 1% of the input plus one unit of pool rounding on tiny amounts, and the
 * estimate within 200 bps of the after-fee spot rate either way (far below
 * understates what the user signs for; far above is equally not this pool).
 * Returns the display bps, or null when the numbers do not hang together.
 */
export function dedustQuoteSanity(args: {
  amountIn: bigint; amountOut: bigint; tradeFee: bigint; reserveIn: bigint; reserveOut: bigint;
}): { inputReserveBps: string; priceImpactBps: string } | null {
  const { amountIn, amountOut, tradeFee, reserveIn, reserveOut } = args;
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return null;
  if (amountOut <= 0n || amountOut >= reserveOut) return null;
  if (tradeFee < 0n || tradeFee >= amountIn) return null;
  if (tradeFee * 10_000n > amountIn * QUOTE_MAX_FEE_BPS + 10_000n) return null;
  if (amountIn * 10_000n > reserveIn * QUOTE_MAX_INPUT_RESERVE_BPS) return null;
  const spotOut = ((amountIn - tradeFee) * reserveOut) / reserveIn;
  if (spotOut <= 0n) return null;
  const off = spotOut > amountOut ? spotOut - amountOut : amountOut - spotOut;
  if (off * 10_000n > spotOut * QUOTE_MAX_IMPACT_BPS) return null;
  return {
    inputReserveBps: ((amountIn * 10_000n) / reserveIn).toString(),
    priceImpactBps: (spotOut > amountOut ? ((spotOut - amountOut) * 10_000n) / spotOut : 0n).toString(),
  };
}

/**
 * Every guard on an estimate_swap_out answer before it may be shown. Any
 * failure is unavailable (null), never a repaired or approximate quote:
 * wrong output asset, reserve/fee/impact numbers that do not hang together
 * (dedustQuoteSanity), stale/future quote, or a zero slippage limit.
 */
export function evaluateDedustQuoteResult(args: {
  request: DedustQuoteRequest;
  reserveIn: bigint;
  reserveOut: bigint;
  assetOut: DedustAsset | null;
  amountOut: bigint;
  tradeFee: bigint;
  quotedAtMs: number;
  nowMs: number;
}): DedustQuote | "sell-cap" | null {
  const { request, reserveIn, reserveOut, amountOut, tradeFee } = args;
  const entry = dedustJetton(request.jettonId);
  if (!entry) return null;
  // The signer refuses an estimate at or over 2^64 units; never show one.
  if (amountOut >= 2n ** 64n) return null;
  if (args.assetOut !== directionAssets(request.direction).assetOut) return null;
  const sanity = dedustQuoteSanity({ amountIn: request.amountIn, amountOut, tradeFee, reserveIn, reserveOut });
  if (!sanity) return null;
  if (marketSellOverCap(request.direction, amountOut)) return "sell-cap";
  if (!isQuoteFresh(args.quotedAtMs, args.nowMs)) return null;
  const minimumOut = slippageLimit(amountOut, request.slippageBps);
  if (minimumOut === null) return null;
  return {
    kind: "given_in",
    hops: 1,
    jettonId: entry.id,
    direction: request.direction,
    amountIn: request.amountIn.toString(),
    amountOut: amountOut.toString(),
    minimumOut: minimumOut.toString(),
    tradeFee: tradeFee.toString(),
    slippageBps: request.slippageBps,
    reserveIn: reserveIn.toString(),
    reserveOut: reserveOut.toString(),
    inputReserveBps: sanity.inputReserveBps,
    priceImpactBps: sanity.priceImpactBps,
    caps: { ton: DEDUST_TRADE_CAP_TON, jettonUnits: entry.jettonCapUnits.toString() },
    quotedAtMs: args.quotedAtMs,
    expiresAtMs: args.quotedAtMs + QUOTE_FRESH_MS,
  };
}

/** Client wrapper: sell-cap is no quote; only server names it. */
export function evaluateDedustQuote(args: Parameters<typeof evaluateDedustQuoteResult>[0]): DedustQuote | null {
  const r = evaluateDedustQuoteResult(args);
  return r === "sell-cap" ? null : r;
}
