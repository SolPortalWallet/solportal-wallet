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
import { GRADE_TITLES, gradeWallet, type XrayGrade } from "@/lib/vela/xray";

export const CARD_W = 1200;
export const CARD_H = 630;
/** Height of the strip X covers with the post title. */
export const SAFE_BOTTOM = 70;
export const SAFE_MAX_Y = CARD_H - SAFE_BOTTOM;
export const MIN_TEXT_PX = 22;

export const CARD_DISCLAIMER = "A guide, not a security guarantee";
/** Centre line of the disclaimer, right-aligned under the address chip. */
export const DISCLAIMER_CY = 124;
export const CARD_CTA = "What's your wallet's grade?";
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

export type CardCounts = { delegates: number; spam: number; empty: number; rentLamports: number };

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
  if (issues <= 0) return `All ${total} safety checks clear`;
  return `${issues} of ${total} checks ${issues === 1 ? "needs" : "need"} a look`;
}

/**
 * Everything the card shows for one scan, from bare counts. Grade and score follow today's rules (never "Spotless"
 * while a check is open), the same as the report page; a signed link's counts always reproduce its score.
 */
export function cardModel(counts: CardCounts): CardModel {
  const { grade, score } = gradeWallet(counts);
  const summaries = checkSummariesFromCounts({
    ...counts,
    emptyRentSol: counts.rentLamports / 1e9,
  });
  const issues = summaries.filter((s) => s.severity !== "ok");
  const worst = issues[0]?.severity;
  const title = GRADE_TITLES[grade];
  return {
    grade,
    score,
    color: GRADE_COLOR[grade] ?? CARD_GOLD,
    title,
    titleSize: titleFontSize(title),
    findings: findingsLine(issues.length, summaries.length),
    findingsColor: worst ? SEVERITY_COLOR[worst] : SEVERITY_COLOR.ok,
    checks: summaries.map((s) => ({
      label: s.label,
      ok: s.severity === "ok",
      color: SEVERITY_COLOR[s.severity],
    })),
    gradeSize: gradeFontSize(grade),
  };
}
