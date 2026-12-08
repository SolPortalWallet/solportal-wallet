// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray link-preview image (1200×630 PNG), rendered server-side with satori (element → SVG) and
 * @resvg/resvg-js (SVG → PNG) directly. (It used @vercel/og, whose 0.x line pins a satori with improper SVG
 * escaping, GHSA-wx4j-mvgx-mqwp.)
 * Mirrors the canvas share card in components/vela/xray-share-card.ts. Only a verified share summary gets a
 * grade card; anything else gets the branded "X-ray any Solana wallet" card, so nobody can forge a grade.
 *
 * Elements are plain { type, props } objects (what satori consumes) so this file stays JSX-free and testable
 * under node --test. Static shapes (background, grid, frame, ring) are one inline SVG; all text is satori text.
 */
import type { ReactNode } from "react";
import type { Resvg as ResvgClass } from "@resvg/resvg-js";
import type satoriFn from "satori";
import { GRADE_COLOR, SEVERITY_COLOR, checkSummariesFromCounts, type Severity } from "@/components/vela/xray-shared";
import { GRADE_TITLES, XRAY_DISCLAIMER, XRAY_SITE_URL, truncateAddress } from "@/lib/vela/xray";
import { OG_FONTS_B64, OG_LOGO_DATA_URL } from "@/lib/vela/xray-og-assets";
import type { XrayShareSummary } from "@/lib/vela/xray-share";

export const OG_W = 1200;
export const OG_H = 630;
/** Signed cards never change for the same URL. */
export const OG_CACHE_SIGNED = "public, max-age=31536000, s-maxage=31536000, immutable";
/** The fallback may later be replaced by a real card for the same URL (e.g. after a key rotation fix). */
export const OG_CACHE_FALLBACK = "public, max-age=3600, s-maxage=86400";

const SANS = "Outfit";
const MONO = "IBM Plex Mono";
const GOLD = "#e0b86a";
const FG = "#f4efe6";
const MUTED = "#b6ae9f";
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

function lighten(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const mix = (v: number) => Math.round(v + (255 - v) * 0.35);
  return `rgb(${mix((n >> 16) & 255)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

/** Background, glows, 40px grid, frame, and (for a grade card) the score ring. */
function backdropSvg(color: string, ring: { pct: number } | null): string {
  const cx = 228;
  const cy = 330;
  const r = 128;
  const circ = 2 * Math.PI * r;
  const arc = circ * Math.max(ring?.pct ?? 0, 0.005);
  const ringSvg = ring
    ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="20"/>
       <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${hexA(color, 0.35)}" stroke-width="34" stroke-linecap="round"
         stroke-dasharray="${arc} ${circ}" transform="rotate(-90 ${cx} ${cy})" filter="url(#blur)"/>
       <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="url(#ring)" stroke-width="20" stroke-linecap="round"
         stroke-dasharray="${arc} ${circ}" transform="rotate(-90 ${cx} ${cy})"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_W}" height="${OG_H}" viewBox="0 0 ${OG_W} ${OG_H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14110d"/><stop offset="0.55" stop-color="#0a0908"/><stop offset="1" stop-color="#050506"/></linearGradient>
    <radialGradient id="g1" cx="250" cy="300" r="420" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${color}" stop-opacity="0.16"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="1080" cy="0" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${GOLD}" stop-opacity="0.14"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40.5 0V40M0 0.5H40" stroke="${GOLD}" stroke-opacity="0.045" stroke-width="1"/></pattern>
    <linearGradient id="ring" x1="${cx - r}" y1="${cy - r}" x2="${cx + r}" y2="${cy + r}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${lighten(color)}"/><stop offset="1" stop-color="${color}"/></linearGradient>
    <filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="12"/></filter>
  </defs>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#bg)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#g1)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#g2)"/>
  <rect width="${OG_W}" height="${OG_H}" fill="url(#grid)"/>
  <rect x="20.75" y="20.75" width="${OG_W - 41.5}" height="${OG_H - 41.5}" rx="28" fill="none" stroke="${GOLD}" stroke-opacity="0.28" stroke-width="1.5"/>
  <rect x="${PAD}" y="538" width="${OG_W - PAD * 2}" height="1" fill="${GOLD}" fill-opacity="0.22"/>
  ${ringSvg}
</svg>`;
}

function statusSvg(severity: Severity): string {
  const c = SEVERITY_COLOR[severity];
  const mark =
    severity === "ok"
      ? `<path d="M9 15 L13.5 20 L22 10" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<path d="M15 8 V17" stroke="${c}" stroke-width="3" stroke-linecap="round"/><circle cx="15" cy="22" r="1.9" fill="${c}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="15" fill="${hexA(c, 0.16)}"/>${mark}</svg>`;
}

function header(address: string | null): El[] {
  const els: El[] = [
    h("img", { src: OG_LOGO_DATA_URL, width: 56, height: 56, style: { position: "absolute", left: PAD, top: 52, width: 56, height: 56, borderRadius: 28 } }),
    h(
      "div",
      { style: { position: "absolute", left: PAD + 72, top: 59, height: 42, display: "flex", alignItems: "center", fontFamily: SANS, fontSize: 30 } },
      h("span", { style: { color: FG, fontWeight: 600 } }, "SolPortal"),
      h("span", { style: { color: MUTED, fontWeight: 400, marginLeft: 14 } }, "Wallet X-ray"),
      h(
        "div",
        {
          style: {
            marginLeft: 16,
            height: 30,
            padding: "0 12px",
            display: "flex",
            alignItems: "center",
            borderRadius: 15,
            background: "rgba(224,184,106,0.14)",
            border: "1px solid rgba(224,184,106,0.5)",
            color: GOLD,
            fontFamily: MONO,
            fontSize: 15,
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
            top: 58,
            height: 44,
            padding: "0 20px",
            display: "flex",
            alignItems: "center",
            borderRadius: 22,
            background: "rgba(255,255,255,0.05)",
            border: "1px solid rgba(224,184,106,0.22)",
            color: MUTED,
            fontFamily: MONO,
            fontSize: 22,
            fontWeight: 500,
          },
        },
        truncateAddress(address),
      ),
    );
  }
  return els;
}

