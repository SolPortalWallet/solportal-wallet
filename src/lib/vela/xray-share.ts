// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray share links: a compact, signed summary of one scan carried in the /xray URL, so link previews
 * (X, Telegram, Discord) can show that wallet's grade card without re-scanning. Pure helpers, no secrets here;
 * signing and verification live in xray-share.server.ts.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { GRADE_TITLES, gradeWallet, type XrayGrade, type XrayReport } from "@/lib/vela/xray";

export type XrayShareSummary = {
  address: string;
  grade: XrayGrade;
  score: number;
  delegates: number;
  spam: number;
  empty: number;
  /** Reclaimable rent across empty accounts, in lamports. */
  rentLamports: number;
};

/** The search params a share link carries (all strings, URL order). `sig` is added by the server. */
export const SHARE_PARAM_KEYS = ["address", "g", "sc", "d", "s", "e", "r", "sig"] as const;
export type XrayShareParams = Partial<Record<(typeof SHARE_PARAM_KEYS)[number], string>>;

const GRADES = Object.keys(GRADE_TITLES) as XrayGrade[];
const MAX_COUNT = 100_000;
const MAX_RENT_LAMPORTS = 1_000_000_000_000;

/** Null when the report has no grade (a never-used address, or a scan that couldn't finish): no share card. */
export function summaryFromReport(report: XrayReport): XrayShareSummary | null {
  if (!report.score || report.kind !== "wallet") return null;
  return {
    address: report.address,
    grade: report.score.grade,
    score: report.score.score,
    delegates: report.delegates.length,
    spam: report.spam.length,
    empty: report.empty.length,
    rentLamports: Math.max(0, Math.round(report.emptyRentSol * 1e9)),
  };
}

/** The exact bytes the HMAC covers. Versioned so the format can change without accepting old forgeries. */
export function canonicalShareString(s: XrayShareSummary): string {
  return ["xray1", s.address, s.grade, s.score, s.delegates, s.spam, s.empty, s.rentLamports].join("|");
}

export function summaryToParams(s: XrayShareSummary): XrayShareParams {
  return {
    address: s.address,
    g: s.grade,
    sc: String(s.score),
    d: String(s.delegates),
    s: String(s.spam),
    e: String(s.empty),
    r: String(s.rentLamports),
  };
}

function int(value: string | undefined, max: number): number | null {
  if (value === undefined || !/^\d{1,13}$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

/**
 * Strictly parses share params. Rejects anything malformed, and anything whose grade/score do not follow from
 * the counts under the current grading rules, so even a correctly signed link can never show an impossible card.
 */
export function parseShareParams(params: XrayShareParams): XrayShareSummary | null {
  const address = params.address?.trim() ?? "";
  if (!isSolanaAddress(address)) return null;
  const grade = params.g as XrayGrade | undefined;
  if (!grade || !GRADES.includes(grade)) return null;
  const score = int(params.sc, 100);
  const delegates = int(params.d, MAX_COUNT);
  const spam = int(params.s, MAX_COUNT);
  const empty = int(params.e, MAX_COUNT);
  const rentLamports = int(params.r, MAX_RENT_LAMPORTS);
  if (score === null || delegates === null || spam === null || empty === null || rentLamports === null) return null;
  const expected = gradeWallet({ delegates, spam, empty });
  // Links signed before Spotless required all checks clear may carry "A+" where the rules now give "A".
  const legacySpotless = grade === "A+" && expected.grade === "A" && score >= 95;
  if (expected.score !== score || (expected.grade !== grade && !legacySpotless)) return null;
  return { address, grade, score, delegates, spam, empty, rentLamports };
}

/** Pulls only the share keys out of any search object (router search, URLSearchParams entries). */
export function pickShareParams(search: Record<string, unknown>): XrayShareParams {
  const out: XrayShareParams = {};
  for (const key of SHARE_PARAM_KEYS) {
    const value = search[key];
    if (typeof value === "string" && value) out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = String(value);
  }
  return out;
}

export function shareQuery(params: XrayShareParams): string {
  const q = new URLSearchParams();
  for (const key of SHARE_PARAM_KEYS) {
    const value = params[key];
    if (value) q.set(key, value);
  }
  return q.toString();
}

/** Public origin share links point at, whichever deployment made them (previews included), so the card verifies there. */
export const XRAY_SHARE_ORIGIN = "https://app.solportalwallet.com";

/** The public share link for these params: https://app.solportalwallet.com/xray?… (same query and sig). */
/**
 * Bumped whenever the share card's look changes. X caches link cards per URL, so a new value
 * makes fresh shares fetch the new card. Not signed; the og route and page ignore it.
 */
export const SHARE_CARD_VERSION = "3";
/**
 * Static link-preview image for the bare /xray page (also the og route's last-resort fallback). Bump the ?v= when
 * public/og/xray.png changes (scripts/gen-xray-page-og.ts) so X and other crawlers fetch the new image.
 */
export const XRAY_PAGE_OG_PATH = "/og/xray.png?v=3";

/**
 * Verified signed links get NO canonical: a bare one tells unfurlers to scrape the unsigned page and
 * lose the grade card, and a signed one would publish the full address, counts and signature as the
 * indexable URL. The signed og:url still names the card. The bare page keeps its own canonical.
 */
export function xrayCanonicalLinks(hasVerifiedShare: boolean): Array<{ rel: string; href: string }> {
  return hasVerifiedShare ? [] : [{ rel: "canonical", href: `${XRAY_SHARE_ORIGIN}/xray` }];
}

export function shareUrl(params: XrayShareParams): string {
  const query = shareQuery(params);
  return `${XRAY_SHARE_ORIGIN}/xray${query ? `?${query}&v=${SHARE_CARD_VERSION}` : ""}`;
}

/** Link-preview title: the grade, then an invitation to check your own. Low grades show the score too. */
export function shareOgTitle(s: Pick<XrayShareSummary, "grade" | "score">): string {
  if (s.grade === "A+" || s.grade === "A") return `This wallet scored ${s.grade} on SolPortal X-ray. What's yours?`;
  const ask = s.grade === "B" || s.grade === "C" ? "What's yours?" : "Would yours pass?";
  return `This wallet scored ${s.grade} (${s.score}/100) on SolPortal X-ray. ${ask}`;
}

export function shareOgDescription(s: XrayShareSummary): string {
  const parts = [
    s.delegates ? `${s.delegates} risky delegate${s.delegates === 1 ? "" : "s"}` : "no risky delegates",
    s.spam ? `${s.spam} spam token${s.spam === 1 ? "" : "s"}` : "no spam",
    s.empty ? `${s.empty} empty account${s.empty === 1 ? "" : "s"}` : "no empty accounts",
  ];
  return `${GRADE_TITLES[s.grade]}: ${parts.join(", ")}. X-ray any Solana wallet free.`;
}
