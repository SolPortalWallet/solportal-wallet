// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray link-preview image (1200×630 PNG), rendered server-side with satori (element → SVG) and
 * @resvg/resvg-js (SVG → PNG) directly. (It used @vercel/og, whose 0.x line pins a satori with improper SVG
 * escaping, GHSA-wx4j-mvgx-mqwp.)
 * Mirrors the canvas share card in components/vela/xray-share-card.ts; both take their layout and copy from
 * components/vela/xray-share-layout.ts. Only a verified share summary gets a grade card; anything else gets the
 * branded "X-ray any Solana wallet" card, so nobody can forge a grade.
 *
 * Elements are plain { type, props } objects (what satori consumes) so this file stays JSX-free and testable
 * under node --test. Static shapes (background, grid, frame) are one inline SVG, the medal is the PNG artwork with an
 * SVG overlay for the check ring; all text is satori text.
 */
import type { ReactNode } from "react";
import type { Resvg as ResvgClass } from "@resvg/resvg-js";
import type satoriFn from "satori";
import { CHECK_RING_STROKE, MEDAL_CX, MEDAL_H, MEDAL_W, arcPath, checkSegments, ringPoint, type MedalCheck } from "@/components/vela/xray-medal";
import {
  CARD_CTA,
  CARD_DISCLAIMER,
  CARD_FG,
  CARD_GOLD,
  CARD_H,
  CARD_MUTED,
  CARD_W,
  COPY_BOTTOM,
  COPY_TOP,
  COPY_W,
  COPY_X,
  DISCLAIMER_CY,
  GRADE_ART_Y,
  MEDAL_BOX,
  MEDAL_CENTER,
  MIN_TEXT_PX,
  SCORE_ART_Y,
  cardModel,
  medalToCard,
} from "@/components/vela/xray-share-layout";
import { XRAY_SITE_URL, truncateAddress } from "@/lib/vela/xray";
import { OG_FONTS_B64, OG_LOGO_DATA_URL, OG_MEDAL_DATA_URL } from "@/lib/vela/xray-og-assets";
import type { XrayShareSummary } from "@/lib/vela/xray-share";

export const OG_W = CARD_W;
export const OG_H = CARD_H;
/** Signed cards never change for the same URL. */
export const OG_CACHE_SIGNED = "public, max-age=31536000, s-maxage=31536000, immutable";
/** The fallback may later be replaced by a real card for the same URL (e.g. after a key rotation fix). */
export const OG_CACHE_FALLBACK = "public, max-age=3600, s-maxage=86400";

const SANS = "Outfit";
const MONO = "IBM Plex Mono";
const GOLD = CARD_GOLD;
const FG = CARD_FG;
const MUTED = CARD_MUTED;
const PAD = 64;

type El = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };

