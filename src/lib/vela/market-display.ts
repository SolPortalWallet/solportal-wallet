// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure display rules for the web Market ledger. These helpers format facts
 * already present in a row; they never fetch, rank, verify a coin, or turn a
 * ticker into identity. A duplicate Solana ticker may show its validated
 * short mint, which is an identifier only — not a safety or verified claim.
 */
import { validSolanaMint } from "@/lib/vela/coin-data";
import { formatUsd } from "@/lib/vela/format";

export type MarketIdentityRow = {
  symbol: string;
  network: string;
  address?: string | null;
};

function tickerKey(symbol: string): string {
  return symbol.trim().toLowerCase();
}

/** Normalized Solana tickers appearing more than once in this visible list. */
export function duplicateSolanaTickers(rows: readonly MarketIdentityRow[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.network !== "sol") continue;
    const key = tickerKey(row.symbol);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key));
}

/** Short validated mint for a visible duplicate, otherwise no invented identity. */
export function duplicateMintLabel(
  row: MarketIdentityRow,
  duplicates: ReadonlySet<string>,
): string | null {
  if (row.network !== "sol" || !duplicates.has(tickerKey(row.symbol))) return null;
  const mint = validSolanaMint(row.address);
  return mint ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : null;
}

/**
 * A real percent move without useless decimals or a display cap.
 * Rounding may promote a boundary value (99.999 becomes 100.0, not 100.00),
 * so the printed precision always matches the printed magnitude.
 */
export function marketPercentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  let digits = magnitude < 100 ? 2 : magnitude < 1_000 ? 1 : 0;
  let rounded = Number(magnitude.toFixed(digits));
  if (digits === 2 && rounded >= 100) digits = 1;
  if (digits === 1) {
    rounded = Number(magnitude.toFixed(1));
    if (rounded >= 1_000) digits = 0;
  }
  const text = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(magnitude);
  // A move that rounds to zero carries no sign: never -0.00% or +0.00%.
  return Number(text.replace(/,/g, "")) === 0 ? `${text}%` : `${value < 0 ? "-" : "+"}${text}%`;
}

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";

/**
 * A Market rail price that fits without lying. Tiny coins use the common
 * zero-count form ($0.0₅712 is $0.00000712 — the subscript counts every
 * zero after the decimal point) instead of an ellipsis that hides the
 * digits or a rounded $0.00000000. Display only; the coin sheet spells
 * the full Jupiter price out. Missing, negative and non-finite dash.
 */
export function marketPriceText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "—";
  if (value === 0) return "$0.00";
  if (value >= 0.01) return formatUsd(value);
  if (value >= 0.0001) return `$${value.toPrecision(3)}`;
  // Three significant digits, with rounding promotion settled by
  // toExponential before the zeros are counted.
  const [mantissa, exponent] = value.toExponential(2).split("e");
  const zeros = -Number(exponent) - 1;
  const digits = mantissa!.replace(".", "");
  const count = [...String(zeros)].map((digit) => SUBSCRIPT[Number(digit)]).join("");
  return `$0.0${count}${digits}`;
}
