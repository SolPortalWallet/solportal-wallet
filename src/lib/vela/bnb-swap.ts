// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB PancakeSwap direct swap (Joe, 2027-01-01): BNB <-> the five
 * pinned BEP-20 coins (USDT/USDC/ASTER/CAKE/TWT, exact contracts in
 * eth-send.ts BEP20_SEND_ASSETS) through the pinned PancakeSwap V3
 * SmartRouter on chainId 56. Pure rules, no key material; the signer
 * (mainnet-multichain.ts, keystore chunk) builds every byte itself
 * from structured intent and re-checks here before signing.
 *
 * Pins verified 2027-01-01 against PancakeSwap docs + live chain
 * reads (eth_call only, nothing sent): SmartRouter
 * 0x13f4EA83D0bd40E75C8222255bc855a974568Dd4 (code holds
 * exactInputSingle 0x04e45aaf WITHOUT deadline, multicall(uint256,
 * bytes[]) 0x5ae401dc, refundETH 0x12210e8a, unwrapWETH9
 * 0x49404b7c), V3 factory 0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865,
 * QuoterV2 0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997, WBNB
 * 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c. Per-coin pool + fee
 * tier below came from factory.getPool(WBNB, coin, fee) reads and
 * QuoterV2 quotes at 0.01 BNB; the prepare read re-proves
 * getPool == pinned pool and pool token0/token1/fee on both
 * endpoints before any review is shown. TWT fee-500 pool quoted
 * ~6x off market, so TWT pins the 2500 tier; ASTER/TWT 100-tier
 * pools have no liquidity and revert quotes.
 *
 * Fee (Joe picked 0.85% separate leg): signer-enforced exact-amount
 * transfer of 0.85% of the input asset to the pinned BNB fee wallet
 * (same address Joe confirmed for BNB claim links), signed in the
 * same intent, broadcast ONLY after the swap receipt is 0x1 on two
 * endpoints. The public signed fee bytes + swap hash persist in the
 * BNB send lock BEFORE the swap broadcast, so a closed tab resumes
 * the fee leg on reopen instead of losing it (ETH #592 review M1).
 * No third leg exists in this shape.
 *
 * Caps, signer-enforced, lower wins: per-coin unit ceiling
 * (50/50/250/50/400) on the coin leg AND 0.2 BNB on the BNB leg
 * AND 1 SOL-equivalent on input value + fee leg + every gas
 * maximum, fresh two-source prices for both legs, unpriced / stale
 * / divergent refuses. Off-market guard is worst-case: min-out
 * valued at the LOW output price must be >= 97% of input valued at
 * the HIGH input price (ETH #592 review M2 — hi/hi let a fill land
 * at 87.1% of low market). Slippage is exactly 1%: min-out in the
 * signed bytes is floor(quoted * 9900 / 10000), deadline in the
 * signed multicall bytes, recipient is always this wallet.
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import type { PriceQuote, SendResult } from "@/lib/vela/send-contract";
import {
  BEP20_GAS_LIMIT,
  BNB_CHAIN_ID,
  BNB_CLAIM_FEE_WALLET,
  BNB_GAS_LIMIT,
  BNB_MAX_FEE_PER_GAS_CEILING,
  BNB_MAX_PRIORITY_FEE_CEILING,
  BNB_PRIORITY_FEE_FLOOR,
  BNB_SEND_CAP_WEI,
  bep20AssetByContract,
  bep20SendAsset,
  bytesHex,
  checkSignatureRange,
  decodeType2,
  hexBytes,
  validateBnbDestination,
  type Bep20SendAsset,
  type Bep20SendAssetId,
  type EthTxFields,
} from "@/lib/vela/eth-send";

const refuse = (code: "over-cap" | "bad-address" | "unsupported" | "unpriced" | "stale-price" | "price-divergence" | "expired", reason: string) =>
  ({ ok: false, code, reason }) as const;

/* ---------------- pinned PancakeSwap V3 contracts (chainId 56) ---------------- */

export const PANCAKE_SMART_ROUTER = "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4";
export const PANCAKE_V3_FACTORY = "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865";
export const PANCAKE_QUOTER_V2 = "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997";
export const WBNB_CONTRACT = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
/** Same pinned fee wallet Joe confirmed for BNB Chain claim links. */
export const BNB_SWAP_FEE_WALLET = BNB_CLAIM_FEE_WALLET;

export type BnbSwapPool = { assetId: Bep20SendAssetId; feeTier: number; pool: string };
/** One pinned WBNB pool per coin; prepare re-proves it via the factory. */
export const BNB_SWAP_POOLS: readonly BnbSwapPool[] = Object.freeze([
  Object.freeze({ assetId: "bsc.usdt", feeTier: 100, pool: "0x172fcd41e0913e95784454622d1c3724f546f849" }),
  Object.freeze({ assetId: "bsc.usdc", feeTier: 100, pool: "0xf2688fb5b81049dfb7703ada5e770543770612c4" }),
  Object.freeze({ assetId: "bsc.aster", feeTier: 500, pool: "0xfc185e4bc9d0e12b7835f0e31b7d032c6579f894" }),
  Object.freeze({ assetId: "bsc.cake", feeTier: 500, pool: "0xafb2da14056725e3ba3a30dd846b6bbbd7886c56" }),
  Object.freeze({ assetId: "bsc.twt", feeTier: 2500, pool: "0x8ccb4544b3030dacf3d4d71c658f04e8688e25b1" }),
] as const);

export function bnbSwapPool(assetId: unknown): BnbSwapPool | null {
  return BNB_SWAP_POOLS.find((p) => p.assetId === assetId) ?? null;
}

/* ---------------- caps, fee, gas (signer constants) ---------------- */

export const BNB_SWAP_FEE_BPS = 85; // 0.85% of input, separate leg
export const BNB_SWAP_SLIPPAGE_BPS = 100; // exactly 1%, min-out in signed bytes
export const BNB_SWAP_VALUE_CAP_SOL = 1;
export const BNB_SWAP_BNB_CAP_WEI = BNB_SEND_CAP_WEI; // 0.2 BNB leg ceiling
/** Worst-case off-market floor: min-out at lo price >= 97% of in at hi price. */
export const BNB_SWAP_MIN_MARKET_RATIO = 0.97;
/** Fixed signer gas limits (unused refunds; cap math uses these exact limits). */
export const BNB_SWAP_APPROVE_GAS_LIMIT = 60_000n;
export const BNB_SWAP_GAS_LIMIT = 250_000n;
export const BNB_SWAP_FEE_GAS_LIMIT_COIN = BEP20_GAS_LIMIT; // 100k coin transfer
export const BNB_SWAP_FEE_GAS_LIMIT_BNB = BNB_GAS_LIMIT; // 21k plain BNB
/** Deadline must sit inside this window at sign time (buffer before broadcast). */
export const BNB_SWAP_DEADLINE_MIN_BUFFER_MS = 30_000;
/** Extra headroom demanded at swipe time when an exact-amount
 *  approval must land first (its poll + post-approve simulation can
 *  take most of a minute; ETH lane precedent, review M3). */
export const BNB_SWAP_APPROVE_DEADLINE_BUFFER_MS = 105_000;
export const BNB_SWAP_DEADLINE_MAX_MS = 600_000;

const PRICE_MAX_AGE_MS = 120_000;
const PRICE_MAX_DIVERGENCE = 0.03;

export type BnbSwapDirection = "bnb-to-coin" | "coin-to-bnb";

export type BnbSwapIntent = {
  assetId: Bep20SendAssetId;
  direction: BnbSwapDirection;
  /** Exact input units (wei for BNB-in, coin units for coin-in). */
  amountInUnits: bigint;
  /** QuoterV2 output the review showed; min-out derives from it exactly. */
  quotedOutUnits: bigint;
  /** floor(quotedOut * 9900 / 10000); anything else refuses in the signer. */
  minOutUnits: bigint;
  slippageBps: number;
  /** Unix seconds, inside the signed multicall bytes. */
  deadlineSec: number;
  expiresAtMs: number;
};

/** 0.85% of input, rounded up so a tiny swap never rounds the fee to zero. */
export function bnbSwapFeeUnits(amountInUnits: bigint): bigint {
  if (amountInUnits <= 0n) return 0n;
  return (amountInUnits * BigInt(BNB_SWAP_FEE_BPS) + 9_999n) / 10_000n;
}

/** The one legal min-out for a quote at exactly 1% slippage. */
export function bnbSwapMinOut(quotedOutUnits: bigint): bigint {
  return (quotedOutUnits * BigInt(10_000 - BNB_SWAP_SLIPPAGE_BPS)) / 10_000n;
}

type FreshPair = { hi: number; lo: number };

function freshPair(a: PriceQuote | null, b: PriceQuote | null, nowMs: number, label: string): SendResult<FreshPair> {
  if (!a || !b) return refuse("unpriced", `No fresh price for ${label}, so the beta cap can't be checked. Swapping is paused.`);
  if (!Number.isFinite(nowMs)) return refuse("stale-price", "Price time can't be checked, so swapping is paused.");
  for (const q of [a, b]) {
    if (!Number.isFinite(q.atMs)) return refuse("stale-price", "Price time can't be checked, so swapping is paused.");
    if (!Number.isFinite(q.solPerUnit) || q.solPerUnit <= 0)
      return refuse("unpriced", `Price for ${label} isn't usable, so the beta cap can't be checked.`);
    if (nowMs - q.atMs > PRICE_MAX_AGE_MS || q.atMs > nowMs + 30_000)
      return refuse("stale-price", "Price is stale. Refresh and review again before swapping.");
  }
  const hi = Math.max(a.solPerUnit, b.solPerUnit);
  const lo = Math.min(a.solPerUnit, b.solPerUnit);
  if ((hi - lo) / lo > PRICE_MAX_DIVERGENCE)
    return refuse("price-divergence", "Price sources disagree, so the beta cap can't be checked safely.");
  return { ok: true, value: { hi, lo } };
}

const unitsToNumber = (units: bigint): number =>
  Number(units / 10n ** 18n) + Number(units % 10n ** 18n) / 1e18;

export type BnbSwapPlan = {
  asset: Bep20SendAsset;
  pool: BnbSwapPool;
  direction: BnbSwapDirection;
  amountInUnits: bigint;
  quotedOutUnits: bigint;
  minOutUnits: bigint;
  /** 0.85% fee leg amount, in the input asset's units. */
  feeUnits: bigint;
  feeDestination: string;
  /** Exact-amount approval needed (coin-in only; 0n for BNB-in). */
  approveUnits: bigint;
  approveGasLimit: bigint;
  swapGasLimit: bigint;
  feeGasLimit: bigint;
  /** Every leg's gas maximum summed (approve + swap + fee), in wei. */
  gasMaxWei: bigint;
  /** Input + fee + gas valued at high prices, in SOL. Cap is 1. */
  valueSol: number;
  capSharePct: number;
  /** Review market line: input at hi price, min-out at lo price, worst-case ratio. */
  inValueSolHi: number;
  minOutValueSolLo: number;
  marketRatio: number;
};

/**
 * Signer cap/fee/guard check on the exact intent. Both price legs
 * fresh two-source; unit caps on both legs; value cap on input +
 * fee + all gas maximums at high prices; worst-case ratio guard on
 * min-out at low output price vs input at high input price.
 */
export function checkBnbSwap(input: {
  intent: BnbSwapIntent;
  from: string;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  tokenPrices: readonly [PriceQuote | null, PriceQuote | null];
  bnbPrices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<BnbSwapPlan> {
  const { intent } = input;
  const asset = bep20SendAsset(intent.assetId);
  const pool = bnbSwapPool(intent.assetId);
  if (!asset || !pool)
    return refuse("unsupported", "Only the pinned BNB Chain coins (USDT, USDC, ASTER, CAKE, TWT) can be swapped here. Nothing was sent.");
  if (intent.direction !== "bnb-to-coin" && intent.direction !== "coin-to-bnb")
    return refuse("unsupported", "That swap direction isn't offered here. Nothing was sent.");
  const from = validateBnbDestination(input.from);
  if (!from.ok) return from;
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(intent.expiresAtMs) ||
      intent.expiresAtMs <= input.nowMs || intent.expiresAtMs > input.nowMs + BNB_SWAP_DEADLINE_MAX_MS)
    return refuse("expired", "This swap review expired. Review again before swapping. Nothing was sent.");
  if (!Number.isSafeInteger(intent.deadlineSec) ||
      intent.deadlineSec * 1000 <= input.nowMs + BNB_SWAP_DEADLINE_MIN_BUFFER_MS ||
      intent.deadlineSec * 1000 > input.nowMs + BNB_SWAP_DEADLINE_MAX_MS)
    return refuse("expired", "This swap deadline is too close or too far. Review again before swapping. Nothing was sent.");
  if (intent.slippageBps !== BNB_SWAP_SLIPPAGE_BPS)
    return refuse("unsupported", "Slippage must be exactly 1% in this beta. Nothing was sent.");
  if (intent.amountInUnits <= 0n) return refuse("over-cap", "Enter an amount above zero.");
  if (intent.quotedOutUnits <= 0n || intent.minOutUnits <= 0n)
    return refuse("unsupported", "That quote isn't usable, so swapping is paused. Nothing was sent.");
  if (intent.minOutUnits !== bnbSwapMinOut(intent.quotedOutUnits))
    return refuse("unsupported", "Minimum received doesn't match the reviewed quote at 1% slippage. Nothing was sent.");
  // BSC fee model: base fee pinned 0, priority == maxFee is the whole price.
  if (input.maxFeePerGas <= 0n || input.maxPriorityFeePerGas !== input.maxFeePerGas ||
      input.maxPriorityFeePerGas < BNB_PRIORITY_FEE_FLOOR)
    return refuse("unsupported", "Gas price is invalid for BNB Chain. Nothing was sent.");
  if (input.maxFeePerGas > BNB_MAX_FEE_PER_GAS_CEILING || input.maxPriorityFeePerGas > BNB_MAX_PRIORITY_FEE_CEILING)
    return refuse("over-cap", "Network gas is above the beta ceiling right now. Nothing was sent.");

  const buy = intent.direction === "bnb-to-coin";
  const coinLegUnits = buy ? intent.quotedOutUnits : intent.amountInUnits;
  const bnbLegWei = buy ? intent.amountInUnits : intent.quotedOutUnits;
  const capLabel = String(asset.capUnits / 10n ** 18n);
  if (coinLegUnits > asset.capUnits)
    return refuse("over-cap", `Beta cap: up to ${capLabel} ${asset.symbol} per swap. Nothing was sent.`);
  if (bnbLegWei > BNB_SWAP_BNB_CAP_WEI)
    return refuse("over-cap", "Beta cap: up to 0.2 BNB per swap. Nothing was sent.");

  const tokenPrice = freshPair(input.tokenPrices[0], input.tokenPrices[1], input.nowMs, `${asset.symbol} on BNB Chain`);
  if (!tokenPrice.ok) return tokenPrice;
  const bnbPrice = freshPair(input.bnbPrices[0], input.bnbPrices[1], input.nowMs, "BNB");
  if (!bnbPrice.ok) return bnbPrice;
  const inPrice = buy ? bnbPrice.value : tokenPrice.value;
  const outPrice = buy ? tokenPrice.value : bnbPrice.value;

  const feeUnits = bnbSwapFeeUnits(intent.amountInUnits);
  const approveUnits = buy ? 0n : intent.amountInUnits;
  const approveGasLimit = buy ? 0n : BNB_SWAP_APPROVE_GAS_LIMIT;
  const feeGasLimit = buy ? BNB_SWAP_FEE_GAS_LIMIT_BNB : BNB_SWAP_FEE_GAS_LIMIT_COIN;
  const gasMaxWei = (approveGasLimit + BNB_SWAP_GAS_LIMIT + feeGasLimit) * input.maxFeePerGas;

  const inValueSolHi = unitsToNumber(intent.amountInUnits) * inPrice.hi;
  const feeValueSolHi = unitsToNumber(feeUnits) * inPrice.hi;
  const gasValueSolHi = unitsToNumber(gasMaxWei) * bnbPrice.value.hi;
  const valueSol = inValueSolHi + feeValueSolHi + gasValueSolHi;
  if (!Number.isFinite(valueSol) || valueSol > BNB_SWAP_VALUE_CAP_SOL)
    return refuse("over-cap", "Beta cap: up to 1 SOL of value per swap, including the 0.85% fee and gas maximums. Nothing was sent.");

  // Worst-case off-market guard (M2): min-out at LOW output price vs
  // input at HIGH input price. Hi/hi valuation is never used here.
  const minOutValueSolLo = unitsToNumber(intent.minOutUnits) * outPrice.lo;
  const marketRatio = inValueSolHi > 0 ? minOutValueSolLo / inValueSolHi : 0;
  if (!Number.isFinite(marketRatio) || marketRatio < BNB_SWAP_MIN_MARKET_RATIO)
    return refuse("unsupported", "That pool quote is too far from market price, so swapping is paused. Nothing was sent.");

  const unitShare = Math.max(
    Number((coinLegUnits * 10_000n) / asset.capUnits) / 100,
    Number((bnbLegWei * 10_000n) / BNB_SWAP_BNB_CAP_WEI) / 100,
  );
  return {
    ok: true,
    value: {
      asset, pool, direction: intent.direction,
      amountInUnits: intent.amountInUnits, quotedOutUnits: intent.quotedOutUnits,
      minOutUnits: intent.minOutUnits, feeUnits, feeDestination: BNB_SWAP_FEE_WALLET,
      approveUnits, approveGasLimit, swapGasLimit: BNB_SWAP_GAS_LIMIT, feeGasLimit,
      gasMaxWei, valueSol,
      capSharePct: Math.min(100, Math.max(valueSol * 100, unitShare)),
      inValueSolHi, minOutValueSolLo, marketRatio,
    },
  };
}

/* ---------------- calldata builders (signer-built, exact shape) ---------------- */

const pad32 = (hexBody: string): string => hexBody.toLowerCase().padStart(64, "0");
const word = (n: bigint): string => pad32(n.toString(16));
const addrWord = (a: string): string => pad32(a.slice(2));

export const BNB_SWAP_SELECTORS = {
  exactInputSingle: "0x04e45aaf",
  multicallDeadline: "0x5ae401dc",
  refundEth: "0x12210e8a",
  unwrapWeth9: "0x49404b7c",
  approve: "0x095ea7b3",
  allowance: "0xdd62ed3e",
  quoteExactInputSingle: "0xc6a5026a",
  getPool: "0x1698ee82",
  poolToken0: "0x0dfe1681",
  poolToken1: "0xd21220a7",
  poolFee: "0xddca3f43",
} as const;

/** approve(SmartRouter, exactAmount) — never unlimited, never another spender. */
export function bnbSwapApproveCalldata(amountUnits: bigint): Uint8Array {
  if (amountUnits <= 0n) throw new Error("Approval amount must be above zero. Nothing was sent.");
  return hexBytes(`${BNB_SWAP_SELECTORS.approve}${addrWord(PANCAKE_SMART_ROUTER)}${word(amountUnits)}`);
}

export function bnbSwapAllowanceCalldata(owner: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error("That isn't a valid BNB Chain address. Nothing was sent.");
  return `${BNB_SWAP_SELECTORS.allowance}${addrWord(owner)}${addrWord(PANCAKE_SMART_ROUTER)}`;
}

/** QuoterV2 quoteExactInputSingle((tokenIn, tokenOut, amountIn, fee, 0)). */
export function bnbSwapQuoteCalldata(intent: Pick<BnbSwapIntent, "assetId" | "direction" | "amountInUnits">): string {
  const asset = bep20SendAsset(intent.assetId);
  const pool = bnbSwapPool(intent.assetId);
  if (!asset || !pool) throw new Error("Only the pinned BNB Chain coins can be swapped here. Nothing was sent.");
  const buy = intent.direction === "bnb-to-coin";
  const tokenIn = buy ? WBNB_CONTRACT : asset.contract;
  const tokenOut = buy ? asset.contract : WBNB_CONTRACT;
  return `${BNB_SWAP_SELECTORS.quoteExactInputSingle}${addrWord(tokenIn)}${addrWord(tokenOut)}${word(intent.amountInUnits)}${word(BigInt(pool.feeTier))}${word(0n)}`;
}

/** Parse QuoterV2 reply: first word is amountOut; null on junk/zero. */
export function parseBnbSwapQuote(result: unknown): bigint | null {
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]+$/.test(result) || result.length < 66) return null;
  try {
    const out = BigInt(`0x${result.slice(2, 66)}`);
    return out > 0n ? out : null;
  } catch { return null; }
}

