// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * PR2 TON jetton plain-send policy (Joe-approved every-ecosystem plan).
 * Pinned registry jettons only: identity is the exact master from the
 * mainnet-core table, never symbol/feed. Dual signer cap, lower wins:
 * per-jetton unit ceiling (mainnet-core) AND 25 GRAM-equivalent value
 * from two fresh price sources (stale/divergent/unpriced refuse).
 * Market 25 GRAM trade rules are separate and unchanged. No SolPortal
 * fee on plain sends. This module is pure; the keystore signer and the
 * execute client both run it on the exact units being signed.
 */
import {
  JETTON_SEND_VALUE_CAP_GRAM, USDT_GAS_NANO, assertJettonSendCap, jettonSendCapUnits,
  TRADABLE_JETTONS, tradableJetton, type TradableJetton, type TradableJettonId,
} from "./mainnet-core.ts";
import { TON_FEE_RESERVE_NANO } from "./ton-send.ts";
import { formatPinnedUnits, parsePinnedAmount, pinnedJetton } from "./ton-jetton-registry.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import {
  buildSendReviewLedger, freshSendPrice, valueOfUnits, sendRefuse,
  type PriceQuote, type SendResult, type SendReviewLedger,
} from "./send-contract.ts";

/** Attached GRAM for every jetton send (same fixed gas as USDT; excess returns). */
export const JETTON_SEND_GAS_NANO = USDT_GAS_NANO;
/** Forward amount: 1 nanoton so the recipient gets the TEP-74 notification/memo. */
export const JETTON_SEND_FORWARD_NANO = 1n;

export type JettonSendAsset = {
  id: TradableJettonId;
  symbol: string;
  name: string;
  master: string;
  decimals: number;
  sendCapUnits: bigint;
  entry: TradableJetton;
};

/** Exact-id door. Symbols, masters, copycats and junk are null (gated). */
export function jettonSendAsset(id: unknown): JettonSendAsset | null {
  const entry = tradableJetton(id);
  const pinned = typeof id === "string" ? pinnedJetton(id) : null;
  const cap = jettonSendCapUnits(id);
  if (!entry || !pinned || pinned.status !== "sendable" || cap === null || cap <= 0n) return null;
  if (tonAddressIdentity(pinned.master) !== tonAddressIdentity(entry.master)) return null;
  return { id: entry.id, symbol: entry.symbol, name: entry.name, master: entry.master, decimals: entry.decimals, sendCapUnits: cap, entry };
}

/** Exact-master door (coin detail / picker identity). Copycat master = null. */
export function jettonSendAssetByMaster(master: unknown): JettonSendAsset | null {
  if (typeof master !== "string") return null;
  const identity = tonAddressIdentity(master);
  if (!identity) return null;
  for (const e of TRADABLE_JETTONS) {
    const asset = jettonSendAsset(e.id);
    if (asset && tonAddressIdentity(asset.master) === identity) return asset;
  }
  return null;
}

export function jettonSendGatedReason(symbol: string): string {
  return `Sending ${symbol} isn't offered — TON jetton sending is pinned registry coins only in this beta, so the cap can be checked. Receive and Market work today.`;
}

/** Decimal string -> units for this jetton's pinned decimals. Zero/junk null. */
export function parseJettonSendAmount(asset: JettonSendAsset, input: unknown): bigint | null {
  return parsePinnedAmount(input, asset.decimals);
}
export function formatJettonSendUnits(asset: JettonSendAsset, units: bigint): string {
  return formatPinnedUnits(units.toString(), asset.decimals);
}

/**
 * Dual cap on exact units. `prices` are GRAM-per-whole-coin quotes from
 * two independent sources; freshSendPrice enforces ≤120s, ≤5%
 * divergence, higher price wins. Value uses the higher price so the
 * 25 GRAM-equivalent cap is never understated.
 */
