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
  GRADE_TITLES,
  truncateAddress,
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

// TODO(xray-stake): mention found stake / claimable Marinade tickets in the weekly text. Needs a stored snapshot
// field (and "what changed" rules) for withdrawableStakeSol + claimableTicketSol, so it is left out for now.
export function snapshotFromReport(report: XrayReport, at: number): CheckupSnapshot {
  return {
    kind: report.kind,
    grade: report.score?.grade ?? null,
    score: report.score?.score ?? null,
    delegates: report.delegates.length,
    spam: report.spam.length,
    empty: report.empty.length,
    emptyRentSol: report.emptyRentSol,
    ...(report.spam.every((row) => typeof row.rentSol === "number" && Number.isFinite(row.rentSol))
      ? { spamRentSol: report.spam.reduce((sum, row) => sum + Math.max(0, row.rentSol ?? 0), 0) }
      : {}),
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

function openChecks(s: CheckupSnapshot): number {
  return [s.delegates, s.spam, s.empty].filter((n) => n > 0).length;
}

export function isAllClear(s: CheckupSnapshot): boolean {
  return s.kind === "wallet" && s.grade !== null && openChecks(s) === 0;
}

export function snapshotChanged(prev: CheckupSnapshot | null, next: CheckupSnapshot): boolean {
  if (!prev) return true;
  return (
    prev.kind !== next.kind ||
    prev.grade !== next.grade ||
    prev.score !== next.score ||
    prev.delegates !== next.delegates ||
    prev.spam !== next.spam ||
    prev.empty !== next.empty
  );
}

function newPart(prev: CheckupSnapshot | null, now: number, key: "spam" | "empty"): string {
  if (!prev || prev.kind !== "wallet") return "";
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
  if (clear && !changed && prev) {
    return {
      text: `All clear this week for ${short}. Grade ${next.grade}.`,
      allClear: true,
      changed,
    };
  }

  const lines = [heading];
  const title = GRADE_TITLES[next.grade];
  if (prev && prev.kind === "wallet" && prev.grade && prev.grade !== next.grade) {
    lines.push(`Grade ${prev.grade} → ${next.grade} (${title}), score ${next.score}/100`);
  } else if (prev && prev.kind === "wallet" && prev.grade) {
    lines.push(`Grade ${next.grade} (${title}), same as last time. Score ${next.score}/100`);
  } else {
    lines.push(`Grade ${next.grade} (${title}), score ${next.score}/100`);
  }

  if (clear) {
    lines.push("", "All 3 checks are clear.");
    return { text: lines.join("\n"), allClear: true, changed };
  }

  lines.push("", "Needs a look:");
  if (next.delegates > 0) {
    lines.push(
      `• ${plural(next.delegates, "token delegate")}: another address can move these tokens. Revoke any you don't know.`,
    );
  }
  if (next.spam > 0) {
    const rent = typeof next.spamRentSol === "number" && next.spamRentSol > 0 ? ` Their accounts hold ${fmtRentSol(next.spamRentSol)} of refundable rent.` : " Their accounts also hold refundable rent.";
    lines.push(`• ${plural(next.spam, "likely spam token")}${newPart(prev, next.spam, "spam")}. Don't open their links.${rent}`);
  }
  if (next.empty > 0) {
    lines.push(
      `• ${plural(next.empty, "empty token account")}${newPart(prev, next.empty, "empty")}, locking about ${fmtRentSol(next.emptyRentSol)} in rent you can reclaim.`,
    );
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