export function bnbSwapGetPoolCalldata(assetId: Bep20SendAssetId): string {
  const asset = bep20SendAsset(assetId);
  const pool = bnbSwapPool(assetId);
  if (!asset || !pool) throw new Error("Only the pinned BNB Chain coins can be swapped here. Nothing was sent.");
  return `${BNB_SWAP_SELECTORS.getPool}${addrWord(WBNB_CONTRACT)}${addrWord(asset.contract)}${word(BigInt(pool.feeTier))}`;
}

function exactInputSingleCalldata(plan: BnbSwapPlan, from: string): Uint8Array {
  const buy = plan.direction === "bnb-to-coin";
  const tokenIn = buy ? WBNB_CONTRACT : plan.asset.contract;
  const tokenOut = buy ? plan.asset.contract : WBNB_CONTRACT;
  // Buy: output goes straight to this wallet. Sell: WBNB lands in the
  // router and unwrapWETH9 in the same multicall pays this wallet.
  const recipient = buy ? from : PANCAKE_SMART_ROUTER;
  return hexBytes(
    `${BNB_SWAP_SELECTORS.exactInputSingle}${addrWord(tokenIn)}${addrWord(tokenOut)}${word(BigInt(plan.pool.feeTier))}` +
    `${addrWord(recipient)}${word(plan.amountInUnits)}${word(plan.minOutUnits)}${word(0n)}`,
  );
}

