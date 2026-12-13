// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure Send-specific rules for the full-screen Telegram TON Send screen (UI only). Exact decimal-string /
 * bigint math in base units everywhere (nanotons for GRAM, micro-units for USDT): no floats,
 * no Number() on an amount. Typed amounts are parsed with the EXISTING parsers
 * (parseTonAmount, parseUsdtAmount). Caps, the fee reserve and the jetton gas are the existing
 * constants (mainnet-core.ts via ton-send.ts / ton-jetton.ts), never redefined here. Nothing
 * here signs, builds or broadcasts: the screen calls the existing prepare/execute clients.
 */
import {
  TON_FEE_RESERVE_NANO, TON_SEND_CAP_NANO, TON_SEND_CAP_TON, checkTonRecipient, parseTonAmount, tonAddressIdentity,
} from "./ton-send.ts";
import { USDT_DECIMALS, USDT_GAS_NANO, USDT_SEND_CAP, USDT_SEND_CAP_UNITS, parseUsdtAmount } from "./ton-jetton.ts";
import { keypadAmount, keypadPress, type KeypadKey } from "../telegram/keypad.ts";

export type SendAsset = "GRAM" | "USDT";

/** GRAM is 9 decimals (nanotons); official USDT on TON is 6 (ton-jetton.ts). */
export const SEND_ASSET_DECIMALS: Readonly<Record<SendAsset, number>> = { GRAM: 9, USDT: USDT_DECIMALS };
/** Whole-digit limits match the existing parsers (parseTonAmount 9, parseUsdtAmount 12). */
export const SEND_ASSET_MAX_WHOLE: Readonly<Record<SendAsset, number>> = { GRAM: 9, USDT: 12 };
/** Existing beta caps, read from the shared constants (not redefined). */
export const SEND_ASSET_CAP_UNITS: Readonly<Record<SendAsset, bigint>> = { GRAM: TON_SEND_CAP_NANO, USDT: USDT_SEND_CAP_UNITS };
export const SEND_ASSET_CAP_LABEL: Readonly<Record<SendAsset, number>> = { GRAM: TON_SEND_CAP_TON, USDT: USDT_SEND_CAP };
/** GRAM a USDT send needs available: attached jetton gas + outer fee reserve (same sum usdtBalanceCheck uses). */
export const USDT_GRAM_NEEDED_NANO = USDT_GAS_NANO + TON_FEE_RESERVE_NANO;

/**
 * The amount keypad itself is the SHARED one from the buy screen (lib/telegram/keypad.ts +
 * components/vela/amount-keypad.tsx): one dot, extra taps ignored (never rounded), no
 * leading zeros. Send only supplies its per-asset limits: decimals (9 GRAM / 6 USDT) and
 * whole digits (the existing parsers' limits). Over-cap amounts are KEPT and disabled with
 * a message by amountState, never clamped.
 */
export function sendKeypadPress(asset: SendAsset, value: string, key: KeypadKey): string {
  return keypadPress(value, key, SEND_ASSET_DECIMALS[asset], SEND_ASSET_MAX_WHOLE[asset]);
}

/**
 * The typed amount in base units, through the EXISTING parser for the asset. A trailing dot
 * ("5.") is dropped first since those parsers refuse it. Zero and junk are null.
 */
export function parseSendAmount(asset: SendAsset, value: string): bigint | null {
  if (typeof value !== "string") return null;
  const v = keypadAmount(value);
  return asset === "GRAM" ? parseTonAmount(v) : parseUsdtAmount(v);
}

