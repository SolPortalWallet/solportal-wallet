// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray: a short, honest review of each "Wallet stats" tile, shown in a detail sheet when the tile is tapped.
 * Pure: reads only the scan report already on the page. No network I/O, no new data.
 *
 * Verdict thresholds (documented here so the copy and the tests agree):
 * - fees: avg fee per paid tx > 0.001 SOL (200x the 0.000005 SOL base fee) = "Worth a look" (heavy priority fees);
 *   otherwise "Normal". No recent txs read = "Not enough data".
 * - age: never judged good or bad, so "Normal". No history = "Not enough data".
 * - tokens: empty + spam = 0 is "Good"; < 5 and < 25% of accounts is "Normal"; more is "Worth a look".
 * - traded: most-traded token flagged as spam = "Worth a look"; otherwise "Normal". No recent txs = "Not enough data".
 * - busiest: activity is not judged, so "Normal". No history = "Not enough data".
 * - rent: any empty account holding rent = "Worth a look"; none = "Good".
 * Missing history (scan note) or an incomplete report turns the affected stats into "Not enough data".
 */
import { fmtSol } from "@/components/vela/xray-shared";
import { XRAY_SIGNATURE_LIMIT, truncateAddress, type XrayReport } from "@/lib/vela/xray";

export type StatKind = "fees" | "age" | "tokens" | "traded" | "busiest" | "rent";
export type StatVerdict = "Good" | "Normal" | "Worth a look" | "Not enough data";

export const STAT_KINDS: StatKind[] = ["fees", "age", "tokens", "traded", "busiest", "rent"];

export const STAT_LABELS: Record<StatKind, string> = {
  fees: "Fees paid",
  age: "Wallet age",
  tokens: "Token accounts",
  traded: "Most traded",
  busiest: "Busiest day",
  rent: "Reclaimable rent",
};

/** Avg fee per paid tx above this (SOL) means heavy priority fees. 200x the 5,000-lamport base fee. */
export const HIGH_AVG_FEE_SOL = 0.001;
/** Empty + spam accounts at or above this count (or share) make token accounts "Worth a look". */
export const JUNK_COUNT_LIMIT = 5;
export const JUNK_SHARE_LIMIT = 0.25;

export type StatDetail = { label: string; value: string; href?: string };

export type StatReview = {
  kind: StatKind;
  label: string;
  value: string;
  verdict: StatVerdict;
  /** "What this means": one or two plain sentences. */
  meaning: string;
  details: StatDetail[];
  /** Why the numbers may be incomplete (scan note), when that applies. */
  caveat?: string;
  /** Existing next step to offer: the burn / close-empty-accounts CTA. */
  next: "burn" | null;
};

const HISTORY_MISSING = /couldn't read transaction history/i;
const TXS_CUT = /ran out of time reading recent transactions/i;
const SPAM_CUT = /weren't checked for spam|wasn't checked for spam/i;

function plural(n: number, word: string): string {
  return `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
}

function utcDate(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 10)} UTC`;
}

function ageSpan(oldestTxAt: number, now: number): string {
  const days = Math.max(0, Math.floor((now - oldestTxAt) / 86_400_000));
  return days >= 365 ? `${(days / 365).toFixed(1)} yrs` : plural(days, "day");
}

function noteMatching(report: XrayReport, re: RegExp): string | undefined {
  return report.notes.find((n) => re.test(n));
}