function multicallCalldata(deadlineSec: number, calls: Uint8Array[]): Uint8Array {
  const head = `${BNB_SWAP_SELECTORS.multicallDeadline}${word(BigInt(deadlineSec))}${word(64n)}${word(BigInt(calls.length))}`;
  let offset = calls.length * 32;
  const offsets: string[] = [];
  const bodies: string[] = [];
  for (const call of calls) {
    offsets.push(word(BigInt(offset)));
    const padded = Math.ceil(call.length / 32) * 32;
    bodies.push(word(BigInt(call.length)) + bytesHex(call).slice(2).padEnd(padded * 2, "0"));
    offset += 32 + padded;
  }
  return hexBytes(head + offsets.join("") + bodies.join(""));
}

/**
 * The one legal swap calldata: multicall(deadline, [exactInputSingle,
 * refundETH]) for BNB-in (value == amountIn exactly, refund sweeps any
 * router remainder back in the same tx) and multicall(deadline,
 * [exactInputSingle(recipient=router), unwrapWETH9(minOut, self)])
 * for coin-in. Min-out, deadline, pool fee tier and recipient are all
 * inside these signed bytes; no other call can ride along.
 */
export function bnbSwapCalldata(plan: BnbSwapPlan, from: string, deadlineSec: number): Uint8Array {
  const swap = exactInputSingleCalldata(plan, from);
  const second = plan.direction === "bnb-to-coin"
    ? hexBytes(BNB_SWAP_SELECTORS.refundEth)
    : hexBytes(`${BNB_SWAP_SELECTORS.unwrapWeth9}${word(plan.minOutUnits)}${addrWord(from)}`);
  return multicallCalldata(deadlineSec, [swap, second]);
}

