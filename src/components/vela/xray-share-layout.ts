// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray share card (1200×630): layout and copy shared by the server link-preview renderer
 * (lib/vela/xray-og.server.ts) and the in-app "Save card image" canvas (xray-share-card.ts). Pure and unit-tested.
 *
 * X draws the post title as white text across the bottom of a large card, so the bottom SAFE_BOTTOM px carry
 * nothing that has to be read. No text on the card is smaller than MIN_TEXT_PX, so it stays legible on a phone.
 */
import {
  GRADE_COLOR,
  SEVERITY_COLOR,
  checkSummariesFromCounts,
} from "@/components/vela/xray-shared";
import {
  MEDAL_CX,
  MEDAL_CY,
  MEDAL_H,
  MEDAL_W,
  type MedalCheck,
} from "@/components/vela/xray-medal";
import { gradeWallet, isXrayCount, xrayTitle, type XrayGrade } from "@/lib/vela/xray";

export const CARD_W = 1200;
export const CARD_H = 630;
/** Height of the strip X covers with the post title. */
export const SAFE_BOTTOM = 70;
export const SAFE_MAX_Y = CARD_H - SAFE_BOTTOM;
export const MIN_TEXT_PX = 22;

export const CARD_DISCLAIMER = "A guide, not a security guarantee";
/** Centre line of the disclaimer, right-aligned under the address chip. */
export const DISCLAIMER_CY = 124;
// Dragon card deliberately drops the old "What's your wallet's grade?" CTA: creature, grade and site URL carry it.
export const CARD_GOLD = "#e0b86a";
export const CARD_FG = "#f4efe6";
export const CARD_MUTED = "#c9c0b0";

/** Medal placement on the card: artwork scaled to MEDAL_SCALE, its box ending at the safe line. */
export const MEDAL_SCALE = 0.8;
export const MEDAL_BOX = {
  left: 44,
  top: SAFE_MAX_Y - Math.round(MEDAL_H * MEDAL_SCALE) + 6,
  width: Math.round(MEDAL_W * MEDAL_SCALE),
  height: Math.round(MEDAL_H * MEDAL_SCALE),
};
/** A point in the medal artwork's own pixels, on the card. */
export function medalToCard(x: number, y: number): { x: number; y: number } {
  return { x: MEDAL_BOX.left + x * MEDAL_SCALE, y: MEDAL_BOX.top + y * MEDAL_SCALE };
}
/** Grade letter and score line positions (artwork px), matching the in-app ScoreMedal overlay. */
export const GRADE_ART_Y = 352;
export const SCORE_ART_Y = 447;
export const MEDAL_CENTER = medalToCard(MEDAL_CX, MEDAL_CY);

/** Right column: copy block, vertically centred between the header and the safe line. */
export const COPY_X = 600;
export const COPY_RIGHT = 64;
export const COPY_W = CARD_W - COPY_RIGHT - COPY_X;
/** Starts below the disclaimer line under the address chip. */
export const COPY_TOP = 142;
export const COPY_BOTTOM = SAFE_MAX_Y - 8;

export type CardCounts = {
  delegates: number;
  spam: number;
  empty: number;
  rentLamports: number;
  permanentDelegates: number;
  /** A grade-relevant safety check was unfinished (legacy links always read true). */
  partial: boolean;
};

export type CardModel = {
  grade: XrayGrade;
  score: number;
  color: string;
  title: string;
  /** Title font size, picked so the longest titles still fit in two lines. */
  titleSize: number;
  findings: string;
  findingsColor: string;
  checks: MedalCheck[];
  gradeSize: number;
};

/** Grade letter size on the flame: one character fills more, two ("A+") a little less. */
export function gradeFontSize(grade: string): number {
  return grade.length > 1 ? 120 : 140;
}

export function titleFontSize(title: string): number {
  if (title.length <= 9) return 92;
  if (title.length <= 14) return 76;
  return 62;
}

export function findingsLine(issues: number, total = 3): string {
  if (!isXrayCount(issues) || !isXrayCount(total) || total === 0 || issues > total) return "Partly checked — not an all-clear";
  if (issues === 0) return `All ${total} safety checks clear`;
  return `${issues} of ${total} checks ${issues === 1 ? "needs" : "need"} a look`;
}

/**
 * Everything the card shows for one scan, from bare counts. Grade and score follow today's rules (never "Spotless"
 * while a check is open or unfinished), the same as the report page; a signed link's counts always reproduce its score.
 */
