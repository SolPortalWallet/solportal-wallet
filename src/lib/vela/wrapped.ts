// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet Wrapped: a year-in-review built from a Wallet X-ray report. Pure helpers, shared by the page and the card. */
import { gradeWallet, permanentDelegateCount, truncateAddress, xraySafetyUnchecked, type XrayReport } from "@/lib/vela/xray";

export type WrappedTile = { key: string; label: string; value: string; sub: string };

export type Wrapped = {
  year: number;
  address: string;
  grade: string | null;
  gradeTitle: string | null;
  score: number | null;
  headline: string;
  tiles: WrappedTile[];
  dustSol: number;
  spam: number;
  partial: boolean;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function monthName(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return MONTHS[m - 1] ?? ym;
}

export function fmtDust(sol: number): string {
  if (sol <= 0) return "0 SOL";
  if (sol < 0.001) return `${sol.toFixed(5)} SOL`;
  return `${sol.toFixed(3)} SOL`;
}

/** A short, honest one-liner for the top of the card. */
export function wrappedHeadline(txs: number, activeDays: number, capped: boolean): string {
  if (txs === 0) return "A quiet year on-chain.";
  const plus = capped ? "+" : "";
  if (activeDays >= 200) return `On-chain ${activeDays}${plus} days. A true degen.`;
  if (txs >= 500) return `${txs.toLocaleString("en-US")}${plus} transactions. Busy year.`;
  if (activeDays >= 30) return `Active ${activeDays}${plus} days this year.`;
  return `${txs.toLocaleString("en-US")}${plus} transactions this year.`;
}

export function buildWrapped(report: XrayReport, now = Date.now()): Wrapped {
  const year = report.stats.year?.year ?? new Date(now).getUTCFullYear();
  const y = report.stats.year ?? { year, txs: 0, activeDays: 0, busiestMonth: null, capped: false };
  const plus = y.capped ? "+" : "";
  const most = report.stats.mostTraded;
  const recorded = report.safetyUnchecked;
  const unchecked = {
    ...(recorded && typeof recorded.spam === "boolean" && typeof recorded.issuerControl === "boolean"
      ? recorded
      : recorded
        ? { spam: true, issuerControl: true } // malformed flags fail closed
        : xraySafetyUnchecked(report)),
    // No permanent-delegate rows recorded at all is an unrecorded issuer check, not a proven zero.
    ...(Array.isArray(report.permanentDelegates) ? {} : { issuerControl: true }),
  };
  // Re-graded from the report's own rows, so a report graded before the caps (or inconsistently)
  // can't read Spotless here either. No score on the report still means no grade.
  const shown = report.score
    ? gradeWallet({
        delegates: report.delegates.length,
        spam: report.spam.length,
        empty: report.empty.length,
        permanentDelegates: permanentDelegateCount(report.permanentDelegates),
        partial: unchecked.spam || unchecked.issuerControl,
      })
    : null;
  const tiles: WrappedTile[] = [
    {
      key: "txs",
      label: `Transactions in ${year}`,
      value: `${y.txs.toLocaleString("en-US")}${plus}`,
      sub: y.capped ? "Newest 1,000 read" : "From the full scan",
    },
    { key: "days", label: "Active days", value: `${y.activeDays}${plus}`, sub: y.activeDays === 1 ? "day with a transaction" : "days with a transaction" },
    {
      key: "month",
      label: "Busiest month",
      value: y.busiestMonth ? monthName(y.busiestMonth.month) : "—",
      sub: y.busiestMonth ? `${y.busiestMonth.count.toLocaleString("en-US")} transactions` : "No activity this year",
    },
    {
      key: "token",
      label: "Most traded token",
      value: most ? (most.symbol ?? truncateAddress(most.mint)) : "—",
      sub: most ? `${most.count} recent transactions` : "No token trades",
    },
    { key: "tokens", label: "Tokens touched", value: String(report.tokenAccounts), sub: "Token accounts in the wallet" },
    {
      key: "spam",
      label: "Spam airdrops",
      // Unchecked is a dash, never 0/"None found"; a partial count says so instead of reading final.
      value: report.spam.length || !unchecked.spam ? String(report.spam.length) : "—",
      sub: unchecked.spam ? (report.spam.length ? "Found so far · partly checked" : "Spam partly checked") : report.spam.length ? "Bait tokens sent to you" : "None found",
    },
    {
      key: "dust",
      label: "SOL stuck in dust",
      value: fmtDust(report.emptyRentSol),
      sub: report.empty.length ? `${report.empty.length} empty account${report.empty.length === 1 ? "" : "s"}` : "Nothing stuck",
    },
    { key: "fees", label: "Network fees", value: `${report.stats.feesSol.toFixed(4)} SOL`, sub: report.stats.feeTxs ? `Last ${report.stats.feeTxs} transactions` : "No transactions" },
  ];
  return {
    year,
    address: report.address,
    grade: shown?.grade ?? null,
    gradeTitle: shown?.title ?? null,
    score: shown?.score ?? null,
    headline: wrappedHeadline(y.txs, y.activeDays, y.capped),
    tiles,
    dustSol: report.emptyRentSol,
    spam: report.spam.length,
    partial: report.partial,
  };
}

export function wrappedShareText(w: Wrapped): string {
  const grade = w.grade ? ` Wallet grade: ${w.grade}.` : "";
  const dust = w.dustSol > 0 ? ` ${fmtDust(w.dustSol)} stuck in dust.` : "";
  return `My Solana Wallet Wrapped ${w.year}: ${w.headline}${grade}${dust} Get yours 👇`;
}

export const WRAPPED_URL = "https://app.solportalwallet.com/wrapped";
