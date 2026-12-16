// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Weekly Checkup: an opt-in, read-only weekly X-ray rescan of a public wallet address, reported in Telegram
 * by @SolPortalWalletbot. Pure helpers only (types, start-payload parsing, message text). No network I/O and
 * no secrets; storage, the bot API and the cron run live in checkup.server.ts.
 *
 * What is stored per subscription: the Telegram chat id, the public wallet address, and the last scan's
 * grade, score and check counts (to say what changed). Nothing else: no keys, no names, no tracking.
 */
import {
  XRAY_PARTIAL_COPY,
  gradeFor,
  gradeWallet,
  permanentDelegateCount,
  permanentDelegateFinding,
  truncateAddress,
  xraySafetyUnchecked,
  type XrayGrade,
  type XrayReport,
  type XrayReportKind,
} from "@/lib/vela/xray";

export const CHECKUP_BOT_URL = "https://t.me/SolPortalWalletbot";
export const CHECKUP_APP_URL = "https://app.solportalwallet.com";
/** Start payload prefix: t.me/SolPortalWalletbot?start=chk_<token>. */
export const CHECKUP_START_PREFIX = "chk_";
/** Opt-in links work for 15 minutes and only once. */
export const CHECKUP_TOKEN_TTL_SEC = 15 * 60;
/** 16 random bytes, base64url. */
export const CHECKUP_TOKEN_CHARS = 22;
export const CHECKUP_MAX_WALLETS_PER_CHAT = 3;
/** A wallet scanned less than 6 days ago is skipped by the weekly run. */
export const CHECKUP_MIN_RESCAN_MS = 6 * 24 * 60 * 60 * 1000;

const TOKEN_RE = new RegExp(`^[A-Za-z0-9_-]{${CHECKUP_TOKEN_CHARS}}$`);

/** The last scan we saw for one wallet: only derived, public numbers. */
export type CheckupSnapshot = {
  kind: XrayReportKind;
  grade: XrayGrade | null;
  score: number | null;
  delegates: number;
  spam: number;
  empty: number;
  emptyRentSol: number;
  /** Actual rent in spam accounts when the scan read every account; absent in older snapshots. */
  spamRentSol?: number;
  /**
   * Distinct held mints with a Token-2022 permanent delegate, and the grade-relevant checks that could not
   * be finished. Absent in snapshots saved before these were recorded (or a legacy opt-in baseline): those
   * read as unknown below, never as clean, so an old snapshot can't be shown as an all-clear.
   */
  permanentDelegates?: number;
  safetyUnchecked?: { spam: boolean; issuerControl: boolean };
  /** When this snapshot was taken (ms). */
  at: number;
};

export type CheckupWallet = {
  address: string;
  addedAt: number;
  /** Last weekly scan (ms), 0 before the first one. */
  lastScanAt: number;
  last: CheckupSnapshot | null;
};

export function isCheckupToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

/** "/start chk_<token>" → token; anything else (a partner code, no payload) → null. */
export function checkupTokenFromStart(text: string): string | null {
  const [cmd, payload] = text.trim().split(/\s+/);
  if (cmd?.split("@")[0]?.toLowerCase() !== "/start" || !payload) return null;
  if (!payload.startsWith(CHECKUP_START_PREFIX)) return null;
  const token = payload.slice(CHECKUP_START_PREFIX.length);
  return isCheckupToken(token) ? token : null;
}

export function checkupStartUrl(token: string): string {
  return `${CHECKUP_BOT_URL}?start=${CHECKUP_START_PREFIX}${token}`;
}

/** The X-ray page for one address. No tracking parameters. */
export function xrayUrlFor(address: string): string {
  return `${CHECKUP_APP_URL}/xray?address=${encodeURIComponent(address)}`;
}

type Unchecked = { spam: boolean; issuerControl: boolean };

