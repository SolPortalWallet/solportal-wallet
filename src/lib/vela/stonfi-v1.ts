// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * STON.fi v1 pinned GRAM pools — UNWIRED protocol core (2026-12-14).
 *
 * No coin is enabled here: STONFI_V1_PINS is empty, nothing imports this
 * into a route, panel or signer, and no coin becomes buyable from research
 * alone. A coin gets a pin only after exact official contract/pool checks,
 * deployed code hashes read on-chain, a contact or Joe's explicit listing
 * decision, security review, and Joe's own tiny test buy. Wiring a signer
 * is a separate reviewed PR that must resolve pins through stonfiV1Pin()
 * only, derive the user's jetton wallet locally, re-read the pool getter
 * before signing, and keep every cap below in the signing path.
 *
 * Protocol evidence (official source, read 2026-12-14): ston-fi/dex-core
 * 6ab5b1c (amm.func FEE_DIVIDER=10000, floor base, ceil protocol/referral
 * cuts of base_out, pool refunds when min_out >= out; op.func crc32
 * swap_ok / swap_ok_ref / swap_refund_*), ston-fi/sdk 68be96d RouterV1.ts
 * (swap payload 0x25938561, gas constants), PoolV1.ts (get_pool_data
 * 10-entry shape), PtonV1.ts (pTON master, GRAM buy is a TEP-74 transfer
 * body to the router's pTON wallet, value = amount + forward gas).
 *
 * Fee honesty: docs call v1 referral fixed 0.1%, but live REDO/CHERRY/UTYA
 * pools read lp_fee=70, protocol_fee=30, ref_fee=30 on 2026-12-14. The
 * live getter outranks the headline: fees are read per pool, never
 * hardcoded, absurd fees refuse, and the quote shows every cut plainly.
 * SolPortal's referral is the pool's ref_fee in the output asset, sent by
 * the pool with IGNORE_ERRORS — expected referral is not revenue, and its
 * delivery is separate proof from the user's swap.
 *
 * v1 has NO pool deadline. Only the wallet's bounded valid_until limits
 * the external message; copy must never claim a pool deadline.
 */
import {
  DEDUST_SLIPPAGE_MAX_BPS, DEDUST_TRADE_CAP_NANO, STONFI_FEE_ADDRESS,
  type DedustDirection,
} from "./mainnet-core.ts";
import { derivePinnedJettonWallet, type JettonWalletLayout } from "./ton-usdt-wallet.ts";

type TonCore = typeof import("@ton/core");

export const STONFI_V1_ROUTER = "EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt";
export const STONFI_V1_PTON_MASTER = "EQCM3B12QK1e4yZSf8GtBRT0aLMNyEsBc_DhVfRRtOEffLez";
export const STONFI_V1_SWAP_OP = 0x25938561;
/** crc32 of the FunC op names in dex-core contracts/pool/op.func. */
export const STONFI_V1_OPS = {
  swapOk: 0xc64370e5, swapOkRef: 0x45078540,
  refundNoLiq: 0x5ffe1295, refundReserveErr: 0x38976e9b,
} as const;
/** Official SDK RouterV1 gas constants, fixed here, never caller-chosen. */
export const STONFI_V1_BUY_FORWARD_NANO = 185_000_000n;
export const STONFI_V1_SELL_ATTACH_NANO = 170_000_000n;
export const STONFI_V1_SELL_FORWARD_NANO = 125_000_000n;
/** Absurd-fee gates (bps). Sampled live pools: 70/30/30. A pool whose admin
 *  raises fees past these stops quoting instead of quietly taxing users. */
export const STONFI_V1_MAX_LP_BPS = 200;
export const STONFI_V1_MAX_PROTOCOL_BPS = 100;
export const STONFI_V1_MAX_REF_BPS = 100;

export type StonfiV1Pin = {
  id: string; symbol: string; master: string; decimals: number; pool: string;
  /** Router's coin wallet and pTON wallet, from get_pool_data + derivation. */
  routerJettonWallet: string; routerPtonWallet: string;
  /** Deployed code hashes read on-chain at pin time; a changed hash refuses. */
  poolCodeHash: string; routerCodeHash: string;
  /** Fixed elementary-unit sell cap. Never derived from a price at runtime. */
  jettonCapUnits: bigint;
  walletCodeHex: string; walletCodeHash: string; walletLayout: JettonWalletLayout;
};

/** Empty on purpose. See the header: pins land one reviewed coin at a time. */
export const STONFI_V1_PINS: readonly StonfiV1Pin[] = [];

/** The only production door: an exact local id, or null. */
export function stonfiV1Pin(id: unknown): StonfiV1Pin | null {
  return typeof id === "string" ? STONFI_V1_PINS.find((e) => e.id === id) ?? null : null;
}

/** get_pool_data, exact PoolV1 shape. Addresses friendly workchain-0. */
export type StonfiV1PoolData = {
  reserve0: bigint; reserve1: bigint;
  token0Wallet: string; token1Wallet: string;
  lpFeeBps: number; protocolFeeBps: number; refFeeBps: number;
  protocolFeeAddress: string;
  collected0: bigint; collected1: bigint;
  /** Code hashes observed in the same fresh read. */
  poolCodeHash: string; routerCodeHash: string;
  readAtMs: number;
};

const ceilBps = (n: bigint, bps: number) => (bps > 0 ? (n * BigInt(bps) + 9_999n) / 10_000n : 0n);

function feesSane(lp: number, protocol: number, ref: number): boolean {
  return Number.isInteger(lp) && lp >= 0 && lp <= STONFI_V1_MAX_LP_BPS
    && Number.isInteger(protocol) && protocol >= 0 && protocol <= STONFI_V1_MAX_PROTOCOL_BPS
    && Number.isInteger(ref) && ref >= 0 && ref <= STONFI_V1_MAX_REF_BPS;
}

/** Exact dex-core amm.func math. Referral always included (the pool getter
 *  get_expected_outputs quotes has_ref=false, so it is never the quote). */
export function stonfiV1Math(args: {
  amountIn: bigint; reserveIn: bigint; reserveOut: bigint;
  lpFeeBps: number; protocolFeeBps: number; refFeeBps: number;
}) {
  const { amountIn, reserveIn, reserveOut, lpFeeBps, protocolFeeBps, refFeeBps } = args;
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return null;
  if (!feesSane(lpFeeBps, protocolFeeBps, refFeeBps)) return null;
  const withFee = amountIn * BigInt(10_000 - lpFeeBps);
  const baseOut = (withFee * reserveOut) / (reserveIn * 10_000n + withFee);
  if (baseOut <= 0n || baseOut >= reserveOut) return null;
  const protocolFee = ceilBps(baseOut, protocolFeeBps);
  const referralFee = ceilBps(baseOut, refFeeBps);
  const amountOut = baseOut - protocolFee - referralFee;
  return amountOut > 0n ? { baseOut, protocolFee, referralFee, amountOut } : null;
}

/** Caps on the exact units to be signed. Throws, never clamps. The future
 *  signer must call this itself; a quote having passed is not proof. */
export function assertStonfiV1Cap(pin: StonfiV1Pin, direction: DedustDirection, amountIn: bigint): void {
  if (amountIn <= 0n) throw new Error("Enter an amount above zero.");
  if (direction === "TON_TO_JETTON" && amountIn > DEDUST_TRADE_CAP_NANO)
    throw new Error("Beta cap: up to 25 GRAM per trade.");
  if (direction === "JETTON_TO_TON" && amountIn > pin.jettonCapUnits)
    throw new Error(`Beta cap for ${pin.symbol} per trade. Nothing was sent.`);
  if (direction !== "TON_TO_JETTON" && direction !== "JETTON_TO_TON")
    throw new Error("Only GRAM with one pinned coin. Nothing was sent.");
}

/** Bounded wallet expiry only — v1 pools have no deadline to claim. */
export function assertStonfiV1Expiry(validUntil: number, nowSec: number): void {
  if (!Number.isSafeInteger(validUntil) || validUntil <= nowSec || validUntil > nowSec + 300)
    throw new Error("Bad message expiry. Nothing was sent.");
}

export type StonfiV1Quote = {
  venue: "stonfi-v1"; hops: 1; direction: DedustDirection;
  amountIn: string; amountOut: string; minimumOut: string;
  /** Every cut, plainly: lp fee is inside the curve (bps), protocol and
   *  SolPortal referral are OUTPUT units. Referral delivery is unproven
   *  until chain evidence; it is never shown as received. */
  lpFeeBps: number; protocolFeeBps: number; refFeeBps: number;
  protocolFee: string; referralFee: string;
  slippageBps: number; reserveIn: string; reserveOut: string;
  priceImpactBps: string; readAtMs: number;
};

/**
 * Quote from one fresh pool read, or null. Fails closed on: code-hash
 * mismatch, wrong wallets in either order, zero reserves, absurd fees,
 * stale read, cap breach, input over 1% of the input reserve, curve
 * impact over 200 bps, and a minimum that is not strictly below net
 * (the pool refunds min_out >= out, so 0% slippage can never sign).
 */
export function quoteStonfiV1(args: {
  pin: StonfiV1Pin; pool: StonfiV1PoolData; direction: DedustDirection;
  amountIn: bigint; slippageBps: number; nowMs: number;
}): StonfiV1Quote | null {
  const { pin, pool, direction, amountIn, slippageBps, nowMs } = args;
  if (pool.poolCodeHash !== pin.poolCodeHash || pool.routerCodeHash !== pin.routerCodeHash) return null;
  if (!Number.isSafeInteger(pool.readAtMs) || pool.readAtMs > nowMs || nowMs - pool.readAtMs > 30_000) return null;
  if (!Number.isInteger(slippageBps) || slippageBps <= 0 || slippageBps > DEDUST_SLIPPAGE_MAX_BPS) return null;
  try { assertStonfiV1Cap(pin, direction, amountIn); } catch { return null; }
  let coinReserve: bigint; let gramReserve: bigint;
  if (pool.token0Wallet === pin.routerJettonWallet && pool.token1Wallet === pin.routerPtonWallet) {
    coinReserve = pool.reserve0; gramReserve = pool.reserve1;
  } else if (pool.token0Wallet === pin.routerPtonWallet && pool.token1Wallet === pin.routerJettonWallet) {
    gramReserve = pool.reserve0; coinReserve = pool.reserve1;
  } else return null;
  const buy = direction === "TON_TO_JETTON";
  const reserveIn = buy ? gramReserve : coinReserve;
  const reserveOut = buy ? coinReserve : gramReserve;
  if (reserveIn <= 0n || amountIn * 10_000n > reserveIn * 100n) return null;
  const m = stonfiV1Math({ amountIn, reserveIn, reserveOut, lpFeeBps: pool.lpFeeBps, protocolFeeBps: pool.protocolFeeBps, refFeeBps: pool.refFeeBps });
  if (!m || m.amountOut >= 2n ** 64n) return null;
  if (!buy && m.amountOut > DEDUST_TRADE_CAP_NANO) return null; // stale sell cap cannot exceed 25 GRAM net
  const spot = (amountIn * BigInt(10_000 - pool.lpFeeBps) * reserveOut) / (10_000n * reserveIn);
  if (spot <= 0n) return null;
  const off = spot > m.baseOut ? spot - m.baseOut : 0n;
  if (off * 10_000n > spot * 200n) return null;
  const minimumOut = (m.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  if (minimumOut <= 0n || minimumOut >= m.amountOut) return null; // equality refunds on-chain
  return {
    venue: "stonfi-v1", hops: 1, direction,
    amountIn: amountIn.toString(), amountOut: m.amountOut.toString(), minimumOut: minimumOut.toString(),
    lpFeeBps: pool.lpFeeBps, protocolFeeBps: pool.protocolFeeBps, refFeeBps: pool.refFeeBps,
    protocolFee: m.protocolFee.toString(), referralFee: m.referralFee.toString(),
    slippageBps, reserveIn: reserveIn.toString(), reserveOut: reserveOut.toString(),
    priceImpactBps: ((off * 10_000n) / spot).toString(), readAtMs: pool.readAtMs,
  };
}

/** Swap forward payload, byte shape from SDK RouterV1.createSwapBody.
 *  Referral is always SolPortal's pinned fee address; no caller choice. */
export function stonfiV1SwapPayload(ton: TonCore, a: {
  askWallet: InstanceType<TonCore["Address"]>; minimumOut: bigint;
  user: InstanceType<TonCore["Address"]>;
}) {
  return ton.beginCell()
    .storeUint(STONFI_V1_SWAP_OP, 32)
    .storeAddress(a.askWallet)
    .storeCoins(a.minimumOut)
    .storeAddress(a.user)
    .storeUint(1, 1)
    .storeAddress(ton.Address.parse(STONFI_FEE_ADDRESS))
    .endCell();
}

/** Exact payload check: opcode, fields, referral pin, no extra bits/refs. */
export function checkStonfiV1SwapPayload(ton: TonCore, cell: InstanceType<TonCore["Cell"]>, a: {
  askWallet: string; minimumOut: bigint; user: string;
}): boolean {
  try {
    const s = cell.beginParse();
    if (s.loadUint(32) !== STONFI_V1_SWAP_OP) return false;
    if (s.loadAddress()?.toString() !== a.askWallet) return false;
    if (s.loadCoins() !== a.minimumOut) return false;
    if (s.loadAddress()?.toString() !== a.user) return false;
    if (s.loadUint(1) !== 1) return false;
    if (s.loadAddress()?.toString() !== ton.Address.parse(STONFI_FEE_ADDRESS).toString()) return false;
    return s.remainingBits === 0 && s.remainingRefs === 0;
  } catch { return false; }
}

/**
 * One unsigned internal message from pins only. GRAM pools, single hop:
 * jetton-to-jetton, generic discovery and caller-named destinations do
 * not exist here. Buy: TEP-74 transfer body to the router's pTON wallet
 * (PtonV1 shape, response addr_none as the SDK builds it), value =
 * amount + 0.185 forward gas. Sell: TEP-74 transfer from the user's
 * locally derived jetton wallet to the router, excesses back to the
 * user, 0.17 attach / 0.125 forward. Caps and expiry run here too.
 */
export function buildStonfiV1Message(ton: TonCore, args: {
  pin: StonfiV1Pin; direction: DedustDirection; amountIn: bigint;
  minimumOut: bigint; estimatedOut: bigint; queryId: bigint;
  own: InstanceType<TonCore["Address"]>; validUntil: number; nowSec: number;
}) {
  const { pin, direction, amountIn, minimumOut, estimatedOut, queryId, own } = args;
  assertStonfiV1Cap(pin, direction, amountIn);
  assertStonfiV1Expiry(args.validUntil, args.nowSec);
  if (own.workChain !== 0) throw new Error("Use a regular TON wallet address (workchain 0).");
  if (minimumOut <= 0n || estimatedOut <= 0n || minimumOut >= estimatedOut)
    throw new Error("Bad quote minimum. Nothing was sent.");
  // Signing-path cap, not quote-only: a stale per-coin sell cap (or a
  // caller that skips the quote) must never build over 25 GRAM net.
  if (direction === "JETTON_TO_TON"
    && (estimatedOut > DEDUST_TRADE_CAP_NANO || minimumOut > DEDUST_TRADE_CAP_NANO))
    throw new Error("Beta cap: up to 25 GRAM per trade. Nothing was sent.");
  if (queryId <= 0n || queryId >= 2n ** 63n) throw new Error("Bad query id.");
  const buy = direction === "TON_TO_JETTON";
  const payload = stonfiV1SwapPayload(ton, {
    askWallet: ton.Address.parse(buy ? pin.routerJettonWallet : pin.routerPtonWallet),
    minimumOut, user: own,
  });
  const body = ton.beginCell()
    .storeUint(0x0f8a7ea5, 32).storeUint(queryId, 64).storeCoins(amountIn)
    .storeAddress(ton.Address.parse(STONFI_V1_ROUTER))
    .storeAddress(buy ? null : own)
    .storeBit(0) // no custom payload, ever
    .storeCoins(buy ? STONFI_V1_BUY_FORWARD_NANO : STONFI_V1_SELL_FORWARD_NANO)
    .storeBit(1).storeRef(payload).endCell();
  return {
    to: buy ? ton.Address.parse(pin.routerPtonWallet) : derivePinnedJettonWallet(ton, pin, own),
    value: buy ? amountIn + STONFI_V1_BUY_FORWARD_NANO : STONFI_V1_SELL_ATTACH_NANO,
    body, bounce: true,
  };
}

export type StonfiV1Outcome = "success" | "refund" | "bounce" | "unknown";

/**
 * Outcome from chain evidence only, never broadcast acceptance. Success
 * needs the pool's swap_ok for this query; referral (swap_ok_ref) is
 * reported separately and never upgrades an unknown user swap. Unknown
 * is never resent — the caller must surface it, not retry it.
 */
export function classifyStonfiV1Outcome(evidence: {
  bounced?: boolean; opsSeen?: readonly number[];
}): { outcome: StonfiV1Outcome; referralSeen: boolean } {
  const ops = evidence.opsSeen ?? [];
  const referralSeen = ops.includes(STONFI_V1_OPS.swapOkRef);
  if (ops.includes(STONFI_V1_OPS.swapOk)) return { outcome: "success", referralSeen };
  if (ops.includes(STONFI_V1_OPS.refundNoLiq) || ops.includes(STONFI_V1_OPS.refundReserveErr))
    return { outcome: "refund", referralSeen };
  if (evidence.bounced) return { outcome: "bounce", referralSeen };
  return { outcome: "unknown", referralSeen };
}
