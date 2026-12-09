// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Renders public/og/xray.png, the static link-preview image for the bare /xray page (and the fallback the
 * /api/xray/og route redirects to). Same pipeline, fonts, medal art and colours as the per-wallet share card
 * (lib/vela/xray-og.server.ts), laid out as a page promo: copy on the left, the lit A+ flame medal on the right.
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/gen-xray-page-og.ts [out.png]
 *
 * After changing the image, bump the ?v= in XRAY_PAGE_OG_PATH (src/lib/vela/xray-share.ts) so X and other crawlers re-fetch it.
 */
import { writeFileSync } from "node:fs";
import { CHECK_RING_STROKE, MEDAL_CX, MEDAL_H, MEDAL_W, arcPath, checkSegments, ringPoint } from "@/components/vela/xray-medal";
import { CARD_FG, CARD_GOLD, CARD_H, CARD_W, GRADE_ART_Y, cardModel } from "@/components/vela/xray-share-layout";
import { XRAY_SITE_URL } from "@/lib/vela/xray";
import { OG_LOGO_DATA_URL, OG_MEDAL_DATA_URL } from "@/lib/vela/xray-og-assets";
import { renderCardPng } from "@/lib/vela/xray-og.server";

const W = CARD_W;
const H = CARD_H;
const PAD = 64;
const SANS = "Outfit";
const MONO = "IBM Plex Mono";
const A = cardModel({ delegates: 0, spam: 0, empty: 0, rentLamports: 0 }); // A+, all checks lit
const GREEN = A.color;

// Medal on the right, a little larger than on the share card.
const S = 0.92;
const MW = Math.round(MEDAL_W * S);
const MH = Math.round(MEDAL_H * S);
const ML = W - MW - 6;
const MT = Math.round((H - MH) / 2) + 14;
const toCard = (x: number, y: number) => ({ x: ML + x * S, y: MT + y * S });