function h(type: string, props: Record<string, unknown>, ...children: unknown[]): El {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { ...props, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
}

/** Absolutely positioned single-line text, vertically centred on `cy`. */
function text(
  value: string,
  o: { x?: number; right?: number; cy: number; size: number; weight: number; color: string; font?: string; width?: number; letterSpacing?: number },
): El {
  const height = Math.round(o.size * 1.5);
  return h(
    "div",
    {
      style: {
        position: "absolute",
        top: o.cy - height / 2,
        ...(o.right !== undefined ? { right: o.right, justifyContent: "flex-end" } : { left: o.x }),
        ...(o.width ? { width: o.width } : {}),
        height,
        display: "flex",
        alignItems: "center",
        fontFamily: o.font ?? SANS,
        fontSize: o.size,
        fontWeight: o.weight,
        color: o.color,
        letterSpacing: o.letterSpacing ?? 0,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      },
    },
    value,
  );
}

function hexA(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}


const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

/** Background, glows, faint grid and frame. The glow sits behind the medal in the grade colour. */
function backdropSvg(color: string): string {
  const m = MEDAL_CENTER;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_W}" height="${OG_H}" viewBox="0 0 ${OG_W} ${OG_H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14110d"/><stop offset="0.55" stop-color="#0a0908"/><stop offset="1" stop-color="#050506"/></linearGradient>
    <radialGradient id="g1" cx="${m.x}" cy="${m.y}" r="380" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${color}" stop-opacity="0.26"/><stop offset="0.5" stop-color="${color}" stop-opacity="0.08"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="1080" cy="0" r="560" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${GOLD}" stop-opacity="0.13"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40.5 0V40M0 0.5H40" stroke="${GOLD}" stroke-opacity="0.04" stroke-width="1"/></pattern>
  </defs>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#bg)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#grid)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#g1)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#g2)"/>
  <rect x="20.75" y="20.75" width="${OG_W - 41.5}" height="${OG_H - 41.5}" rx="28" fill="none" stroke="${GOLD}" stroke-opacity="0.28" stroke-width="1.5"/>
</svg>`;
}

/**
 * Overlay in the medal artwork's own coordinates: a dark pool under the grade so it reads on the gold flame, and
 * one ring segment per check (lit in the grade colour with a check when passed, severity colour with ! when not),
 * the same geometry as the in-app ScoreMedal. `checks` empty = unlit tracks only (the fallback card).
 */
export function medalOverlaySvg(color: string, checks: MedalCheck[], slots = checks.length || 3): string {
  const segs = checkSegments(slots);
  const tracks = segs
    .map((sg) => `<path d="${arcPath(sg.start, sg.end)}" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="${CHECK_RING_STROKE}" stroke-linecap="round"/>`)
    .join("");
  const lit = checks
    .map((check, i) => {
      const sg = segs[i];
      if (!sg) return "";
      const c = check.ok ? color : check.color;
      const p = ringPoint(sg.mid);
      const mark = check.ok
        ? `<path d="M ${p.x - 9} ${p.y + 0.5} l 6 6.5 l 12 -13" fill="none" stroke="${c}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="M ${p.x} ${p.y - 10} v 11 M ${p.x} ${p.y + 9} v 0.5" fill="none" stroke="${c}" stroke-width="5" stroke-linecap="round"/>`;
      return `<path d="${arcPath(sg.start, sg.end)}" fill="none" stroke="${c}" stroke-opacity="0.55" stroke-width="${CHECK_RING_STROKE + 10}" stroke-linecap="round" filter="url(#glow)"/>
        <path d="${arcPath(sg.start, sg.end)}" fill="none" stroke="${c}" stroke-width="${CHECK_RING_STROKE + 2}" stroke-linecap="round"/>
        <circle cx="${p.x}" cy="${p.y}" r="20" fill="#0b0a08" stroke="${c}" stroke-width="4.5"/>${mark}`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${MEDAL_W}" height="${MEDAL_H}" viewBox="0 0 ${MEDAL_W} ${MEDAL_H}">
  <defs>
    <radialGradient id="pool"><stop offset="0" stop-color="#000" stop-opacity="0.9"/><stop offset="0.55" stop-color="#000" stop-opacity="0.72"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <filter id="glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="7"/></filter>
  </defs>
  <ellipse cx="${MEDAL_CX}" cy="${GRADE_ART_Y + 4}" rx="140" ry="118" fill="url(#pool)"/>
  ${tracks}${lit}
</svg>`;
}

function header(address: string | null): El[] {
  const els: El[] = [
    h("img", { src: OG_LOGO_DATA_URL, width: 52, height: 52, style: { position: "absolute", left: PAD, top: 44, width: 52, height: 52, borderRadius: 26 } }),
    h(
      "div",
      { style: { position: "absolute", left: PAD + 66, top: 49, height: 42, display: "flex", alignItems: "center", fontFamily: SANS, fontSize: 30 } },
      h("span", { style: { color: FG, fontWeight: 600 } }, "SolPortal"),
      h("span", { style: { color: MUTED, fontWeight: 400, marginLeft: 12 } }, "Wallet X-ray"),
      h(
        "div",
        {
          style: {
            marginLeft: 14,
            height: 34,
            padding: "0 12px",
            display: "flex",
            alignItems: "center",
            borderRadius: 17,
            background: "rgba(224,184,106,0.14)",
            border: "1px solid rgba(224,184,106,0.5)",
            color: GOLD,
            fontFamily: MONO,
            fontSize: MIN_TEXT_PX,
            fontWeight: 500,
            letterSpacing: 1,
          },
        },
        "BETA",
      ),
    ),
  ];
  if (address) {
    els.push(
      h(
        "div",
        {
          style: {
            position: "absolute",
            right: PAD,
            top: 46,
            height: 48,
            padding: "0 20px",
            display: "flex",
            alignItems: "center",
            borderRadius: 24,
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(224,184,106,0.3)",
            color: FG,
            fontFamily: MONO,
            fontSize: 24,
            fontWeight: 500,
          },
        },
        truncateAddress(address),
      ),
    );
  }
  els.push(text(CARD_DISCLAIMER, { right: PAD, cy: address ? DISCLAIMER_CY : 70, size: MIN_TEXT_PX, weight: 400, color: MUTED }));
  return els;
}

function frame(backdrop: string, children: El[]): El {
  return h(
    "div",
    { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#0a0908" } },
    h("img", { src: svgUri(backdrop), width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
    ...children,
  );
}

/** The flame medal with its overlay, the big glowing mark on the flame, and the line under it. */
function medal(o: { color: string; checks: MedalCheck[]; mark: string; markSize: number; markColor: string; under: string | null }): El[] {
  const box = { position: "absolute", left: MEDAL_BOX.left, top: MEDAL_BOX.top, width: MEDAL_BOX.width, height: MEDAL_BOX.height } as const;
  const g = medalToCard(MEDAL_CX, GRADE_ART_Y);
  const u = medalToCard(MEDAL_CX, SCORE_ART_Y);
  const els: El[] = [
    h("img", { src: OG_MEDAL_DATA_URL, width: MEDAL_BOX.width, height: MEDAL_BOX.height, style: box }),
    h("img", { src: svgUri(medalOverlaySvg(o.color, o.checks)), width: MEDAL_BOX.width, height: MEDAL_BOX.height, style: box }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: g.x - 150,
          top: g.y - 90,
          width: 300,
          height: 180,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: SANS,
          fontWeight: 700,
          fontSize: o.markSize,
          lineHeight: 1,
          letterSpacing: -3,
          color: o.markColor,
          textShadow: `0 0 26px ${hexA(o.markColor, 0.85)}, 0 4px 14px rgba(0,0,0,0.95)`,
        },
      },
      o.mark,
    ),
  ];
  if (o.under) {
    els.push(
      h(
        "div",
        {
          style: {
            position: "absolute",
            left: u.x - 110,
            top: u.y - 22,
            width: 220,
            height: 44,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: SANS,
            fontWeight: 700,
            fontSize: 32,
            letterSpacing: 1,
            color: "#ffd77a",
            textShadow: "0 2px 8px rgba(0,0,0,0.95)",
          },
        },
        o.under,
      ),
    );
  }
  return els;
}

const ARROW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="19" fill="${CARD_GOLD}"/><path d="M11 20 H28 M21 12.5 L28.5 20 L21 27.5" fill="none" stroke="#14110d" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** Right column: kicker, big title, one line of findings, then the call to action and the site. */
function copyColumn(o: { kicker: string; title: string; titleSize: number; titleColor?: string; findings: string; findingsColor: string; dot: boolean }): El {
  return h(
    "div",
    {
      style: {
        position: "absolute",
        left: COPY_X,
        top: COPY_TOP,
        width: COPY_W,
        height: COPY_BOTTOM - COPY_TOP,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        fontFamily: SANS,
      },
    },
    h("div", { style: { display: "flex", fontFamily: MONO, fontSize: 24, fontWeight: 500, letterSpacing: 3, color: GOLD } }, o.kicker),
    h(
      "div",
      {
        style: {
          display: "flex",
          marginTop: 6,
          fontSize: o.titleSize,
          fontWeight: 700,
          lineHeight: 1.02,
          letterSpacing: -2,
          color: o.titleColor ?? FG,
        },
      },
      o.title,
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", marginTop: 16, fontSize: 30, fontWeight: 600, color: o.findingsColor } },
      o.dot ? h("div", { style: { width: 14, height: 14, borderRadius: 7, background: o.findingsColor, marginRight: 14 } }) : null,
      o.findings,
    ),
    h("div", { style: { display: "flex", width: COPY_W, height: 2, marginTop: 30, background: "rgba(224,184,106,0.28)" } }),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", marginTop: 26, fontSize: 38, fontWeight: 700, letterSpacing: -0.5, color: FG } },
      CARD_CTA,
      // Outfit's latin subset has no arrow glyph, so the arrow is drawn.
      h("img", { src: svgUri(ARROW_SVG), width: 38, height: 38, style: { marginLeft: 12, width: 38, height: 38 } }),
    ),
    h("div", { style: { display: "flex", marginTop: 8, fontFamily: MONO, fontSize: 30, fontWeight: 500, color: GOLD } }, XRAY_SITE_URL),
  );
}

export function gradeCardElement(s: XrayShareSummary): El {
  const m = cardModel({ delegates: s.delegates, spam: s.spam, empty: s.empty, rentLamports: s.rentLamports });
  return frame(backdropSvg(m.color), [
    ...medal({ color: m.color, checks: m.checks, mark: m.grade, markSize: m.gradeSize, markColor: m.color, under: `${m.score}/100` }),
    ...header(s.address),
    copyColumn({ kicker: "WALLET SAFETY GRADE", title: m.title, titleSize: m.titleSize, findings: m.findings, findingsColor: m.findingsColor, dot: true }),
  ]);
}

export function fallbackCardElement(): El {
  return frame(backdropSvg(GOLD), [
    ...medal({ color: GOLD, checks: [], mark: "?", markSize: 140, markColor: GOLD, under: null }),
    ...header(null),
    copyColumn({
      kicker: "SOLANA WALLET SAFETY",
      title: "X-ray any Solana wallet",
      titleSize: 62,
      findings: "Delegates · spam tokens · wasted rent",
      findingsColor: MUTED,
      dot: false,
    }),
  ]);
}

let fontCache: Array<{ name: string; data: ArrayBuffer; weight: 400 | 500 | 600 | 700; style: "normal" }> | null = null;
function fonts() {
  if (!fontCache) {
    fontCache = OG_FONTS_B64.map((f) => {
      const buf = Buffer.from(f.data, "base64");
      return { name: f.name, weight: f.weight, style: "normal" as const, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
    });
  }
  return fontCache;
}

/** Render a card element to PNG bytes: satori lays out the element as SVG, resvg rasterizes it at 1200 px wide. */
export async function renderCardPng(element: El): Promise<Uint8Array> {
  const { satori, Resvg } = await renderer();
  const svg = await satori(element as unknown as ReactNode, { width: OG_W, height: OG_H, fonts: fonts() });
  return new Resvg(svg, { fitTo: { mode: "width", value: OG_W } }).render().asPng();
}

/**
 * Loaded on first render, not at module load: satori (+ its HarfBuzz/Yoga WASM) and resvg's native binding stay off
 * every other route's cold start, and a load failure only fails this route (which falls back to the static card).
 */
let rendererPromise: Promise<{ satori: typeof satoriFn; Resvg: typeof ResvgClass }> | null = null;
function renderer() {
  rendererPromise ??= Promise.all([import("satori"), import("@resvg/resvg-js")])
    .then(([s, r]) => ({ satori: s.default, Resvg: r.Resvg }))
    .catch((err) => {
      rendererPromise = null; // let the next request retry
      throw err;
    });
  return rendererPromise;
}

/** PNG response for a verified summary (immutable) or the branded fallback (short cache). */
export async function renderXrayOg(summary: XrayShareSummary | null): Promise<Response> {
  const element = summary ? gradeCardElement(summary) : fallbackCardElement();
  const png = await renderCardPng(element);
  return new Response(png as BodyInit, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(png.byteLength),
      "cache-control": summary ? OG_CACHE_SIGNED : OG_CACHE_FALLBACK,
      "x-content-type-options": "nosniff",
    },
  });
}