/* ---------------- strict calldata parser (relay + eth_call guards) ---------------- */

export type ParsedBnbSwapCalldata = {
  assetId: Bep20SendAssetId;
  direction: BnbSwapDirection;
  amountInUnits: bigint;
  minOutUnits: bigint;
  deadlineSec: number;
  recipient: string;
};

function readWord(data: Uint8Array, byteOffset: number): bigint | null {
  if (byteOffset < 0 || byteOffset + 32 > data.length) return null;
  let v = 0n;
  for (const b of data.subarray(byteOffset, byteOffset + 32)) v = v * 256n + BigInt(b);
  return v;
}
function readAddr(data: Uint8Array, byteOffset: number): string | null {
  if (byteOffset < 0 || byteOffset + 32 > data.length) return null;
  if (data.subarray(byteOffset, byteOffset + 12).some((b) => b !== 0)) return null;
  return bytesHex(data.subarray(byteOffset + 12, byteOffset + 32));
}

/**
 * Parse ONLY the exact two-call multicall shape the signer builds,
 * against the pins: pinned router pair/fee tier, recipient rules,
 * min-out/deadline bounds, unit caps on both legs. Anything else —
 * extra call, third leg, permit, sweep, copycat contract, wrong fee
 * tier, sqrt limit, oversize amount — returns null.
 */