type El = { type: string; props: Record<string, unknown> };
function h(type: string, props: Record<string, unknown>, ...children: unknown[]): El {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { ...props, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
}
const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
function hexA(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function backdrop(): string {
  const c = toCard(MEDAL_CX, 318);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14110d"/><stop offset="0.55" stop-color="#0a0908"/><stop offset="1" stop-color="#050506"/></linearGradient>
    <radialGradient id="g1" cx="${c.x}" cy="${c.y}" r="400" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${GREEN}" stop-opacity="0.24"/><stop offset="0.5" stop-color="${GREEN}" stop-opacity="0.07"/><stop offset="1" stop-color="${GREEN}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="0" cy="0" r="620" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${CARD_GOLD}" stop-opacity="0.12"/><stop offset="1" stop-color="${CARD_GOLD}" stop-opacity="0"/></radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40.5 0V40M0 0.5H40" stroke="${CARD_GOLD}" stroke-opacity="0.04" stroke-width="1"/></pattern>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#grid)"/>
  <rect width="${W}" height="${H}" fill="url(#g1)"/>
  <rect width="${W}" height="${H}" fill="url(#g2)"/>
  <rect x="20.75" y="20.75" width="${W - 41.5}" height="${H - 41.5}" rx="28" fill="none" stroke="${CARD_GOLD}" stroke-opacity="0.28" stroke-width="1.5"/>
</svg>`;
}

/** Same ring as the share card's overlay, all three checks lit green. */
function overlay(): string {
  const segs = checkSegments(3);
  const lit = segs
    .map((sg) => {
      const p = ringPoint(sg.mid);
      return `<path d="${arcPath(sg.start, sg.end)}" fill="none" stroke="${GREEN}" stroke-opacity="0.55" stroke-width="${CHECK_RING_STROKE + 10}" stroke-linecap="round" filter="url(#glow)"/>
        <path d="${arcPath(sg.start, sg.end)}" fill="none" stroke="${GREEN}" stroke-width="${CHECK_RING_STROKE + 2}" stroke-linecap="round"/>
        <circle cx="${p.x}" cy="${p.y}" r="20" fill="#0b0a08" stroke="${GREEN}" stroke-width="4.5"/>
        <path d="M ${p.x - 9} ${p.y + 0.5} l 6 6.5 l 12 -13" fill="none" stroke="${GREEN}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${MEDAL_W}" height="${MEDAL_H}" viewBox="0 0 ${MEDAL_W} ${MEDAL_H}">
  <defs>
    <radialGradient id="pool"><stop offset="0" stop-color="#000" stop-opacity="0.9"/><stop offset="0.55" stop-color="#000" stop-opacity="0.72"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <filter id="glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="7"/></filter>
  </defs>
  <ellipse cx="${MEDAL_CX}" cy="${GRADE_ART_Y + 4}" rx="140" ry="118" fill="url(#pool)"/>
  ${lit}
</svg>`;
}

const CHECK_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><circle cx="14" cy="14" r="13" fill="${GREEN}"/><path d="M8 14.5 l4 4 l8 -9" fill="none" stroke="#0b0a08" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="19" fill="${CARD_GOLD}"/><path d="M11 20 H28 M21 12.5 L28.5 20 L21 27.5" fill="none" stroke="#14110d" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function chip(label: string): El {
  return h(
    "div",
    {
      style: {
        display: "flex",
        alignItems: "center",
        height: 52,
        padding: "0 20px 0 12px",
        marginRight: 14,
        borderRadius: 26,
        background: "rgba(255,255,255,0.08)",
        border: `2px solid ${hexA(GREEN, 0.6)}`,
        fontFamily: SANS,
        fontSize: 28,
        fontWeight: 600,
        color: CARD_FG,
      },
    },
    h("img", { src: svgUri(CHECK_ICON), width: 28, height: 28, style: { width: 28, height: 28, marginRight: 10 } }),
    label,
  );
}

const COL_W = 600;

function element(): El {
  const g = toCard(MEDAL_CX, GRADE_ART_Y);
  return h(
    "div",
    { style: { position: "relative", width: W, height: H, display: "flex", background: "#0a0908" } },
    h("img", { src: svgUri(backdrop()), width: W, height: H, style: { position: "absolute", left: 0, top: 0 } }),
    h("img", { src: OG_MEDAL_DATA_URL, width: MW, height: MH, style: { position: "absolute", left: ML, top: MT, width: MW, height: MH } }),
    h("img", { src: svgUri(overlay()), width: MW, height: MH, style: { position: "absolute", left: ML, top: MT, width: MW, height: MH } }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          left: g.x - 160,
          top: g.y - 100,
          width: 320,
          height: 200,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: SANS,
          fontWeight: 700,
          fontSize: 132,
          lineHeight: 1,
          letterSpacing: -3,
          color: GREEN,
          textShadow: `0 0 26px ${hexA(GREEN, 0.85)}, 0 4px 14px rgba(0,0,0,0.95)`,
        },
      },
      "A+",
    ),
    // Header: logo + name. No beta badge.
    h("img", { src: OG_LOGO_DATA_URL, width: 56, height: 56, style: { position: "absolute", left: PAD, top: 50, width: 56, height: 56, borderRadius: 28 } }),
    h(
      "div",
      { style: { position: "absolute", left: PAD + 70, top: 54, height: 48, display: "flex", alignItems: "center", fontFamily: SANS, fontSize: 32 } },
      h("span", { style: { color: CARD_FG, fontWeight: 700 } }, "SolPortal"),
      h("span", { style: { color: CARD_GOLD, fontWeight: 600, marginLeft: 12 } }, "Wallet X-ray"),
    ),
    // Copy column.
    h(
      "div",
      { style: { position: "absolute", left: PAD, top: 130, width: COL_W, height: 420, display: "flex", flexDirection: "column", justifyContent: "center", fontFamily: SANS } },
      h("div", { style: { display: "flex", fontSize: 76, fontWeight: 700, lineHeight: 1.0, letterSpacing: -2, color: "#ffffff" } }, "X-ray any Solana wallet"),
      h(
        "div",
        { style: { display: "flex", marginTop: 20, fontSize: 32, fontWeight: 600, lineHeight: 1.25, color: "#ece5d8", width: 560 } },
        "Spot risky delegates, spam tokens and wasted rent in seconds.",
      ),
      h("div", { style: { display: "flex", marginTop: 28 } }, chip("Read-only"), chip("No signing"), chip("Free")),
    ),
    // Footer URL.
    h(
      "div",
      { style: { position: "absolute", left: PAD, top: 548, height: 44, display: "flex", alignItems: "center", fontFamily: MONO, fontSize: 32, fontWeight: 500, color: CARD_GOLD } },
      h("img", { src: svgUri(ARROW_SVG), width: 36, height: 36, style: { width: 36, height: 36, marginRight: 14 } }),
      XRAY_SITE_URL,
    ),
  );
}

const out = process.argv[2] ?? new URL("../public/og/xray.png", import.meta.url).pathname;
const png = await renderCardPng(element() as never);
writeFileSync(out, png);
console.log(`wrote ${out} (${png.byteLength} bytes, ${W}x${H})`);
