// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
export function formatUsd(value: number): string {
  const abs = Math.abs(value);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  });
}

export function formatChangePct(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

/** Compact USD for TVL, volume, and open interest ($1.2B, $270.4M, $80.5K). */
export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs < 1000) return `${sign}${formatUsd(abs)}`;
  const units: Array<[number, string]> = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [unit, suffix] of units) {
    if (abs >= unit) {
      const scaled = abs / unit;
      const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
      const body = scaled.toLocaleString("en-US", {
        minimumFractionDigits: 0,
        maximumFractionDigits: digits,
      });
      return `${sign}$${body}${suffix}`;
    }
  }
  return `${sign}${formatUsd(abs)}`;
}

export function formatAmt(value: number, maxDigits = 4): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (abs >= 1000) {
    return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  if (abs < 0.0001) return formatTiny(value);
  return value.toLocaleString("en-US", { maximumFractionDigits: maxDigits });
}

/** Smallest amount spelled out; anything below reads "< 0.000000001". Never scientific notation. */
export const TINY_FLOOR = 1e-9;

/**
 * Plain decimals for tiny amounts, two significant digits: 0.000000001, 0.000042.
 * Below 1e-9 (a fraction of a lamport-sized unit) it reads "< 0.000000001".
 */
export function formatTiny(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  const sign = value < 0 ? "-" : "";
  if (abs < TINY_FLOOR * 0.9999) return `${sign}< ${TINY_FLOOR.toFixed(9)}`;
  const digits = Math.min(12, Math.max(4, Math.floor(-Math.log10(abs)) + 2));
  const text = abs.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
  return `${sign}${text}`;
}

/**
 * A coin price in plain decimals, never scientific notation (Joe, 2026-12-16:
 * BONK read "$1.82e-6"). Tiny prices keep three significant digits spelled out,
 * the Market rows' convention; missing or junk is a dash, a true zero is $0.00.
 */
export function formatPriceUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "—";
  if (value === 0) return "$0.00";
  if (value >= 1) return `$${value.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (value >= 0.0001) return `$${value.toPrecision(4)}`;
  if (value < 1e-12) return "< $0.000000000001";
  const zeros = Math.max(0, Math.floor(-Math.log10(value)));
  return `$${value.toFixed(Math.min(12, zeros + 3))}`;
}

export function shortAddr(address: string): string {
  if (address.length <= 10) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export function formatWhen(ts: number): string {
  const delta = Date.now() - ts;
  const min = Math.round(delta / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

export function uid(): string {
  return crypto.randomUUID();
}

/**
 * A proven exact amount for a detail sheet, or undefined when the opener
 * read none (the legacy numeric amount stands). Unknown and junk digits
 * are a dash with no USD, a true zero is $0 with or without a price, and
 * only the USD side ever touches a float — the digits themselves stay
 * exactly as read.
 */
export function exactAmountDisplay(amountText: string | null | undefined, priceUsd: number | null): { text: string | null; usd: number | null } | undefined {
  if (amountText === undefined) return undefined;
  if (typeof amountText !== "string" || !/^\d+(?:\.\d+)?$/.test(amountText)) return { text: null, usd: null };
  if (/^0(?:\.0+)?$/.test(amountText)) return { text: amountText, usd: 0 };
  const usd = priceUsd !== null && Number.isFinite(priceUsd) ? Number(amountText) * priceUsd : null;
  return { text: amountText, usd: usd !== null && Number.isFinite(usd) ? usd : null };
}