export function parseBnbSwapCalldata(data: Uint8Array, nowMs: number): ParsedBnbSwapCalldata | null {
  try {
    if (data.length < 4 + 32 * 3) return null;
    if (bytesHex(data.subarray(0, 4)) !== BNB_SWAP_SELECTORS.multicallDeadline) return null;
    const deadline = readWord(data, 4);
    const arrayOffset = readWord(data, 36);
    if (deadline === null || arrayOffset !== 64n) return null;
    if (deadline * 1000n <= BigInt(Math.floor(nowMs)) - 60_000n ||
        deadline * 1000n > BigInt(Math.floor(nowMs)) + BigInt(BNB_SWAP_DEADLINE_MAX_MS)) return null;
    const count = readWord(data, 68);
    if (count !== 2n) return null;
    const calls: Uint8Array[] = [];
    for (let i = 0; i < 2; i++) {
      const rel = readWord(data, 100 + i * 32);
      if (rel === null) return null;
      // ABI bytes[] offsets are relative to the offsets block start.
      const at = 100 + Number(rel);
      const len = readWord(data, at);
      if (len === null || len === 0n || len > 1024n) return null;
      const start = at + 32;
      const end = start + Number(len);
      if (end > data.length) return null;
      // Padding after each call must be zero, and calls tile exactly.
      const paddedEnd = start + Math.ceil(Number(len) / 32) * 32;
      if (paddedEnd > data.length) return null;
      if (data.subarray(end, paddedEnd).some((b) => b !== 0)) return null;
      calls.push(data.subarray(start, end));
      if (i === 1 && paddedEnd !== data.length) return null;
    }
    const [swap, second] = calls as [Uint8Array, Uint8Array];
    if (swap.length !== 4 + 32 * 7) return null;
    if (bytesHex(swap.subarray(0, 4)) !== BNB_SWAP_SELECTORS.exactInputSingle) return null;
    const tokenIn = readAddr(swap, 4);
    const tokenOut = readAddr(swap, 36);
    const feeTier = readWord(swap, 68);
    const recipient = readAddr(swap, 100);
    const amountIn = readWord(swap, 132);
    const minOut = readWord(swap, 164);
    const sqrtLimit = readWord(swap, 196);
    if (!tokenIn || !tokenOut || feeTier === null || !recipient || amountIn === null || minOut === null || sqrtLimit !== 0n)
      return null;
    if (amountIn <= 0n || minOut <= 0n) return null;
    const buy = tokenIn.toLowerCase() === WBNB_CONTRACT.toLowerCase();
    const coinContract = buy ? tokenOut : tokenIn;
    const other = buy ? tokenIn : tokenOut;
    if (other.toLowerCase() !== WBNB_CONTRACT.toLowerCase()) return null;
    const asset = bep20AssetByContract(coinContract);
    if (!asset) return null;
    const pool = bnbSwapPool(asset.id);
    if (!pool || feeTier !== BigInt(pool.feeTier)) return null;
    const coinLeg = buy ? minOut : amountIn;
    const bnbLeg = buy ? amountIn : minOut;
    if (coinLeg > asset.capUnits || bnbLeg > BNB_SWAP_BNB_CAP_WEI) return null;
    if (buy) {
      if (second.length !== 4 || bytesHex(second) !== BNB_SWAP_SELECTORS.refundEth) return null;
      if (!validateBnbDestination(recipient).ok) return null;
      if (recipient.toLowerCase() === PANCAKE_SMART_ROUTER.toLowerCase()) return null;
    } else {
      if (recipient.toLowerCase() !== PANCAKE_SMART_ROUTER.toLowerCase()) return null;
      if (second.length !== 4 + 32 * 2) return null;
      if (bytesHex(second.subarray(0, 4)) !== BNB_SWAP_SELECTORS.unwrapWeth9) return null;
      const unwrapMin = readWord(second, 4);
      const unwrapTo = readAddr(second, 36);
      if (unwrapMin !== minOut || !unwrapTo || !validateBnbDestination(unwrapTo).ok) return null;
      return {
        assetId: asset.id, direction: "coin-to-bnb", amountInUnits: amountIn,
        minOutUnits: minOut, deadlineSec: Number(deadline), recipient: unwrapTo,
      };
    }
    return {
      assetId: asset.id, direction: "bnb-to-coin", amountInUnits: amountIn,
      minOutUnits: minOut, deadlineSec: Number(deadline), recipient,
    };
  } catch { return null; }
}

