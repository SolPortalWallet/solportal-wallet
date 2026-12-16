// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray share links: a compact, signed summary of one scan carried in the /xray URL, so link previews
 * (X, Telegram, Discord) can show that wallet's grade card without re-scanning. Pure helpers, no secrets here;
 * signing and verification live in xray-share.server.ts.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { GRADE_TITLES, capSpotless, gradeWallet, isXrayCount, permanentDelegateCount, xraySafetyPartial, xrayTitle, type XrayGrade, type XrayReport } from "@/lib/vela/xray";

export type XrayShareSummary = {
  address: string;
  grade: XrayGrade;
  score: number;
  delegates: number;
  spam: number;
  empty: number;
  /** Reclaimable rent across empty accounts, in lamports. */
  rentLamports: number;
  /** Distinct held mints with a Token-2022 permanent delegate. */
  permanentDelegates: number;
  /** A grade-relevant safety check was unfinished. Legacy links (below) always read true. */
  partial: boolean;
  /** When the scan ran (ms). 0 only for a legacy link, which carried no date. */
  generatedAt: number;
  /** Signed before the summary carried permanent delegates / partial / date. Never shown clean. */
  legacy?: boolean;
};

/** The search params a share link carries (all strings, URL order). `sig` is added by the server. */
export const SHARE_PARAM_KEYS = ["address", "g", "sc", "d", "s", "e", "r", "pd", "pt", "ts", "sig"] as const;
export type XrayShareParams = Partial<Record<(typeof SHARE_PARAM_KEYS)[number], string>>;

const GRADES = Object.keys(GRADE_TITLES) as XrayGrade[];
const MAX_COUNT = 100_000;
const MAX_RENT_LAMPORTS = 1_000_000_000_000;
const MAX_GENERATED_AT = 4_102_444_800_000; // 2100-01-01

/** Null when the report has no grade (a never-used address, or a scan that couldn't finish): no share card. */
export function summaryFromReport(report: XrayReport): XrayShareSummary | null {
  if (!report?.score || report.kind !== "wallet") return null;
  // Malformed safety flags/issuer rows become partial below; malformed row lists or dates get no card at all.
  if (!Array.isArray(report.delegates) || !Array.isArray(report.spam) || !Array.isArray(report.empty)) return null;
  if (typeof report.emptyRentSol !== "number" || !Number.isFinite(report.emptyRentSol) || report.emptyRentSol < 0) return null;
  if (!isXrayCount(report.generatedAt) || report.generatedAt === 0 || report.generatedAt > MAX_GENERATED_AT) return null;
  const counts = {
    delegates: report.delegates.length,
    spam: report.spam.length,
    empty: report.empty.length,
    permanentDelegates: permanentDelegateCount(report.permanentDelegates),
    partial: xraySafetyPartial(report),
  };
  // Re-graded under today's rules, so a report cached before the caps existed cannot be signed clean.
  const graded = gradeWallet(counts);
  return {
    address: report.address,
    grade: graded.grade,
    score: graded.score,
    ...counts,
    rentLamports: Math.max(0, Math.round(report.emptyRentSol * 1e9)),
    generatedAt: report.generatedAt,
  };
}

/**
 * The exact bytes the HMAC covers. Versioned so the format can change without accepting old forgeries:
 * xray2 signs the permanent-delegate count, the unfinished-safety-check flag and the scan time too, so a
 * card can never drop them. xray1 is read only to verify links signed before those facts existed.
 */
export function canonicalShareString(s: XrayShareSummary): string {
  if (s.legacy) return ["xray1", s.address, s.grade, s.score, s.delegates, s.spam, s.empty, s.rentLamports].join("|");
  return ["xray2", s.address, s.grade, s.score, s.delegates, s.spam, s.empty, s.rentLamports, s.permanentDelegates, s.partial ? 1 : 0, s.generatedAt].join("|");
}

export function summaryToParams(s: XrayShareSummary): XrayShareParams {
  const base: XrayShareParams = {
    address: s.address,
    g: s.grade,
    sc: String(s.score),
    d: String(s.delegates),
    s: String(s.spam),
    e: String(s.empty),
    r: String(s.rentLamports),
  };
  return s.legacy ? base : { ...base, pd: String(s.permanentDelegates), pt: s.partial ? "1" : "0", ts: String(s.generatedAt) };
}