/** Base units -> shortest exact decimal string ("12.5", "0.000001", "75"). Never a trailing dot. */
export function fromBaseUnits(units: bigint, decimals: number): string {
  if (units < 0n) throw new Error("Negative amount");
  const base = 10n ** BigInt(decimals);
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${units / base}.${frac}` : (units / base).toString();
}

/**
 * A balance string already in app state (e.g. /api/chain-balance "12.345678912", or a USDT
 * micro-unit string) -> base units. Extra decimals are TRUNCATED (rounded down), so nothing
 * derived from it can exceed the real balance. Anything else is null: unknown, never 0.
 */
export function balanceToBaseUnits(value: string | null | undefined, decimals: number): bigint | null {
  if (typeof value !== "string" || !/^\d{1,40}(\.\d{1,40})?$/.test(value)) return null;
  const [whole = "", frac = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.slice(0, decimals).padEnd(decimals, "0") || "0");
}

export type SendBalances = {
  /** GRAM balance in nanotons, null when unknown. */
  gramNano: bigint | null;
  /** USDT balance in micro-units, null when unknown. */
  usdtUnits: bigint | null;
};

/**
 * The most one send may be.
 * GRAM: min(balance − 0.05 GRAM fee reserve, 75 GRAM), floored at 0.
 * USDT: min(USDT balance, 50 USDT).
 * Never negative, never above the balance, never above the cap. Null when the balance it
 * depends on is unknown (no quick buttons then).
 */
export function sendMax(asset: SendAsset, b: SendBalances): bigint | null {
  const cap = SEND_ASSET_CAP_UNITS[asset];
  const bal = asset === "GRAM" ? b.gramNano : b.usdtUnits;
  if (bal === null || bal < 0n) return null;
  const spendable = asset === "GRAM" ? bal - TON_FEE_RESERVE_NANO : bal;
  if (spendable <= 0n) return 0n;
  return spendable < cap ? spendable : cap;
}

export type SendChip = 25 | 50 | 75 | "max";
export const SEND_CHIPS: readonly SendChip[] = [25, 50, 75, "max"];

/**
 * A quick button's amount in base units: pct% of Max, rounded DOWN to the base unit (so 25%
 * of Max is never above Max, and Max is never above balance or cap). Null when the balance
 * is unknown: the screen shows no quick buttons at all then.
 */
export function chipUnits(asset: SendAsset, chip: SendChip, b: SendBalances): bigint | null {
  const max = sendMax(asset, b);
  if (max === null) return null;
  return chip === "max" ? max : (max * BigInt(chip)) / 100n;
}

/** The keypad string for a quick button, or null when it can't be offered (unknown, or 0). */
export function chipValue(asset: SendAsset, chip: SendChip, b: SendBalances): string | null {
  const units = chipUnits(asset, chip, b);
  return units === null || units <= 0n ? null : fromBaseUnits(units, SEND_ASSET_DECIMALS[asset]);
}

/**
 * Smallest amount a quick button may offer, in base units: 0.001 GRAM / 0.01 USDT. Below
 * this a percentage of Max is dust, so the button is not shown (the keypad still works).
 */
export const SEND_CHIP_MIN_UNITS: Readonly<Record<SendAsset, bigint>> = { GRAM: 1_000_000n, USDT: 10_000n };

export type SendChipOption = { chip: SendChip; label: string; value: string; units: bigint };

/**
 * The quick buttons to show, in 25/50/75/Max order. None when the balance is unknown or
 * Max is zero / below the dust floor. A percentage button below the floor is dropped, and
 * buttons that land on the same amount are shown once (the larger label wins, so a dust
 * balance where 75% == Max shows only Max).
 */
export function sendChipOptions(asset: SendAsset, b: SendBalances): SendChipOption[] {
  const max = sendMax(asset, b);
  const floor = SEND_CHIP_MIN_UNITS[asset];
  if (max === null || max < floor) return [];
  const seen = new Set<bigint>();
  const out: SendChipOption[] = [];
  for (const chip of [...SEND_CHIPS].reverse()) {
    const units = chipUnits(asset, chip, b);
    if (units === null || units < floor || seen.has(units)) continue;
    seen.add(units);
    out.unshift({ chip, label: chip === "max" ? "Max" : `${chip}%`, value: fromBaseUnits(units, SEND_ASSET_DECIMALS[asset]), units });
  }
  return out;
}

/** USDT sends need ≥ 0.15 GRAM available. Null GRAM balance is "unknown" (review re-reads fresh state). */
export function usdtGasState(gramNano: bigint | null): "ok" | "short" | "unknown" {
  if (gramNano === null) return "unknown";
  return gramNano >= USDT_GRAM_NEEDED_NANO ? "ok" : "short";
}

export type AmountState =
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "over_cap"; units: bigint }
  | { kind: "over_balance"; units: bigint }
  | { kind: "needs_fee"; units: bigint }
  | { kind: "needs_gas"; units: bigint }
  | { kind: "ok"; units: bigint; checked: boolean };

/**
 * What the typed amount means against the cap and the balances the screen already holds.
 * Only "ok" may continue to review. "checked: false" means a balance was unknown here: the
 * existing prepare step re-reads fresh state and refuses, so it is never called covered.
 */
export function amountState(asset: SendAsset, value: string, b: SendBalances): AmountState {
  if (value === "" || value === "0" || value === "0.") return { kind: "empty" };
  const units = parseSendAmount(asset, value);
  if (units === null) return /^0\.?0*$/.test(value) ? { kind: "empty" } : { kind: "invalid" };
  if (units > SEND_ASSET_CAP_UNITS[asset]) return { kind: "over_cap", units };
  if (asset === "GRAM") {
    if (b.gramNano === null) return { kind: "ok", units, checked: false };
    if (units > b.gramNano) return { kind: "over_balance", units };
    if (units + TON_FEE_RESERVE_NANO > b.gramNano) return { kind: "needs_fee", units };
    return { kind: "ok", units, checked: true };
  }
  if (b.usdtUnits !== null && units > b.usdtUnits) return { kind: "over_balance", units };
  if (usdtGasState(b.gramNano) === "short") return { kind: "needs_gas", units };
  return { kind: "ok", units, checked: b.usdtUnits !== null && b.gramNano !== null };
}

export const USDT_GAS_MESSAGE = `USDT sends need at least ${fromBaseUnits(USDT_GRAM_NEEDED_NANO, 9)} GRAM available for jetton gas and the network fee. Unused gas comes back.`;

/** Plain words for an amount problem, or null when there is none. */
export function amountMessage(asset: SendAsset, s: AmountState): string | null {
  switch (s.kind) {
    case "invalid": return `Enter an amount in ${asset}, up to ${SEND_ASSET_DECIMALS[asset]} decimals.`;
    case "over_cap": return `Over the beta cap: up to ${SEND_ASSET_CAP_LABEL[asset]} ${asset} per send.`;
    case "over_balance": return `Not enough ${asset} for this amount.`;
    case "needs_fee": return `Leave at least ${fromBaseUnits(TON_FEE_RESERVE_NANO, 9)} GRAM above the amount for the network fee.`;
    case "needs_gas": return USDT_GAS_MESSAGE;
    default: return null;
  }
}

/**
 * Own-address check for the UI: the EQ… (bounceable) and UQ… (non-bounceable) forms, and the
 * raw 0:<hex> form, of this wallet all count as the same wallet. Compared by account identity
 * (workchain 0 + hash), not by string. The signer-side check is NOT changed by this.
 */
export function isOwnTonAddress(candidate: string, from: string): boolean {
  const a = tonAddressIdentity(candidate);
  const b = tonAddressIdentity(from);
  return a !== null && b !== null && a === b;
}

/** Live recipient check: the same rule the send clients enforce, plus "not this wallet" in any form. */
export function recipientState(
  value: string,
  from: string,
): { ok: true; address: string; bounceable: boolean } | { ok: false; error: string | null } {
  if (value.trim() === "") return { ok: false, error: null };
  const check = checkTonRecipient(value.trim());
  if (!check.ok) return { ok: false, error: check.error };
  if (isOwnTonAddress(check.address, from)) return { ok: false, error: "That's this wallet's own TON address." };
  return check;
}

/** Who may use Send: a ready (recovery-phrase) TON wallet that is unlocked. Nothing else. */
export type TonSendGate = "ready" | "locked" | "no-phrase" | "loading";
export function tonSendGate(walletState: "ready" | "locked" | "no-phrase" | "loading", unlocked: boolean): TonSendGate {
  if (walletState !== "ready") return walletState;
  return unlocked ? "ready" : "locked";
}

/**
 * Destination warning from the EXISTING prepare data (prepareTonTransfer's fresh
 * state.destinationState). Null when there is nothing to say or it wasn't read (USDT prepare
 * reads no destination state, so it shows none rather than guessing).
 */
export function destinationWarning(state: "active" | "uninitialized" | "frozen" | "nonexist" | null | undefined, bounceable: boolean): string | null {
  if (state === "frozen") return "This address is frozen on TON. Funds sent to it may not be usable. Check it with the recipient.";
  if (state === "uninitialized" || state === "nonexist")
    return bounceable
      ? "This address has never been used on TON. With an EQ… address an unused wallet bounces the GRAM back, minus fees. Check it with the recipient."
      : "This address has never been used on TON. Check it with the recipient before sending.";
  return null;
}

export const MEMO_WARNING =
  "Comments and memos are public on TON. Sending to an exchange? Use the exact memo the exchange gave you, or the deposit may be lost.";

/**
 * USD for an amount, ONLY from a real price already in app state, as an exact decimal string
 * ("$5.43"). No price (null/undefined/junk/zero/negative) gives null and the screen hides USD — USDT is
 * never assumed to be $1. Rounded down to the cent with bigint math.
 */
export function usdValue(units: bigint, decimals: number, priceUsd: string | null | undefined): string | null {
  if (typeof priceUsd !== "string" || !/^\d{1,12}(\.\d{1,18})?$/.test(priceUsd)) return null;
  const [w = "", f = ""] = priceUsd.split(".");
  const priceScaled = BigInt(w + f); // price * 10^f.length
  if (priceScaled <= 0n) return null; // a zero price is not a price: hide USD
  const cents = (units * priceScaled * 100n) / (10n ** BigInt(decimals) * 10n ** BigInt(f.length));
  const s = cents.toString().padStart(3, "0");
  const whole = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${s.slice(-2)}`;
}
