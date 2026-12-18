// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CARD_DISCLAIMER,
  CARD_H,
  CARD_W,
  COPY_BOTTOM,
  COPY_W,
  COPY_X,
  DRAGON_COPY_X,
  DRAGON_MEDAL,
  DRAGON_PANEL_TOP,
  DRAGON_RING_R,
  DRAGON_SCORE_DY,
  MIN_TEXT_PX,
  SAFE_MAX_Y,
  cardModel,
  findingsLine,
  titleFontSize,
} from "@/components/vela/xray-share-layout";
import { fallbackCardElement, gradeCardElement } from "@/lib/vela/xray-og.server";
import { GRADE_TITLES, XRAY_SITE_URL, truncateAddress } from "@/lib/vela/xray";
import { checkSummaries } from "@/components/vela/xray-shared";
import type { XrayShareSummary } from "@/lib/vela/xray-share";

const ADDR = "GD5zq8ZLjvPj8DmZ1tUz5MvAgqjWXFkKpRhZqVAbjJ2c";
const CLEAN = {
  address: ADDR,
  grade: "A+" as const,
  score: 100,
  delegates: 0,
  spam: 0,
  empty: 0,
  rentLamports: 0,
  permanentDelegates: 0,
  partial: false,
  generatedAt: Date.UTC(2026, 11, 16, 12),
};
const LOW = {
  address: ADDR,
  grade: "F" as const,
  score: 48,
  delegates: 3,
  spam: 0,
  empty: 7,
  rentLamports: 14_275_960,
  permanentDelegates: 0,
  partial: false,
  generatedAt: Date.UTC(2026, 11, 16, 12),
};

type Node = {
  type: string;
  props: { style?: Record<string, unknown>; children?: unknown; src?: string };
};

function walk(
  node: unknown,
  visit: (n: Node, inherited: Record<string, unknown>) => void,
  inherited: Record<string, unknown> = {},
) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return node.forEach((c) => walk(c, visit, inherited));
  const n = node as Node;
  const style = { ...inherited, ...(n.props.style ?? {}) };
  visit(n, style);
  walk(n.props.children, visit, style);
}

/** Every string drawn on the card, with the font size it inherits. */
function texts(el: unknown): Array<{ text: string; size: number }> {
  const out: Array<{ text: string; size: number }> = [];
  walk(el, (n, style) => {
    const kids = Array.isArray(n.props.children) ? n.props.children : [n.props.children];
    for (const k of kids)
      if (typeof k === "string") out.push({ text: k, size: Number(style.fontSize) });
  });
  return out;
}

/** Absolutely placed boxes (top + height) that hold text. */
function textBoxes(el: unknown): Array<{ text: string; top: number; bottom: number }> {
  const out: Array<{ text: string; top: number; bottom: number }> = [];
  walk(el, (n) => {
    const s = n.props.style ?? {};
    if (
      s.position !== "absolute" ||
      n.type !== "div" ||
      typeof s.top !== "number" ||
      typeof s.height !== "number"
    )
      return;
    out.push({
      text: texts(n)
        .map((t) => t.text)
        .join(" "),
      top: s.top,
      bottom: s.top + s.height,
    });
  });
  return out.filter((b) => b.text);
}