function footer(): El[] {
  return [
    h(
      "div",
      { style: { position: "absolute", left: PAD, top: 554, height: 36, display: "flex", alignItems: "center", fontFamily: SANS, fontSize: 24, fontWeight: 600 } },
      h("span", { style: { color: FG } }, "X-rayed by"),
      h("span", { style: { color: GOLD, marginLeft: 7 } }, "SolPortal"),
    ),
    text(XRAY_DISCLAIMER, { x: PAD, cy: 600, size: 17, weight: 400, color: MUTED }),
    text(XRAY_SITE_URL, { right: PAD, cy: 572, size: 22, weight: 500, color: FG, font: MONO }),
    text("Read-only · No wallet connect · Free", { right: PAD, cy: 600, size: 17, weight: 400, color: MUTED }),
  ];
}

function frame(backdrop: string, children: El[]): El {
  return h(
    "div",
    { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#0a0908" } },
    h("img", { src: svgUri(backdrop), width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
    ...children,
  );
}

export function gradeCardElement(s: XrayShareSummary): El {
  const color = GRADE_COLOR[s.grade] ?? GOLD;
  const tx = 430;
  const rowW = OG_W - PAD - tx;
  const checks = checkSummariesFromCounts({ delegates: s.delegates, spam: s.spam, empty: s.empty, emptyRentSol: s.rentLamports / 1e9 });
  const rows = checks.map((check, i) => {
    const y = 330 + i * 66;
    return h(
      "div",
      {
        style: {
          position: "absolute",
          left: tx,
          top: y - 26,
          width: rowW,
          height: 54,
          borderRadius: 14,
          background: "rgba(255,255,255,0.035)",
          display: "flex",
          alignItems: "center",
          padding: "0 22px 0 15px",
          fontFamily: SANS,
          fontSize: 24,
        },
      },
      h("img", { src: svgUri(statusSvg(check.severity)), width: 30, height: 30, style: { width: 30, height: 30 } }),
      h("span", { style: { marginLeft: 13, color: FG, fontWeight: 500 } }, check.label),
      h("span", { style: { marginLeft: "auto", color: SEVERITY_COLOR[check.severity], fontWeight: 600 } }, check.short),
    );
  });
  return frame(backdropSvg(color, { pct: Math.max(0, Math.min(100, s.score)) / 100 }), [
    ...header(s.address),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: 228 - 110,
          top: 318 - 80,
          width: 220,
          height: 160,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: SANS,
          fontWeight: 700,
          fontSize: s.grade.length > 1 ? 104 : 120,
          color,
          letterSpacing: -2,
        },
      },
      s.grade,
    ),
    h(
      "div",
      { style: { position: "absolute", left: 228 - 100, top: 392 - 18, width: 200, height: 36, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: SANS, fontSize: 24, fontWeight: 500, color: MUTED } },
      `${s.score} / 100`,
    ),
    text("SAFETY REPORT CARD", { x: tx, cy: 196, size: 20, weight: 500, color: GOLD, font: MONO, letterSpacing: 1 }),
    text(GRADE_TITLES[s.grade], { x: tx, cy: 252, size: 56, weight: 700, color: FG, width: rowW, letterSpacing: -1 }),
    ...rows,
    ...footer(),
  ]);
}

export function fallbackCardElement(): El {
  const checks: Array<[string, Severity]> = [
    ["Risky token delegates", "danger"],
    ["Spam & phishing tokens", "warn"],
    ["Reclaimable rent", "info"],
  ];
  return frame(backdropSvg(GOLD, null), [
    ...header(null),
    text("SAFETY REPORT CARD", { x: PAD, cy: 196, size: 20, weight: 500, color: GOLD, font: MONO, letterSpacing: 1 }),
    h(
      "div",
      { style: { position: "absolute", left: PAD, top: 220, display: "flex", fontFamily: SANS, fontSize: 76, fontWeight: 700, letterSpacing: -2, color: FG } },
      h("span", { style: { color: GOLD } }, "X-ray"),
      h("span", { style: { marginLeft: 18 } }, "any Solana wallet"),
    ),
    ...checks.map(([label, sev], i) =>
      h(
        "div",
        {
          style: {
            position: "absolute",
            left: PAD + i * 360,
            top: 380,
            width: 340,
            height: 64,
            borderRadius: 16,
            background: "rgba(255,255,255,0.035)",
            display: "flex",
            alignItems: "center",
            padding: "0 18px",
            fontFamily: SANS,
            fontSize: 22,
            fontWeight: 500,
            color: FG,
          },
        },
        h("img", { src: svgUri(statusSvg(sev)), width: 30, height: 30, style: { width: 30, height: 30 } }),
        h("span", { style: { marginLeft: 14 } }, label),
      ),
    ),
    ...footer(),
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