/** Parse ONLY approve(SmartRouter, amount<=cap) to a pinned coin. */
export function parseBnbSwapApproveCalldata(
  to: string, data: Uint8Array,
): { assetId: Bep20SendAssetId; amountUnits: bigint } | null {
  const asset = bep20AssetByContract(to);
  if (!asset || to !== asset.contract) return null;
  if (data.length !== 68) return null;
  if (bytesHex(data.subarray(0, 4)) !== BNB_SWAP_SELECTORS.approve) return null;
  const spender = readAddr(data, 4);
  const amount = readWord(data, 36);
  if (!spender || spender.toLowerCase() !== PANCAKE_SMART_ROUTER.toLowerCase()) return null;
  if (amount === null || amount <= 0n || amount > asset.capUnits) return null;
  return { assetId: asset.id, amountUnits: amount };
}

/* ---------------- raw tx decode-checks + relay guards ---------------- */

function checkLegRawTx(raw: Uint8Array, expected: EthTxFields, what: string): void {
  const d = decodeType2(raw);
  if (d.chainId !== BigInt(BNB_CHAIN_ID)) throw new Error("Wrong BNB Chain chain. Nothing was sent.");
  if (d.nonce !== expected.nonce) throw new Error("Nonce changed since review. Nothing was sent.");
  if (d.priority !== expected.maxPriorityFeePerGas || d.maxFee !== expected.maxFeePerGas)
    throw new Error("Fee changed since review. Nothing was sent.");
  if (d.gas !== expected.gasLimit) throw new Error(`Gas limit isn't the reviewed ${expected.gasLimit}. Nothing was sent.`);
  if (d.to !== expected.to.toLowerCase()) throw new Error(`${what} destination changed since review. Nothing was sent.`);
  if (d.value !== expected.value) throw new Error(`${what} amount changed since review. Nothing was sent.`);
  if (d.data.length !== expected.data.length || d.data.some((b, i) => b !== expected.data[i]))
    throw new Error(`${what} data changed since review. Nothing was sent.`);
  if (d.accessListLength !== 0) throw new Error(`${what} carries no access list. Nothing was sent.`);
  checkSignatureRange(d);
}

/** Decode-check one signed swap leg against the exact reviewed fields. */
export function checkBnbSwapRawTx(raw: Uint8Array, expected: EthTxFields): void {
  checkLegRawTx(raw, expected, "Swap");
}
export function checkBnbSwapApproveRawTx(raw: Uint8Array, expected: EthTxFields): void {
  checkLegRawTx(raw, expected, "Approval");
}
export function checkBnbSwapFeeRawTx(raw: Uint8Array, expected: EthTxFields): void {
  checkLegRawTx(raw, expected, "Fee");
}

function parseLegRawTx(rawHex: string): ReturnType<typeof decodeType2> | null {
  try {
    if (!/^0x02[0-9a-fA-F]+$/.test(rawHex) || rawHex.length % 2) return null;
    const d = decodeType2(hexBytes(rawHex));
    if (d.chainId !== BigInt(BNB_CHAIN_ID) || d.accessListLength !== 0) return null;
    if (d.maxFee <= 0n || d.maxFee > BNB_MAX_FEE_PER_GAS_CEILING) return null;
    if (d.priority !== d.maxFee || d.priority < BNB_PRIORITY_FEE_FLOOR) return null;
    checkSignatureRange(d);
    return d;
  } catch { return null; }
}

/**
 * Server relay guard: only the exact pinned-router swap shape may
 * broadcast — chainId 56, to SmartRouter, fixed gas, value ==
 * amountIn (buy) or 0 (sell), strict two-call calldata in caps.
 */
export function parseBnbSwapRawTx(rawHex: string, nowMs = Date.now()): ParsedBnbSwapCalldata | null {
  const d = parseLegRawTx(rawHex);
  if (!d) return null;
  if (d.to !== PANCAKE_SMART_ROUTER.toLowerCase() || d.gas !== BNB_SWAP_GAS_LIMIT) return null;
  const parsed = parseBnbSwapCalldata(d.data, nowMs);
  if (!parsed) return null;
  const wantValue = parsed.direction === "bnb-to-coin" ? parsed.amountInUnits : 0n;
  if (d.value !== wantValue) return null;
  return parsed;
}

/** Server relay guard: only exact-amount SmartRouter approvals in cap. */
export function parseBnbSwapApproveRawTx(rawHex: string): { assetId: Bep20SendAssetId; amountUnits: bigint } | null {
  const d = parseLegRawTx(rawHex);
  if (!d || d.value !== 0n || d.gas !== BNB_SWAP_APPROVE_GAS_LIMIT) return null;
  const asset = bep20AssetByContract(d.to);
  if (!asset) return null;
  return parseBnbSwapApproveCalldata(asset.contract, d.data);
}

/**
 * Server eth_call guard for swap reads/simulations. Allowlist:
 * QuoterV2 exact pinned pair, factory getPool for the pinned pool,
 * pool token0/token1/fee bare reads, coin allowance(owner, router),
 * and the exact swap multicall simulated from the sender with the
 * exact value. Everything else refuses before an endpoint.
 */