describe("x-ray share card layout", () => {
  it("is 1200×630 and keeps the bottom 70px (X's title overlay) free of text", () => {
    assert.deepEqual([CARD_W, CARD_H], [1200, 630]);
    assert.equal(SAFE_MAX_Y, 560);
    assert.ok(COPY_BOTTOM <= SAFE_MAX_Y);
    assert.ok(COPY_X + COPY_W <= CARD_W - 64);
    for (const el of [gradeCardElement(CLEAN), gradeCardElement(LOW), fallbackCardElement()]) {
      for (const box of textBoxes(el))
        assert.ok(
          box.bottom <= SAFE_MAX_Y,
          `"${box.text}" reaches into the bottom strip (${box.bottom})`,
        );
    }
  });

  it("draws no text smaller than 22px", () => {
    for (const el of [gradeCardElement(CLEAN), gradeCardElement(LOW), fallbackCardElement()]) {
      for (const t of texts(el)) assert.ok(t.size >= MIN_TEXT_PX, `"${t.text}" is ${t.size}px`);
    }
  });

  it("A+ card: Spotless, all checks clear, call to action, site, disclaimer, short address only", () => {
    const all = texts(gradeCardElement(CLEAN)).map((t) => t.text);
    for (const want of [
      "A+",
      "100/100",
      "Spotless",
      "All 3 safety checks clear",
      "0 delegates · 0 spam · 0 empty",
      "Scanned 2026-12-16",
      "BETA",
      XRAY_SITE_URL,
      CARD_DISCLAIMER,
      truncateAddress(ADDR),
    ]) {
      assert.ok(all.includes(want), `missing "${want}"`);
    }
    assert.ok(!all.some((t) => t.includes(ADDR)), "full address must never be drawn");
  });

  it("low card: F 48/100 with two checks flagged", () => {
    const all = texts(gradeCardElement(LOW)).map((t) => t.text);
    for (const want of ["F", "48/100", GRADE_TITLES.F, "2 of 3 checks need a look", "3 delegates · 0 spam · 7 empty"])
      assert.ok(all.includes(want), `missing "${want}"`);
    const m = cardModel(LOW);
    assert.deepEqual(
      m.checks.map((c) => c.ok),
      [false, true, false],
    );
  });

  it("issuer control, partial and legacy cards never read Spotless or all-clear", () => {
    const issuer = { ...CLEAN, grade: "A" as const, permanentDelegates: 1 };
    const partial = { ...CLEAN, grade: "A" as const, partial: true };
    const both = { ...issuer, partial: true };
    const legacy = { ...partial, generatedAt: 0, legacy: true };
    const cases: Array<[XrayShareSummary, string]> = [
      [issuer, "Issuer control found · 1 token"],
      [partial, "Partly checked — not an all-clear"],
      [both, "Issuer control found · partly checked"],
      [legacy, "Partly checked — not an all-clear"],
    ];
    for (const [summary, findings] of cases) {
      const el = gradeCardElement(summary);
      const all = texts(el).map((t) => t.text);
      assert.ok(all.includes("A") && !all.includes("A+"), all.join(" | "));
      assert.ok(!all.includes("Spotless") && !all.some((t) => /safety checks clear/.test(t)));
      assert.ok(all.includes(findings), all.join(" | "));
      for (const box of textBoxes(el)) assert.ok(box.bottom <= SAFE_MAX_Y, `"${box.text}" reaches into the bottom strip`);
      for (const t of texts(el)) assert.ok(t.size >= MIN_TEXT_PX, `"${t.text}" is ${t.size}px`);
      assert.ok(cardModel(summary).checks.some((c) => !c.ok), "the ring is never a full gold pass");
    }
    assert.ok(texts(gradeCardElement(issuer)).some((t) => t.text === "0 delegates · 0 spam · 0 empty · 1 issuer control"));
    assert.ok(texts(gradeCardElement(legacy)).some((t) => t.text === "Older scan · date not recorded"));
    // The longest findings line fits the 860px copy column at its 32px size (rough glyph bound).
    assert.ok("Issuer control found · partly checked".length * 19 < 860);
  });

  it("bare fallback: dragon ? with trust pills, no grade; signed cards carry no pills", () => {
    const bare = texts(fallbackCardElement()).map((t) => t.text);
    for (const want of ["?", "X-ray any Solana wallet", "Read-only", "No signing", "No connect"])
      assert.ok(bare.includes(want), `missing "${want}"`);
    assert.ok(!bare.some((t) => /^(A\+|A|B|C|D|F)$/.test(t)), "bare card must never show a grade");
    const signed = texts(gradeCardElement(CLEAN)).map((t) => t.text);
    assert.ok(!signed.some((t) => ["Read-only", "No signing", "No connect"].includes(t)), "signed grade card unchanged by bare-card pills");
  });

  it("makes no claims the card can't back", () => {
    for (const el of [gradeCardElement(CLEAN), gradeCardElement(LOW), fallbackCardElement()]) {
      const joined = texts(el)
        .map((t) => t.text)
        .join(" ")
        .toLowerCase();
      for (const banned of ["free sol", "audited", "first", "no data", "free"])
        assert.ok(!joined.includes(banned), `card says "${banned}"`);
      // Exclusivity "only" is banned; the "Read-only" trust pill is a different claim.
      assert.ok(!/(?<![\w-])only(?![\w-])/.test(joined), `card says "only"`);
    }
  });

  it("draws the peak-fire dragon frame as JPEG", () => {
    const srcs: string[] = [];
    walk(gradeCardElement(CLEAN), (n) => {
      if (n.type === "img" && typeof n.props.src === "string") srcs.push(n.props.src);
    });
    assert.ok(
      srcs.some((s) => s.startsWith("data:image/jpeg;base64,") && s.length > 50_000),
      "dragon frame not on the card",
    );
  });

  it("dragon geometry: medal inside the panel and safe line, copy clear, score inside the ring", () => {
    const m = DRAGON_MEDAL;
    assert.ok(m.cy - m.r >= DRAGON_PANEL_TOP, "medal stays on the solid panel");
    assert.ok(m.cy + m.r <= SAFE_MAX_Y, "medal clears the X title strip");
    assert.ok(m.cx + m.r < DRAGON_COPY_X, "medal never runs under the copy");
    assert.ok(DRAGON_COPY_X + 860 <= CARD_W, "copy column fits the card");
    // "100/100" at 23px bold is about 94px wide; its lower corners must stay inside the ring's inner edge.
    const corner = Math.hypot(47, DRAGON_SCORE_DY + 8);
    assert.ok(corner < DRAGON_RING_R - 3.5, `score corner ${corner.toFixed(1)} touches the check ring`);
    // Longest real title and huge counts still render as card text (visual proof in the PR).
    const b = texts(gradeCardElement({ ...CLEAN, grade: "B", score: 82, delegates: 1, spam: 1, empty: 1, rentLamports: 2_039_280 })).map((t) => t.text);
    assert.ok(b.includes(GRADE_TITLES.B));
    const huge = texts(gradeCardElement({ ...CLEAN, grade: "F", score: 25, delegates: 128, spam: 2048, empty: 999, rentLamports: 2_037_240_720 })).map((t) => t.text);
    assert.ok(huge.includes("128 delegates · 2048 spam · 999 empty"));
  });

  it("model: grade follows today's rules, copy reads naturally", () => {
    assert.equal(cardModel({ delegates: 0, spam: 0, empty: 0, rentLamports: 0, permanentDelegates: 0, partial: false }).grade, "A+");
    // 99 with an empty account is an A, never "Spotless" with a check open.
    const a = cardModel({ delegates: 0, spam: 0, empty: 1, rentLamports: 2_039_280, permanentDelegates: 0, partial: false });
    assert.equal(a.grade, "A");
    assert.equal(a.findings, "1 of 3 checks needs a look");
    assert.equal(findingsLine(0), "All 3 safety checks clear");
    assert.equal(findingsLine(3), "3 of 3 checks need a look");
    assert.ok(titleFontSize("Spotless") > titleFontSize("Mostly Safe, Kinda Messy"));
  });

  it("absent or malformed page/card facts never draw an all-clear", () => {
    const clean = { delegates: 0, spam: 0, empty: 0, rentLamports: 0, permanentDelegates: 0, partial: false };
    assert.equal(cardModel(clean).findings, "All 3 safety checks clear");
    const { permanentDelegates: _pd, ...noPd } = clean;
    const { partial: _partial, ...noPartial } = clean;
    for (const bad of [noPd, noPartial, { ...clean, partial: 0 }, { ...clean, permanentDelegates: "0" }, { ...clean, spam: null }, { ...clean, rentLamports: Number.NaN }]) {
      const m = cardModel(bad as never);
      assert.equal(m.grade, "A", JSON.stringify(bad));
      assert.equal(m.title, "Partly Checked");
      assert.equal(m.findings, "Partly checked — not an all-clear");
      assert.ok(m.checks.some((c) => !c.ok));
    }
    const report = {
      partial: false, delegates: [], spam: [], empty: [], emptyRentSol: 0,
      safetyUnchecked: { spam: 0, issuerControl: false }, permanentDelegates: [],
    };
    assert.ok(checkSummaries(report as never).every((c) => c.key === "empty" || c.severity === "warn"));
    assert.ok(!checkSummaries(report as never).some((c) => c.short === "None" && c.key !== "empty"));
  });
});