export function cardModel(rawCounts: CardCounts): CardModel {
  // Every card fact is required here: absent/malformed is partly checked, never a clean zero/false.
  const raw = (rawCounts ?? {}) as CardCounts;
  const unknown =
    !isXrayCount(raw.delegates) || !isXrayCount(raw.spam) || !isXrayCount(raw.empty) ||
    !isXrayCount(raw.rentLamports) || !isXrayCount(raw.permanentDelegates) || typeof raw.partial !== "boolean";
  const count = (v: number) => (isXrayCount(v) ? v : 0);
  const counts: CardCounts = {
    delegates: count(raw.delegates), spam: count(raw.spam), empty: count(raw.empty),
    rentLamports: count(raw.rentLamports), permanentDelegates: count(raw.permanentDelegates),
    partial: unknown || raw.partial === true,
  };
  const { grade, score } = gradeWallet(counts);
  const summaries = checkSummariesFromCounts({
    ...counts,
    emptyRentSol: counts.rentLamports / 1e9,
    // The signed summary carries one unfinished-safety flag, so the card warns on the token-detail
    // check rather than drawing a full gold ring; the page keeps the per-check detail.
    spamUnchecked: counts.partial,
  });
  const issues = summaries.filter((s) => s.severity !== "ok");
  const worst = issues[0]?.severity;
  const title = xrayTitle(grade, counts);
  const pd = counts.permanentDelegates;
  const findings =
    pd && counts.partial
      ? "Issuer control found · partly checked"
      : pd
        ? `Issuer control found · ${pd} token${pd === 1 ? "" : "s"}`
        : counts.partial
          ? "Partly checked — not an all-clear"
          : findingsLine(issues.length, summaries.length);
  return {
    grade,
    score,
    color: GRADE_COLOR[grade] ?? CARD_GOLD,
    title,
    titleSize: titleFontSize(title),
    findings,
    findingsColor: worst ? SEVERITY_COLOR[worst] : counts.partial ? SEVERITY_COLOR.warn : SEVERITY_COLOR.ok,
    checks: summaries.map((s) => ({
      label: s.label,
      ok: s.severity === "ok",
      color: SEVERITY_COLOR[s.severity],
    })),
    gradeSize: gradeFontSize(grade),
  };
}

/** Dragon card: peak-fire scene above, solid grade panel below; all words still clear SAFE_MAX_Y. */
export const DRAGON_PANEL_TOP = 372;
export const DRAGON_MEDAL = { cx: 150, cy: 466, r: 88 } as const;
export const DRAGON_COPY_X = 278;
export const DRAGON_RING_R = 68;
/** Score centre below medal centre; 34 keeps "100/100" corners inside the check ring (42 touched it). */
export const DRAGON_SCORE_DY = 34;

export function countsLine(c: CardCounts): string {
  const show = (v: number) => (isXrayCount(v) ? String(v) : "—");
  const issuer = isXrayCount(c?.permanentDelegates) && c.permanentDelegates ? ` · ${c.permanentDelegates} issuer control` : "";
  return `${show(c?.delegates)} delegates · ${show(c?.spam)} spam · ${show(c?.empty)} empty${issuer}`;
}

/** Shared engraved coin (shapes only; each renderer draws grade/score in its real fonts). */
export function dragonMedalSvg(checks: MedalCheck[]): string {
  const r = DRAGON_MEDAL.r;
  const c = r;
  const ring = DRAGON_RING_R;
  const circumference = 2 * Math.PI * ring;
  const arcs = checks.map((check, i) => {
    const len = circumference / 3 - 14;
    return `<circle cx="${c}" cy="${c}" r="${ring}" fill="none" stroke="${check.color}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${len} ${circumference - len}" transform="rotate(${-90 + i * 120 + 6} ${c} ${c})"/>`;
  }).join("");
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i * Math.PI) / 30;
    const x1 = c + Math.cos(a) * 78, y1 = c + Math.sin(a) * 78;
    const x2 = c + Math.cos(a) * 83, y2 = c + Math.sin(a) * 83;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#aa803e" stroke-width="2"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r * 2}" height="${r * 2}" viewBox="0 0 ${r * 2} ${r * 2}"><defs><radialGradient id="coin"><stop offset="0" stop-color="#6b4d20"/><stop offset="0.62" stop-color="#3a2a12"/><stop offset="1" stop-color="#171008"/></radialGradient></defs><circle cx="${c}" cy="${c + 4}" r="${r - 3}" fill="#000" opacity="0.75"/><circle cx="${c}" cy="${c}" r="${r - 3}" fill="url(#coin)" stroke="#785623" stroke-width="4"/><circle cx="${c}" cy="${c}" r="${r - 10}" fill="none" stroke="${CARD_GOLD}" stroke-width="2.5"/>${ticks}${arcs}</svg>`;
}