export function bnbSwapEthCallOk(call: unknown, nowMs = Date.now()): boolean {
  if (!call || typeof call !== "object" || Array.isArray(call)) return false;
  const c = call as Record<string, unknown>;
  const keys = Object.keys(c).sort().join(",");
  if (typeof c.to !== "string" || typeof c.data !== "string") return false;
  if (!/^0x[0-9a-f]+$/.test(c.data)) return false;
  let data: Uint8Array;
  try { data = hexBytes(c.data); } catch { return false; }
  if (keys === "data,to") {
    if (c.to === PANCAKE_QUOTER_V2) {
      if (data.length !== 4 + 32 * 5) return false;
      if (bytesHex(data.subarray(0, 4)) !== BNB_SWAP_SELECTORS.quoteExactInputSingle) return false;
      const tokenIn = readAddr(data, 4);
      const tokenOut = readAddr(data, 36);
      const amountIn = readWord(data, 68);
      const feeTier = readWord(data, 100);
      const sqrt = readWord(data, 132);
      if (!tokenIn || !tokenOut || amountIn === null || feeTier === null || sqrt !== 0n) return false;
      const buy = tokenIn.toLowerCase() === WBNB_CONTRACT.toLowerCase();
      const coin = buy ? tokenOut : tokenIn;
      const other = buy ? tokenIn : tokenOut;
      if (other.toLowerCase() !== WBNB_CONTRACT.toLowerCase()) return false;
      const asset = bep20AssetByContract(coin);
      if (!asset) return false;
      const pool = bnbSwapPool(asset.id);
      if (!pool || feeTier !== BigInt(pool.feeTier)) return false;
      if (amountIn <= 0n) return false;
      return buy ? amountIn <= BNB_SWAP_BNB_CAP_WEI : amountIn <= asset.capUnits;
    }
    if (c.to === PANCAKE_V3_FACTORY) {
      return BNB_SWAP_POOLS.some((p) => c.data === bnbSwapGetPoolCalldata(p.assetId));
    }
    const pool = BNB_SWAP_POOLS.find((p) => p.pool === c.to);
    if (pool) {
      return c.data === BNB_SWAP_SELECTORS.poolToken0 ||
        c.data === BNB_SWAP_SELECTORS.poolToken1 ||
        c.data === BNB_SWAP_SELECTORS.poolFee;
    }
    const asset = bep20AssetByContract(c.to);
    if (asset && c.to === asset.contract) {
      if (data.length !== 68) return false;
      if (bytesHex(data.subarray(0, 4)) !== BNB_SWAP_SELECTORS.allowance) return false;
      const owner = readAddr(data, 4);
      const spender = readAddr(data, 36);
      return Boolean(owner && spender &&
        spender.toLowerCase() === PANCAKE_SMART_ROUTER.toLowerCase() &&
        validateBnbDestination(owner).ok);
    }
    return false;
  }
  if (keys === "data,from,to,value") {
    if (c.to !== PANCAKE_SMART_ROUTER) return false;
    if (typeof c.from !== "string" || !validateBnbDestination(c.from).ok) return false;
    if (typeof c.value !== "string" || !/^0x[0-9a-f]+$/.test(c.value)) return false;
    const parsed = parseBnbSwapCalldata(data, nowMs);
    if (!parsed) return false;
    if (parsed.recipient.toLowerCase() !== c.from.toLowerCase()) return false;
    const wantValue = parsed.direction === "bnb-to-coin" ? parsed.amountInUnits : 0n;
    try { return BigInt(c.value) === wantValue; } catch { return false; }
  }
  return false;
}

/* ---------------- persisted fee-leg lock record (M1 resume) ---------------- */

/**
 * Public signed fee bytes persisted in the BNB send lock BEFORE the
 * swap broadcast. Signed bytes are public chain data (no key
 * material); anyone holding them can only broadcast that exact fee
 * transfer to the pinned fee wallet. Resume rebroadcasts the same
 * bytes — same nonce, so it can land at most once.
 */
