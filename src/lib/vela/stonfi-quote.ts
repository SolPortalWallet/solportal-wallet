// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy/math for STON.fi pinned plain constant-product GRAM pools
 * (pins in mainnet-core.ts). For v2.2 this is the exact contract math from
 * the official dex-core-v2 FunC (2026-12-13). For the v2.1 noprovision
 * pool the source is unpublished, so the same formulas are a model, not
 * proven contract math: it is gated by the pinned code hashes and the
 * STON.fi simulate cross-check on every quote, and it is not audited.
 * Either way: only lp_fee is in the CP curve;
 * protocol and referral fees are separate ceil cuts of the same base_out,
 * in the OUTPUT asset; min_out is checked by the pool after both. Never
 * total-bps-on-input. SolPortal's 50 bps is pinned; no caller can name a
 * pool, router, fee address, bps, recipient or minimum.
 */
import {
  DEDUST_SLIPPAGE_DEFAULT_BPS, DEDUST_SLIPPAGE_MAX_BPS, DEDUST_TRADE_CAP_NANO,
  DEDUST_TRADE_CAP_TON, STONFI_REF_FEE_BPS, dedustMinimumOut, stonfiJetton,
  type DedustDirection, type StonfiJetton, type TradableJettonId,
} from "./mainnet-core.ts";
import { QUOTE_FRESH_MS, isQuoteFresh } from "./dedust-quote.ts";

export type StonfiQuoteRequest = { jettonId: TradableJettonId; direction: DedustDirection; amountIn: bigint; slippageBps: number };

export function parseStonfiQuoteRequest(input: unknown): { ok: true; request: StonfiQuoteRequest } | { ok: false; error: string } {
  const b = input as { jettonId?: unknown; direction?: unknown; amountUnits?: unknown; slippageBps?: unknown } | null;
  if (!b || typeof b !== "object") return { ok: false, error: "Bad request." };
  const entry = stonfiJetton(b.jettonId); // DeDust ids refuse here, and vice versa
  if (!entry || (b.direction !== "TON_TO_JETTON" && b.direction !== "JETTON_TO_TON"))
    return { ok: false, error: "Quotes are only for GRAM with a coin SolPortal trades on STON.fi. Reload the app if this keeps happening." };
  if (typeof b.amountUnits !== "string" || !/^\d{1,20}$/.test(b.amountUnits)) return { ok: false, error: "Enter an amount." };
  const amountIn = BigInt(b.amountUnits);
  if (amountIn <= 0n) return { ok: false, error: "Enter an amount above zero." };
  if (b.direction === "TON_TO_JETTON" && amountIn > DEDUST_TRADE_CAP_NANO)
    return { ok: false, error: `Beta cap: up to ${DEDUST_TRADE_CAP_TON} GRAM per trade.` };
  if (b.direction === "JETTON_TO_TON" && amountIn > entry.jettonCapUnits)
    return { ok: false, error: `Beta cap: up to ${entry.jettonCapText} ${entry.symbol} per trade.` };
  const slippageBps = b.slippageBps === undefined ? DEDUST_SLIPPAGE_DEFAULT_BPS : b.slippageBps;
  if (typeof slippageBps !== "number" || !Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > DEDUST_SLIPPAGE_MAX_BPS)
    return { ok: false, error: "Slippage must be between 0% and 1%." };
  return { ok: true, request: { jettonId: entry.id, direction: b.direction, amountIn, slippageBps } };
}

const ceilBps = (n: bigint, bps: number) => (bps > 0 ? (n * BigInt(bps) + 9_999n) / 10_000n : 0n);

/** CP + fee math (v2.2 exact FunC; v2.1 unpublished-source model, see header). Null on any bad input; referral is always the pinned 50 bps. */
export function stonfiMath(args: { amountIn: bigint; reserveIn: bigint; reserveOut: bigint; lpFeeBps: number; protocolFeeBps: number }) {
  const { amountIn, reserveIn, reserveOut, lpFeeBps, protocolFeeBps } = args;
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return null;
  if (![lpFeeBps, protocolFeeBps].every((n) => Number.isInteger(n) && n >= 0 && n < 10_000)) return null;
  const withFee = amountIn * BigInt(10_000 - lpFeeBps);
  const baseOut = (withFee * reserveOut) / (reserveIn * 10_000n + withFee);
  if (baseOut <= 0n || baseOut >= reserveOut) return null;
  const protocolFee = ceilBps(baseOut, protocolFeeBps);
  const solportalFee = ceilBps(baseOut, STONFI_REF_FEE_BPS);
  const amountOut = baseOut - protocolFee - solportalFee;
  return amountOut > 0n ? { baseOut, protocolFee, solportalFee, amountOut } : null;
}