export function reviewStat(kind: StatKind, report: XrayReport, now = Date.now()): StatReview {
  const { stats } = report;
  const label = STAT_LABELS[kind];
  const historyMissing = noteMatching(report, HISTORY_MISSING);
  const incomplete = report.kind === "incomplete";

  switch (kind) {
    case "fees": {
      const value = fmtSol(stats.feesSol);
      const cut = noteMatching(report, TXS_CUT);
      if (stats.feeTxs === 0) {
        return {
          kind,
          label,
          value: "—",
          verdict: "Not enough data",
          meaning:
            historyMissing ??
            cut ??
            "No recent transactions were read, so there are no fees to review.",
          details: [{ label: "Transactions read", value: "0" }],
          next: null,
        };
      }
      const avg = stats.paidTxs ? stats.feesSol / stats.paidTxs : 0;
      const high = avg > HIGH_AVG_FEE_SOL;
      return {
        kind,
        label,
        value,
        verdict: high ? "Worth a look" : "Normal",
        meaning:
          stats.paidTxs === 0
            ? "Another wallet or app paid the network fees for every recent transaction, so this wallet paid none."
            : high
              ? "Every Solana transaction pays a small base fee, plus an optional priority fee to land faster. This wallet's average is high, which usually means heavy priority fees set by an app or bot."
              : "Every Solana transaction pays a small base fee, plus an optional priority fee to land faster. This wallet's average looks typical.",
        details: [
          { label: "Transactions read", value: stats.feeTxs.toLocaleString("en-US") },
          { label: "Paid by this wallet", value: stats.paidTxs.toLocaleString("en-US") },
          { label: "Avg fee per paid tx", value: stats.paidTxs ? fmtSol(avg) : "—" },
        ],
        caveat: cut,
        next: null,
      };
    }

    case "age": {
      if (!stats.oldestTxAt) {
        return {
          kind,
          label,
          value: "—",
          verdict: "Not enough data",
          meaning: historyMissing ?? "No transactions were found, so the wallet's age is unknown.",
          details: [
            { label: "Transactions scanned", value: stats.scannedTxs.toLocaleString("en-US") },
          ],
          next: null,
        };
      }
      const span = ageSpan(stats.oldestTxAt, now);
      return {
        kind,
        label,
        value: stats.oldestIsFirst ? span : `${span}+`,
        verdict: "Normal",
        meaning: stats.oldestIsFirst
          ? "How long since this wallet's earliest transaction. Age alone is not good or bad."
          : `This wallet has more than ${XRAY_SIGNATURE_LIMIT.toLocaleString("en-US")} transactions, so this counts back to the oldest one scanned. The real age is at least this.`,
        details: [
          {
            label: stats.oldestIsFirst ? "Earliest transaction" : "Oldest scanned transaction",
            value: utcDate(stats.oldestTxAt),
          },
          {
            label: "Full history scanned",
            value: stats.oldestIsFirst ? "Yes" : "No, scan limit hit",
          },
          { label: "Transactions scanned", value: stats.scannedTxs.toLocaleString("en-US") },
        ],
        next: null,
      };
    }

    case "tokens": {
      const total = report.tokenAccounts;
      const empty = report.empty.length;
      const spam = report.spam.length;
      const details: StatDetail[] = [
        { label: "Token accounts", value: total.toLocaleString("en-US") },
        { label: "Empty (zero balance)", value: empty.toLocaleString("en-US") },
        { label: "Likely spam", value: spam.toLocaleString("en-US") },
      ];
      if (incomplete) {
        return {
          kind,
          label,
          value: String(total),
          verdict: "Not enough data",
          meaning:
            "The token-account lists couldn't be read in time, so these counts may be missing accounts.",
          details,
          next: null,
        };
      }
      const junk = empty + spam;
      const share = total ? junk / total : 0;
      const verdict: StatVerdict =
        junk === 0
          ? "Good"
          : junk < JUNK_COUNT_LIMIT && share < JUNK_SHARE_LIMIT
            ? "Normal"
            : "Worth a look";
      return {
        kind,
        label,
        value: String(total),
        verdict,
        meaning:
          total === 0
            ? "This wallet holds no SPL or Token-2022 accounts."
            : junk === 0
              ? "Each token you hold lives in its own account. None of them are empty or look like spam."
              : `Each token you hold lives in its own account. ${plural(junk, "account")} ${junk === 1 ? "is" : "are"} empty or likely spam and can be cleaned up.`,
        details,
        caveat: noteMatching(report, SPAM_CUT),
        next: junk > 0 ? "burn" : null,
      };
    }

    case "traded": {
      const cut = noteMatching(report, TXS_CUT);
      if (!stats.mostTraded) {
        if (stats.feeTxs === 0) {
          return {
            kind,
            label,
            value: "—",
            verdict: "Not enough data",
            meaning:
              historyMissing ??
              cut ??
              "No recent transactions were read, so there are no trades to review.",
            details: [{ label: "Transactions read", value: "0" }],
            next: null,
          };
        }
        return {
          kind,
          label,
          value: "—",
          verdict: "Normal",
          meaning: `None of the last ${plural(stats.feeTxs, "transaction")} changed a token balance (SOL transfers aside).`,
          details: [{ label: "Transactions read", value: stats.feeTxs.toLocaleString("en-US") }],
          caveat: cut,
          next: null,
        };
      }
      const { mint, symbol, count } = stats.mostTraded;
      const isSpam = report.spam.some((s) => s.mint === mint);
      return {
        kind,
        label,
        value: symbol ?? truncateAddress(mint),
        verdict: isSpam ? "Worth a look" : "Normal",
        meaning: isSpam
          ? "The token this wallet touched most in recent transactions is flagged as likely spam. Don't follow links in its name or try to sell it."
          : "The token whose balance changed most often across recent transactions.",
        details: [
          { label: "Token", value: symbol ?? truncateAddress(mint) },
          { label: "Mint", value: truncateAddress(mint), href: `https://solscan.io/token/${mint}` },
          {
            label: "Transactions touching it",
            value: `${count.toLocaleString("en-US")} of ${stats.feeTxs.toLocaleString("en-US")}`,
          },
        ],
        caveat: cut,
        next: isSpam ? "burn" : null,
      };
    }

    case "busiest": {
      if (!stats.busiestDay) {
        return {
          kind,
          label,
          value: "—",
          verdict: "Not enough data",
          meaning: historyMissing ?? "No transactions were found, so there is no busiest day.",
          details: [
            { label: "Transactions scanned", value: stats.scannedTxs.toLocaleString("en-US") },
          ],
          next: null,
        };
      }
      return {
        kind,
        label,
        value: stats.busiestDay.date,
        verdict: "Normal",
        meaning: stats.oldestIsFirst
          ? "The calendar day (UTC) with the most transactions in this wallet's history."
          : `The calendar day (UTC) with the most transactions among the last ${stats.scannedTxs.toLocaleString("en-US")} scanned.`,
        details: [
          { label: "Date (UTC)", value: stats.busiestDay.date },
          { label: "Transactions that day", value: stats.busiestDay.count.toLocaleString("en-US") },
          { label: "Transactions scanned", value: stats.scannedTxs.toLocaleString("en-US") },
        ],
        next: null,
      };
    }

    case "rent": {
      const empty = report.empty.length;
      const details: StatDetail[] = [
        { label: "Empty accounts", value: empty.toLocaleString("en-US") },
        { label: "Rent held", value: fmtSol(report.emptyRentSol) },
      ];
      if (incomplete) {
        return {
          kind,
          label,
          value: fmtSol(report.emptyRentSol),
          verdict: "Not enough data",
          meaning:
            "The token-account lists couldn't be read in time, so empty accounts may be missing.",
          details,
          next: null,
        };
      }
      return {
        kind,
        label,
        value: fmtSol(report.emptyRentSol),
        verdict: empty > 0 ? "Worth a look" : "Good",
        meaning:
          empty > 0
            ? "Each token account holds a small rent deposit. Closing an empty account returns that deposit to this wallet."
            : "No empty token accounts are holding rent.",
        details,
        next: empty > 0 ? "burn" : null,
      };
    }
  }
}