export type BnbSwapLockRecord = {
  v: 1;
  intentId: string;
  from: string;
  assetId: Bep20SendAssetId;
  direction: BnbSwapDirection;
  approveRawTx: string | null;
  approveHash: string | null;
  swapRawTx: string;
  swapHash: string;
  swapNonce: string;
  deadlineSec: number;
  feeRawTx: string;
  feeHash: string;
  feeNonce: string;
  createdAtMs: number;
};

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export function parseBnbSwapLockRecord(raw: string | null): BnbSwapLockRecord | null | "corrupt" {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p.v !== 1 || typeof p.intentId !== "string" || !p.intentId) return "corrupt";
    if (typeof p.from !== "string" || !validateBnbDestination(p.from).ok) return "corrupt";
    if (!bep20SendAsset(p.assetId)) return "corrupt";
    if (p.direction !== "bnb-to-coin" && p.direction !== "coin-to-bnb") return "corrupt";
    if (typeof p.swapHash !== "string" || !HASH_RE.test(p.swapHash)) return "corrupt";
    if (typeof p.swapRawTx !== "string" || !/^0x02[0-9a-fA-F]+$/.test(p.swapRawTx) || p.swapRawTx.length > 2 + 2 * 1024)
      return "corrupt";
    if (typeof p.swapNonce !== "string" || !/^\d+$/.test(p.swapNonce)) return "corrupt";
    if (typeof p.deadlineSec !== "number" || !Number.isSafeInteger(p.deadlineSec)) return "corrupt";
    if (typeof p.createdAtMs !== "number" || !Number.isFinite(p.createdAtMs)) return "corrupt";
    // Hash fields must be the keccak of the stored bytes and nonce
    // fields must match the decoded legs: resume/recovery decisions
    // (deadline + nonce proof, fee-nonce-consumed) trust these, so a
    // tampered record reads corrupt instead of driving broadcasts.
    const hashOf = (raw: string) => bytesHex(keccak_256(hexBytes(raw))).toLowerCase();
    if (hashOf(p.swapRawTx) !== p.swapHash.toLowerCase()) return "corrupt";
    const swapDecoded = decodeType2(hexBytes(p.swapRawTx));
    if (swapDecoded.nonce !== BigInt(p.swapNonce)) return "corrupt";
    // Swap bytes must still parse as the pinned shape for this coin
    // and direction, judged at record creation time (deadline window).
    const swapParsed = parseBnbSwapRawTx(p.swapRawTx, p.createdAtMs);
    if (!swapParsed || swapParsed.assetId !== p.assetId || swapParsed.direction !== p.direction) return "corrupt";
    if (swapParsed.deadlineSec !== p.deadlineSec) return "corrupt";
    if (swapParsed.recipient.toLowerCase() !== (p.from as string).toLowerCase()) return "corrupt";
    // Approve leg: buys never carry one; sells carry one only when
    // the allowance was short at sign time (skip-approve, review
    // M3), exact-amount for this swap at swapNonce - 1.
    if (p.approveRawTx === null && p.approveHash === null) {
      // No approval leg: legal for buys and allowance-covered sells.
    } else if (p.direction === "coin-to-bnb" &&
        typeof p.approveRawTx === "string" && /^0x02[0-9a-fA-F]+$/.test(p.approveRawTx) &&
        typeof p.approveHash === "string" && HASH_RE.test(p.approveHash)) {
      if (hashOf(p.approveRawTx) !== p.approveHash.toLowerCase()) return "corrupt";
      const approve = parseBnbSwapApproveRawTx(p.approveRawTx);
      if (!approve || approve.assetId !== p.assetId) return "corrupt";
      if (approve.amountUnits !== swapParsed.amountInUnits) return "corrupt";
      if (decodeType2(hexBytes(p.approveRawTx)).nonce !== BigInt(p.swapNonce) - 1n) return "corrupt";
    } else return "corrupt";
    if (typeof p.feeHash !== "string" || !HASH_RE.test(p.feeHash)) return "corrupt";
    if (typeof p.feeRawTx !== "string" || !/^0x02[0-9a-fA-F]+$/.test(p.feeRawTx) || p.feeRawTx.length > 2 + 2 * 512)
      return "corrupt";
    if (typeof p.feeNonce !== "string" || !/^\d+$/.test(p.feeNonce)) return "corrupt";
    if (BigInt(p.feeNonce) !== BigInt(p.swapNonce) + 1n) return "corrupt";
    if (hashOf(p.feeRawTx) !== p.feeHash.toLowerCase()) return "corrupt";
    // The persisted fee bytes must still decode as the exact 0.85%
    // fee leg for this swap to the pinned wallet — a tampered
    // record never broadcasts.
    const d = decodeType2(hexBytes(p.feeRawTx));
    if (d.chainId !== BigInt(BNB_CHAIN_ID) || d.nonce !== BigInt(p.feeNonce)) return "corrupt";
    const wantFeeUnits = bnbSwapFeeUnits(swapParsed.amountInUnits);
    if (p.direction === "bnb-to-coin") {
      if (d.to !== BNB_SWAP_FEE_WALLET.toLowerCase() || d.data.length !== 0 || d.gas !== BNB_SWAP_FEE_GAS_LIMIT_BNB)
        return "corrupt";
      if (d.value !== wantFeeUnits) return "corrupt";
    } else {
      const asset = bep20SendAsset(p.assetId)!;
      if (d.to !== asset.contract.toLowerCase() || d.value !== 0n || d.gas !== BNB_SWAP_FEE_GAS_LIMIT_COIN)
        return "corrupt";
      if (d.data.length !== 68 || bytesHex(d.data.subarray(0, 4)) !== "0xa9059cbb") return "corrupt";
      const dest = readAddr(d.data, 4);
      const amount = readWord(d.data, 36);
      if (!dest || dest.toLowerCase() !== BNB_SWAP_FEE_WALLET.toLowerCase()) return "corrupt";
      if (amount !== wantFeeUnits) return "corrupt";
    }
    return p as unknown as BnbSwapLockRecord;
  } catch { return "corrupt"; }
}

export type BnbSwapFeeResumeDecision =
  | "broadcast-fee" // swap succeeded, fee not landed, nonce still ours
  | "done" // fee receipt 0x1 on both endpoints
  | "wait" // outcome not proven yet; lock stays
  | "release-swap-failed" // swap 0x0 both endpoints; fee never broadcast
  | "manual"; // fee nonce consumed by another tx / fee failed; lock stays for recovery

/**
 * Pure resume rule. Receipts count only when both endpoints agree
 * (caller proves that); "unknown" never broadcasts or releases.
 */
export function bnbSwapFeeResumeDecision(input: {
  swapStatus: "success" | "failed" | "pending" | "unknown";
  feeStatus: "success" | "failed" | "pending" | "absent" | "unknown";
  /** Both endpoints: latest nonce strictly past the fee nonce + fee receipt absent. */
  feeNonceConsumed: boolean;
}): BnbSwapFeeResumeDecision {
  if (input.feeStatus === "success") return "done";
  if (input.swapStatus === "failed") return input.feeStatus === "absent" ? "release-swap-failed" : "manual";
  if (input.swapStatus !== "success") return "wait";
  if (input.feeStatus === "failed") return "manual";
  if (input.feeNonceConsumed && input.feeStatus === "absent") return "manual";
  if (input.feeStatus === "absent" || input.feeStatus === "pending") return "broadcast-fee";
  return "wait";
}

/* ---------------- Practice (simulated, caps removed) ---------------- */

/**
 * Practice quote from displayed USD prices only — simulated, no
 * chain read, no broadcast. Caps are removed in Practice (truthful
 * copy in the panel); the 0.85% fee line still shows so the shape
 * matches mainnet.
 */
export function practiceBnbSwapQuote(input: {
  direction: BnbSwapDirection;
  amountInUnits: bigint;
  bnbUsd: number | null;
  coinUsd: number | null;
}): { quotedOutUnits: bigint; minOutUnits: bigint; feeUnits: bigint } | null {
  const { bnbUsd, coinUsd } = input;
  if (input.amountInUnits <= 0n) return null;
  if (!bnbUsd || !coinUsd || !Number.isFinite(bnbUsd) || !Number.isFinite(coinUsd) || bnbUsd <= 0 || coinUsd <= 0)
    return null;
  const rate = input.direction === "bnb-to-coin" ? bnbUsd / coinUsd : coinUsd / bnbUsd;
  const out = unitsToNumber(input.amountInUnits) * rate;
  if (!Number.isFinite(out) || out <= 0) return null;
  const quotedOutUnits = BigInt(Math.floor(out * 1e6)) * 10n ** 12n;
  if (quotedOutUnits <= 0n) return null;
  return {
    quotedOutUnits,
    minOutUnits: bnbSwapMinOut(quotedOutUnits),
    feeUnits: bnbSwapFeeUnits(input.amountInUnits),
  };
}