function validUnchecked(u: unknown): Unchecked | null {
  if (!u || typeof u !== "object") return null;
  const r = u as Record<string, unknown>;
  return typeof r.spam === "boolean" && typeof r.issuerControl === "boolean"
    ? { spam: r.spam, issuerControl: r.issuerControl }
    : null;
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

/**
 * A snapshot's safety limits, failing closed. A missing or malformed count or unchecked flag (a snapshot
 * saved before they were recorded, or corrupted storage) is unknown, not clean: the unchecked side reads
 * true and `unknown` says the saved scan cannot be shown as verified.
 */
function snapshotSafety(s: CheckupSnapshot): { permanentDelegates: number; unchecked: Unchecked; unknown: boolean } {
  const pdKnown = isCount(s.permanentDelegates);
  const recorded = validUnchecked(s.safetyUnchecked);
  const countsKnown = isCount(s.delegates) && isCount(s.spam) && isCount(s.empty);
  const unchecked = recorded ?? { spam: true, issuerControl: true };
  if (!pdKnown) unchecked.issuerControl = true;
  return {
    permanentDelegates: pdKnown ? (s.permanentDelegates as number) : 0,
    unchecked,
    unknown: !pdKnown || !recorded || !countsKnown,
  };
}

/**
 * Grade, score and title as shown, re-derived from the counts under today's rules. A stored grade/score
 * that does not follow from those counts (allowing a pre-cap A+ whose score still matches) is unverified,
 * so it is shown partly checked: no A+/"Spotless" over a finding, an unfinished check or an unknown,
 * and an A limited by issuer control / an unfinished check says so instead of "Clean Machine".
 */
function snapshotVerdict(s: CheckupSnapshot) {
  const safety = snapshotSafety(s);
  const counts = { delegates: s.delegates, spam: s.spam, empty: s.empty, permanentDelegates: safety.permanentDelegates };
  const recordedPartial = safety.unchecked.spam || safety.unchecked.issuerControl;
  const expected = gradeWallet({ ...counts, partial: recordedPartial });
  const consistent =
    s.score === expected.score && (s.grade === expected.grade || s.grade === gradeFor(expected.score));
  const unknown = safety.unknown || !consistent;
  const partial = recordedPartial || unknown;
  const shown = gradeWallet({ ...counts, partial });
  return {
    ...safety,
    unknown,
    partial,
    grade: s.grade ? shown.grade : null,
    score: shown.score,
    title: s.grade ? shown.title : null,
  };
}

// TODO(xray-stake): mention found stake / claimable Marinade tickets in the weekly text. Needs a stored snapshot
// field (and "what changed" rules) for withdrawableStakeSol + claimableTicketSol, so it is left out for now.
export function snapshotFromReport(report: XrayReport, at: number): CheckupSnapshot {
  const permanentDelegates = permanentDelegateCount(report.permanentDelegates);
  // A malformed flags object fails closed; an absent one (cached report) follows the overall partial flag.
  const safetyUnchecked = {
    ...(validUnchecked(report.safetyUnchecked) ??
      (report.safetyUnchecked ? { spam: true, issuerControl: true } : xraySafetyUnchecked(report))),
    // No permanent-delegate rows recorded at all is an unrecorded issuer check, not a proven zero.
    ...(Array.isArray(report.permanentDelegates) ? {} : { issuerControl: true }),
  };
  const counts = { delegates: report.delegates.length, spam: report.spam.length, empty: report.empty.length };
  // Re-graded from the report's own rows, so a report graded before the caps (or inconsistently) is
  // never stored clean. No score on the report (inactive / unfinished) still means no grade.
  const graded = report.score
    ? gradeWallet({ ...counts, permanentDelegates, partial: safetyUnchecked.spam || safetyUnchecked.issuerControl })
    : null;
  return {
    kind: report.kind,
    grade: graded?.grade ?? null,
    score: graded?.score ?? null,
    ...counts,
    emptyRentSol: report.emptyRentSol,
    ...(report.spam.every((row) => typeof row.rentSol === "number" && Number.isFinite(row.rentSol))
      ? { spamRentSol: report.spam.reduce((sum, row) => sum + Math.max(0, row.rentSol ?? 0), 0) }
      : {}),
    permanentDelegates,
    safetyUnchecked,
    at,
  };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function fmtRentSol(sol: number): string {
  if (!(sol > 0)) return "0 SOL";
  return sol < 0.0001 ? `${sol.toFixed(6)} SOL` : `${sol.toFixed(4)} SOL`;
}

/** Clear only when every check was finished and found nothing: no issuer control, nothing unchecked or unknown. */
export function isAllClear(s: CheckupSnapshot): boolean {
  const v = snapshotVerdict(s);
  return (
    s.kind === "wallet" &&
    s.grade !== null &&
    s.delegates === 0 &&
    s.spam === 0 &&
    s.empty === 0 &&
    v.permanentDelegates === 0 &&
    !v.partial &&
    !v.unknown
  );
}

export function snapshotChanged(prev: CheckupSnapshot | null, next: CheckupSnapshot): boolean {
  if (!prev) return true;
  const a = snapshotSafety(prev);
  const b = snapshotSafety(next);
  return (
    prev.kind !== next.kind ||
    prev.grade !== next.grade ||
    prev.score !== next.score ||
    prev.delegates !== next.delegates ||
    prev.spam !== next.spam ||
    prev.empty !== next.empty ||
    a.permanentDelegates !== b.permanentDelegates ||
    a.unchecked.spam !== b.unchecked.spam ||
    a.unchecked.issuerControl !== b.unchecked.issuerControl ||
    a.unknown !== b.unknown
  );
}

function newPart(prev: CheckupSnapshot | null, now: number, key: "spam" | "empty"): string {
  if (!prev || prev.kind !== "wallet") return "";
  // A count that was never fully checked last time can't prove these are new.
  if (key === "spam" && snapshotSafety(prev).unchecked.spam) return "";
  const added = now - prev[key];
  return added > 0 ? ` (${added} new)` : "";
}

export type CheckupMessage = { text: string; allClear: boolean; changed: boolean };

/**
 * The weekly message for one wallet. Plain words, short. When nothing changed and every check is clear it is
 * one line. `heading` lets /checkup reuse it ("Latest checkup" instead of "Weekly Checkup").
 */
export function checkupMessage(
  address: string,
  prev: CheckupSnapshot | null,
  next: CheckupSnapshot,
  opts: { heading?: string } = {},
): CheckupMessage {
  const short = truncateAddress(address);
  const heading = `${opts.heading ?? "Weekly Checkup"} · ${short}`;
  const changed = snapshotChanged(prev, next);
  if (next.kind === "inactive") {
    return {
      text: `${heading}\nNo activity on this wallet yet, so there is nothing to check.`,
      allClear: false,
      changed,
    };
  }
  if (next.kind !== "wallet" || next.grade === null || next.score === null) {
    return {
      text: `${heading}\nThis scan couldn't finish. It will run again next week.`,
      allClear: false,
      changed,
    };
  }
  const clear = isAllClear(next);
  const verdict = snapshotVerdict(next);
  const grade = verdict.grade ?? next.grade;
  if (clear && !changed && prev) {
    return {
      text: `All clear this week for ${short}. Grade ${grade}.`,
      allClear: true,
      changed,
    };
  }

  const lines = [heading];
  const title = verdict.title;
  const prevGrade = prev && prev.kind === "wallet" && prev.grade ? snapshotVerdict(prev).grade : null;
  if (prevGrade && prevGrade !== grade) {
    lines.push(`Grade ${prevGrade} → ${grade} (${title}), score ${verdict.score}/100`);
  } else if (prevGrade) {
    lines.push(`Grade ${grade} (${title}), same as last time. Score ${verdict.score}/100`);
  } else {
    lines.push(`Grade ${grade} (${title}), score ${verdict.score}/100`);
  }

  if (clear) {
    lines.push("", "All 3 checks are clear.");
    return { text: lines.join("\n"), allClear: true, changed };
  }

  const findings: string[] = [];
  if (next.delegates > 0) {
    findings.push(
      `• ${plural(next.delegates, "token delegate")}: another address can move these tokens. Revoke any you don't know.`,
    );
  }
  const issuer = permanentDelegateFinding(verdict.permanentDelegates);
  if (issuer) findings.push(`• ${issuer}`);
  if (next.spam > 0) {
    const rent = typeof next.spamRentSol === "number" && next.spamRentSol > 0 ? ` Their accounts hold ${fmtRentSol(next.spamRentSol)} of refundable rent.` : " Their accounts also hold refundable rent.";
    findings.push(`• ${plural(next.spam, "likely spam token")}${newPart(prev, next.spam, "spam")}. Don't open their links.${rent}`);
  }
  if (next.empty > 0) {
    findings.push(
      `• ${plural(next.empty, "empty token account")}${newPart(prev, next.empty, "empty")}, locking about ${fmtRentSol(next.emptyRentSol)} in rent you can reclaim.`,
    );
  }
  if (findings.length) lines.push("", "Needs a look:", ...findings);
  if (verdict.unknown) {
    lines.push("", "This saved scan couldn't be fully verified, so this is not an all-clear.");
  } else if (verdict.partial) {
    lines.push("", XRAY_PARTIAL_COPY);
  }
  return { text: lines.join("\n"), allClear: false, changed };
}

export const CHECKUP_TEXT = {
  on: (address: string) =>
    `Weekly Checkup on for ${truncateAddress(address)}. Send /stop to turn it off.`,
  already: (address: string) =>
    `Weekly Checkup is already on for ${truncateAddress(address)}. Send /stop to turn it off.`,
  expired:
    "That Weekly Checkup link has expired or was already used. Open Wallet X-ray and tap Weekly Checkup again.",
  full: `You already get Weekly Checkup for ${CHECKUP_MAX_WALLETS_PER_CHAT} wallets, the most for one chat. Send /stop to turn them off, then add this one.`,
  stopped: "Weekly Checkup is off. Your saved wallets and their scan results are deleted.",
  notOn: `Weekly Checkup isn't on. Scan a wallet at ${CHECKUP_APP_URL}/xray and tap Weekly Checkup.`,
  unavailable: "Weekly Checkup is unavailable right now. Try again in a few minutes.",
  pending: "No weekly scan yet. The first one runs on Monday.",
} as const;