export function checkJettonSendCap(input: {
  asset: JettonSendAsset;
  amountUnits: bigint;
  prices: readonly [PriceQuote | null, PriceQuote | null];
  nowMs: number;
}): SendResult<{ capSharePct: number; valueGram: number; gramPerUnit: number }> {
  const { asset, amountUnits } = input;
  try {
    assertJettonSendCap(asset.id, amountUnits);
  } catch (e) {
    return sendRefuse("over-cap", e instanceof Error ? e.message : "Beta cap exceeded. Nothing was sent.");
  }
  const price = freshSendPrice(input.prices[0], input.prices[1], input.nowMs);
  if (!price.ok) return price;
  const valueGram = valueOfUnits(amountUnits, asset.decimals, price.value);
  if (!Number.isFinite(valueGram) || valueGram < 0)
    return sendRefuse("unpriced", "This coin's value can't be checked, so sending is paused for it. Nothing was sent.");
  if (valueGram > JETTON_SEND_VALUE_CAP_GRAM)
    return sendRefuse("over-cap", `Beta cap: up to ${JETTON_SEND_VALUE_CAP_GRAM} GRAM of value per ${asset.symbol} send. Nothing was sent.`);
  const unitShare = Number((amountUnits * 10_000n) / asset.sendCapUnits) / 100;
  const valueShare = (valueGram / JETTON_SEND_VALUE_CAP_GRAM) * 100;
  return { ok: true, value: { capSharePct: Math.min(100, Math.max(unitShare, valueShare)), valueGram, gramPerUnit: price.value } };
}

/** Both balances must cover the send: jetton units + attached gas + fee reserve. */
export function jettonSendBalanceCheck(
  asset: JettonSendAsset, amountUnits: bigint, jettonUnits: bigint, gramNano: bigint,
): { ok: true } | { ok: false; error: string } {
  if (jettonUnits < amountUnits) return { ok: false, error: `Not enough ${asset.symbol} for this amount.` };
  if (gramNano < JETTON_SEND_GAS_NANO + TON_FEE_RESERVE_NANO)
    return { ok: false, error: "You need at least 0.15 GRAM for jetton gas and the network fee. Unused gas comes back." };
  return { ok: true };
}

/**
 * Confirmation, generalized from USDT: outer landing alone is never
 * delivered (mode 3 ignores action errors, jetton wallet can bounce);
 * confirmed also needs the sender balance drop. No drop by deadline =
 * unknown, never failed-and-retry.
 */
export function jettonSendConfirmation(args: {
  outer: "confirmed" | "failed" | "pending" | "expired" | "unknown";
  beforeUnits: bigint;
  amountUnits: bigint;
  currentUnits: bigint | null;
  deadlineSeconds: number;
  nowSeconds: number;
}): "confirmed" | "failed" | "pending" | "expired" | "unknown" {
  if (args.currentUnits !== null && args.beforeUnits - args.currentUnits >= args.amountUnits && args.outer === "confirmed")
    return "confirmed";
  if (args.outer === "expired" || args.outer === "failed") return args.outer;
  if (args.nowSeconds > args.deadlineSeconds) return "unknown";
  return "pending";
}

/** The one review ledger for a jetton send. Full recipient or refuse. */
export function buildJettonSendLedger(input: {
  asset: JettonSendAsset;
  amountUnits: bigint;
  destination: string;
  balanceUnits: bigint;
  capSharePct: number;
  valueGram: number;
  practice?: boolean;
}): SendResult<SendReviewLedger> {
  const { asset } = input;
  const amount = `${formatJettonSendUnits(asset, input.amountUnits)} ${asset.symbol}`;
  const left = input.balanceUnits >= input.amountUnits ? input.balanceUnits - input.amountUnits : 0n;
  return buildSendReviewLedger({
    youSend: amount,
    youSendUsd: null,
    network: input.practice ? "Practice (TON)" : "TON",
    assetIdentity: asset.master,
    to: input.destination,
    intentDestination: input.destination,
    recipientGets: amount,
    feeEstimate: "0.1 GRAM attached for jetton gas, unused gas comes back; network fee on top",
    feeMaximum: "0.15 GRAM (0.1 attached + 0.05 fee ceiling)",
    betaCap: input.practice
      ? "Practice caps removed — mainnet beta cap still applies there"
      : `Up to ${formatJettonSendUnits(asset, asset.sendCapUnits)} ${asset.symbol} and ${JETTON_SEND_VALUE_CAP_GRAM} GRAM of value per send (about ${input.valueGram.toFixed(4)} GRAM here)`,
    capSharePct: input.practice ? 0 : input.capSharePct,
    leftInWallet: `${formatJettonSendUnits(asset, left)} ${asset.symbol}`,
    checkResult: input.practice ? "Simulated — nothing broadcasts" : "Exact pinned master, locally derived jetton wallet, dual cap checked",
    finality: input.practice ? "Practice sends are simulated and final nowhere." : "Sends on TON are final. Check the full address, character by character.",
    swipeLabel: `Send ${amount} on TON`,
  });
}
