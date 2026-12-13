// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * SolPortal's own amount keypad, pure string math. The amount is a decimal
 * string end to end — never a float — so what the user taps is exactly what
 * the existing BigInt parsers (parseTonAmount / parsePinnedAmount) receive.
 * Reusable by Send later; this PR mounts it only in the swap panel and does
 * not edit Send. Caps, gas and balances are NOT decided here: percent/Max
 * values come from tradeQuickAmounts (BigInt, rounded down, cap- and
 * gas-aware) and the quote/signer guards are unchanged.
 */

export type KeypadKey = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "back";

/** One key press. Junk current state resets rather than compounding. */
export function keypadPress(current: string, key: KeypadKey, decimals: number, maxWholeDigits = 12): string {
  const cur = /^\d*(\.\d*)?$/.test(current) ? current : "";
  if (key === "back") return cur.slice(0, -1);
  if (key === ".") {
    if (decimals <= 0 || cur.includes(".")) return cur;
    return cur === "" ? "0." : `${cur}.`;
  }
  const [whole = "", frac] = cur.split(".");
  if (frac !== undefined) return frac.length >= decimals ? cur : cur + key;
  if (whole === "0") return key; // no leading zeros: 0 then 5 is 5, 0 then 0 stays 0
  if (whole.length >= maxWholeDigits) return cur;
  return cur + key;
}

/** Hardware keyboard -> keypad key, or null. Accessibility fallback, same rules. */
export function keypadKeyFor(eventKey: string): KeypadKey | null {
  if (/^[0-9]$/.test(eventKey)) return eventKey as KeypadKey;
  if (eventKey === "." || eventKey === ",") return ".";
  if (eventKey === "Backspace" || eventKey === "Delete") return "back";
  return null;
}

/** What the parsers receive: a trailing decimal point is presentation, not amount. */
export function keypadAmount(value: string): string {
  return value.endsWith(".") ? value.slice(0, -1) : value;
}