export type StonfiQuote = {
  kind: "given_in"; hops: 1; venue: "stonfi";
  jettonId: TradableJettonId; direction: DedustDirection;
  amountIn: string; amountOut: string; minimumOut: string;
  /** Protocol-fee cut in OUTPUT units (lp fee is inside the curve). */
  tradeFee: string;
  /** SolPortal 0.5% in OUTPUT units; accrues in a STON.fi Vault, not instant. */
  solportalFee: string; solportalFeeBps: number;
  lpFeeBps: number; protocolFeeBps: number;
  slippageBps: number; reserveIn: string; reserveOut: string;
  inputReserveBps: string; priceImpactBps: string;
  caps: { ton: number; jettonUnits: string };
  quotedAtMs: number; expiresAtMs: number;
};

/** Sanity shared server/client: exact pinned fees, input <=1% of input
 *  reserve, curve impact (lp fee excluded) <=200 bps, math recomputed.
 *  "sell-cap" is the one refusal worth naming to the user (v2.1 sell whose
 *  estimated receive is over the GRAM beta cap); every other bad shape is
 *  a plain null, never a repaired quote. */
export function evaluateStonfiQuoteResult(args: {
  request: StonfiQuoteRequest; reserveIn: bigint; reserveOut: bigint;
  lpFeeBps: number; protocolFeeBps: number; quotedAtMs: number; nowMs: number;
}): StonfiQuote | "sell-cap" | null {
  const entry: StonfiJetton | null = stonfiJetton(args.request.jettonId);
  if (!entry || args.lpFeeBps !== entry.lpFeeBps || args.protocolFeeBps !== entry.protocolFeeBps) return null;
  const { amountIn } = args.request;
  if (amountIn * 10_000n > args.reserveIn * 100n) return null; // >1% of reserve
  const m = stonfiMath({ amountIn, reserveIn: args.reserveIn, reserveOut: args.reserveOut, lpFeeBps: args.lpFeeBps, protocolFeeBps: args.protocolFeeBps });
  if (!m || m.amountOut >= 2n ** 64n || !isQuoteFresh(args.quotedAtMs, args.nowMs)) return null;
  const spot = (amountIn * BigInt(10_000 - args.lpFeeBps) * args.reserveOut) / (10_000n * args.reserveIn);
  if (spot <= 0n) return null;
  const off = spot > m.baseOut ? spot - m.baseOut : 0n;
  if (off * 10_000n > spot * 200n) return null;
  if (entry.stonfiRouter.version === "2.1-noprovision" && args.request.direction === "JETTON_TO_TON" && m.amountOut > DEDUST_TRADE_CAP_NANO) return "sell-cap";
  const minimumOut = dedustMinimumOut(m.amountOut, args.request.slippageBps);
  if (minimumOut === null) return null;
  return {
    kind: "given_in", hops: 1, venue: "stonfi", jettonId: entry.id, direction: args.request.direction,
    amountIn: amountIn.toString(), amountOut: m.amountOut.toString(), minimumOut: minimumOut.toString(),
    tradeFee: m.protocolFee.toString(), solportalFee: m.solportalFee.toString(), solportalFeeBps: STONFI_REF_FEE_BPS,
    lpFeeBps: args.lpFeeBps, protocolFeeBps: args.protocolFeeBps, slippageBps: args.request.slippageBps,
    reserveIn: args.reserveIn.toString(), reserveOut: args.reserveOut.toString(),
    inputReserveBps: ((amountIn * 10_000n) / args.reserveIn).toString(),
    priceImpactBps: ((off * 10_000n) / spot).toString(),
    caps: { ton: DEDUST_TRADE_CAP_TON, jettonUnits: entry.jettonCapUnits.toString() },
    quotedAtMs: args.quotedAtMs, expiresAtMs: args.quotedAtMs + QUOTE_FRESH_MS,
  };
}

/** Client/shared wrapper: a sell-cap refusal is no quote at all here, so a
 *  quote answer naming one fails closed in checkedTradeQuote. Only the
 *  server reads the named result, to say why. */
export function evaluateStonfiQuote(args: Parameters<typeof evaluateStonfiQuoteResult>[0]): StonfiQuote | null {
  const r = evaluateStonfiQuoteResult(args);
  return r === "sell-cap" ? null : r;
}

/** Simulate cross-check: API ask must be within 10 bps of local net math
 *  (reserves can move between reads; wider is not this pool talking). */
export function stonfiSimulateAgrees(localOut: bigint, apiOut: bigint): boolean {
  if (localOut <= 0n || apiOut <= 0n) return false;
  const off = localOut > apiOut ? localOut - apiOut : apiOut - localOut;
  return off * 10_000n <= localOut * 10n + 10_000n;
}