/** "Scanned 2026-12-16" (UTC), or the honest legacy wording when the link carried no date. */
export function shareScanDate(s: Pick<XrayShareSummary, "generatedAt" | "legacy">): string {
  return isXrayCount(s?.generatedAt) && s.generatedAt > 0 && s.generatedAt <= MAX_GENERATED_AT
    ? `Scanned ${new Date(s.generatedAt).toISOString().slice(0, 10)}`
    : "Older scan · date not recorded";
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
  const carried = [params.pd, params.pt, params.ts].filter((v) => v !== undefined).length;
  if (carried === 0) {
    // A link signed before permanent delegates / partial / date were carried. Those facts are unknown,
    // not clean: it verifies against its old signature, then the verifier caps it as partly checked.
    const expected = gradeWallet({ delegates, spam, empty });
    // Links signed before Spotless required all checks clear may carry "A+" where the rules now give "A".
    const legacySpotless = grade === "A+" && expected.grade === "A" && score >= 95;
    if (expected.score !== score || (expected.grade !== grade && !legacySpotless)) return null;
    return { address, grade, score, delegates, spam, empty, rentLamports, permanentDelegates: 0, partial: true, generatedAt: 0, legacy: true };
  }
  if (carried !== 3 || (params.pt !== "0" && params.pt !== "1")) return null;
  const permanentDelegates = int(params.pd, MAX_COUNT);
  const generatedAt = int(params.ts, MAX_GENERATED_AT);
  if (permanentDelegates === null || generatedAt === null || generatedAt === 0) return null;
  const partial = params.pt === "1";
  const expected = gradeWallet({ delegates, spam, empty, permanentDelegates, partial });
  if (expected.score !== score || expected.grade !== grade) return null;
  return { address, grade, score, delegates, spam, empty, rentLamports, permanentDelegates, partial, generatedAt };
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
export const SHARE_CARD_VERSION = "4";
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

/** Display limits for a summary: absent/malformed partial or issuer facts are unknown and cap A+. */
function shownLimits(s: Partial<Pick<XrayShareSummary, "grade" | "partial" | "permanentDelegates">>, countsUnknown = false) {
  const permanentDelegates = isXrayCount(s?.permanentDelegates) ? s.permanentDelegates : 0;
  const partial = countsUnknown || typeof s?.partial !== "boolean" || !isXrayCount(s?.permanentDelegates) || s.partial;
  const base = s?.grade && s.grade in GRADE_TITLES ? s.grade : "A";
  return { grade: capSpotless(base, (partial ? 1 : 0) + (permanentDelegates ? 1 : 0)), partial, permanentDelegates };
}

/** Link-preview title: the grade, its limits, then an invitation to check your own. Low grades show the score too. */
export function shareOgTitle(s: Pick<XrayShareSummary, "grade" | "score"> & Partial<Pick<XrayShareSummary, "partial" | "permanentDelegates">>): string {
  const scoreValid = isXrayCount(s?.score) && s.score <= 100;
  const { grade, partial, permanentDelegates } = shownLimits(s, !scoreValid);
  const limit = partial ? " (partly checked)" : permanentDelegates ? " (issuer control found)" : "";
  if (grade === "A+" || grade === "A") return `This wallet scored ${grade}${limit} on SolPortal X-ray. What's yours?`;
  const ask = grade === "B" || grade === "C" ? "What's yours?" : "Would yours pass?";
  return `This wallet scored ${grade} (${scoreValid ? s.score : "—"}/100)${limit} on SolPortal X-ray. ${ask}`;
}

export function shareOgDescription(s: XrayShareSummary): string {
  const countsUnknown = !isXrayCount(s?.delegates) || !isXrayCount(s?.spam) || !isXrayCount(s?.empty) || !isXrayCount(s?.rentLamports);
  const { grade, partial: isPartial, permanentDelegates } = shownLimits(s, countsUnknown);
  const parts = [
    !isXrayCount(s?.delegates) ? "delegates partly checked" : s.delegates ? `${s.delegates} risky delegate${s.delegates === 1 ? "" : "s"}` : "no risky delegates",
    ...(permanentDelegates ? [`issuer control on ${permanentDelegates} token${permanentDelegates === 1 ? "" : "s"}`] : []),
    !isXrayCount(s?.spam) ? "spam partly checked" : s.spam ? `${s.spam} spam token${s.spam === 1 ? "" : "s"}` : isPartial ? "spam partly checked" : "no spam",
    !isXrayCount(s?.empty) ? "empty accounts partly checked" : s.empty ? `${s.empty} empty account${s.empty === 1 ? "" : "s"}` : "no empty accounts",
  ];
  const partial = isPartial ? " Partly checked — some token details could not be read, so this is not an all-clear." : "";
  return `${xrayTitle(grade, { partial: isPartial, permanentDelegates })}: ${parts.join(", ")}.${partial} ${shareScanDate(s)}. X-ray any Solana wallet free.`;
}
