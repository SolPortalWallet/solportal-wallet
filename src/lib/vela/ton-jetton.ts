// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure policy for the one jetton SolPortal sends plainly in Telegram: Tether USD (USDT).
 * Master pinned by address, never by symbol: Tether's supported-protocols page lists
 * EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs on TON, and TON docs state 6 decimals
 * (1 USDT = 1,000,000 units). Copycat USDT symbols are never read or sent. The 50 USDT
 * cap the signer enforces lives in mainnet-core.ts with the other beta caps.
 * No swaps here: balance and sending only. The id-keyed tradable table in mainnet-core.ts is the trading surface; trading a coin never enables plain sending it.
 */
export { USDT_SEND_CAP, USDT_SEND_CAP_UNITS, USDT_GAS_NANO, assertUsdtSendCap } from "./mainnet-core.ts";
import { USDT_GAS_NANO } from "./mainnet-core.ts";
import { TON_FEE_RESERVE_NANO } from "./ton-send.ts";

export { USDT_MASTER, USDT_WALLET_CODE_HASH, USDT_WALLET_CODE_HEX, deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";
export const USDT_DECIMALS = 6;

/** Forward amount: 1 nanoton so the recipient gets the TEP-74 transfer notification (and memo). */
export const USDT_FORWARD_NANO = 1n;

/** Decimal USDT string -> micro-units. No exponent, sign, or excess precision; zero refused. */
export function parseUsdtAmount(input: unknown): bigint | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(s) && !/^\.\d{1,6}$/.test(s)) return null;
  const [whole = "", frac = ""] = s.split(".");
  const units = BigInt(whole || "0") * 1_000_000n + BigInt(frac.padEnd(6, "0") || "0");
  return units > 0n ? units : null;
}

/** Micro-units -> "12.5" (up to 6 decimals, trailing zeros trimmed). */
export function formatUsdt(units: string): string {
  if (!/^\d{1,40}$/.test(units)) return "—";
  const n = BigInt(units);
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${n / 1_000_000n}.${frac}` : (n / 1_000_000n).toString();
}

/**
 * Both balances must cover the send before anything is signed: enough USDT, and enough
 * native TON for the attached jetton gas (0.1 GRAM, excess returned by the jetton wallet
 * on the successful path) plus the usual outer fee reserve.
 */
export function usdtBalanceCheck(amountUnits: bigint, usdtUnits: bigint, tonNano: bigint): { ok: true } | { ok: false; error: string } {
  if (usdtUnits < amountUnits) return { ok: false, error: "Not enough USDT for this amount." };
  if (tonNano < USDT_GAS_NANO + TON_FEE_RESERVE_NANO)
    return { ok: false, error: "You need at least 0.15 GRAM for jetton gas and the network fee. Unused gas comes back." };
  return { ok: true };
}

/**
 * Jetton confirmation is stricter than the outer wallet landing: send mode 3 ignores
 * action errors and the jetton wallet can still bounce, so "confirmed" also requires the
 * sender's USDT balance to have dropped by at least the sent amount. A landed outer
 * message with no drop by the deadline is unknown, never failed-and-retry — a concurrent
 * incoming transfer can mask the drop, and only a person checking activity decides.
 */
export function usdtConfirmation(args: {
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
