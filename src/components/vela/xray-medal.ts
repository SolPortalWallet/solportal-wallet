// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet X-ray flame medal: artwork geometry and the per-check ring layout (pure, unit-tested). */

/** Medal geometry in its own 640x576 box (the coin is drawn in xray-view; the share card keeps the webp). */
export const MEDAL_W = 640;
export const MEDAL_H = 576;
export const MEDAL_CX = 320;
export const MEDAL_CY = 318; // centre of the dark disc behind the flame
export const CHECK_RING_R = 142; // just inside the dark disc (r≈160), clear of the engraved rim
export const CHECK_RING_STROKE = 10;
/** Gap at the bottom of the check ring so the "NN/100" line never touches it. */
export const CHECK_RING_BOTTOM_GAP = 84;
const CHECK_SEGMENT_GAP = 9;

export type MedalCheck = { label: string; ok: boolean; color: string };

/** Point on the check ring, `deg` clockwise from 12 o'clock. */
export function ringPoint(deg: number, r = CHECK_RING_R): { x: number; y: number } {
  const a = ((deg - 90) * Math.PI) / 180;
  return { x: MEDAL_CX + r * Math.cos(a), y: MEDAL_CY + r * Math.sin(a) };
}

/**
 * N arc segments laid clockwise from the bottom-left to the bottom-right, leaving the bottom open for the score.
 */
export function checkSegments(n: number): { start: number; end: number; mid: number }[] {
  if (n <= 0) return [];
  const from = 180 + CHECK_RING_BOTTOM_GAP / 2;
  const sweep = 360 - CHECK_RING_BOTTOM_GAP;
  const each = (sweep - CHECK_SEGMENT_GAP * (n - 1)) / n;
  return Array.from({ length: n }, (_, i) => {
    const start = from + i * (each + CHECK_SEGMENT_GAP);
    const end = start + each;
    return { start, end, mid: (start + end) / 2 };
  });
}

export function arcPath(start: number, end: number): string {
  const p0 = ringPoint(start);
  const p1 = ringPoint(end);
  const large = end - start > 180 ? 1 : 0;
  return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${CHECK_RING_R} ${CHECK_RING_R} 0 ${large} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
}

/**
 * Engraved-gold coin tone per grade (Joe, 2026-12-15: the website gold medal, not teal-green).
 * Gold never softens a bad grade: C/D/F stay warm warning colours and the letter stays exact.
 */
const MEDAL_GRADE_COLOR: Record<string, string> = {
  "A+": "#f6dea2",
  A: "#e8c37c",
  B: "#e0b86a",
  C: "#f0a34e",
  D: "#ff8a4a",
  F: "#ff6b4a",
};

export function medalGradeColor(grade: string): string {
  return MEDAL_GRADE_COLOR[grade] ?? "#e0b86a";
}

/** The exact real score the medal counts to, rounded and kept inside the printed 0-100. */
export function medalTarget(score: number): number {
  return Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
}
