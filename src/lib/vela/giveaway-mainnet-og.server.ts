// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links share card: banner 1 "Solomon Guardian" + full odds
 * panel (Joe-approved still 2026-12-23 21:00 EST), rendered per-drop
 * so the prize is the envelope's real public prize — never hardcoded.
 * Weighted copy (entry 1 can win + odds table) renders ONLY for
 * weighted-rules envelopes; legacy envelopes keep truthful 30-50 copy;
 * an unknown drop gets a neutral card that invents no prize and makes
 * no version claim. Input is only { prizeLamports, rulesVersion }
 * from the server-side envelope lookup — nothing else about the drop
 * can ride the image. Flag-off 404 lives in the route.
 */
import { ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";
import { GIVEAWAY_OG_GUARDIAN_BG_DATA_URL, GIVEAWAY_OG_SERIF_B64 } from "@/lib/vela/giveaway-og-assets";
import { GIVEAWAY_WEIGHTED_BUCKETS, GIVEAWAY_RULES_VERSION_WEIGHTED, type GiveawayRulesVersion } from "@/lib/vela/giveaway-odds";
import { formatGiveawaySol } from "@/lib/vela/giveaway-practice";

export type GiveawayOgCard = { prizeLamports: number; rulesVersion: GiveawayRulesVersion };

const CREAM = "#faf0dc";
const GOLD = "#e0b86a";
const GOLD2 = "#f6d696";
const MUTED = "#d8c4a0";
const SERIF = "Giveaway Serif";

function panel(children: OgElement[]): OgElement {
  return h("div", {
    style: {
      position: "absolute", left: 54, top: 392, width: 672, height: 126,
      display: "flex", borderRadius: 18, background: "rgba(12,8,3,0.88)",
      border: `2px solid ${GOLD}`,
    },
  }, ...children);
}

function oddsPanel(): OgElement {
  const colW = 672 / GIVEAWAY_WEIGHTED_BUCKETS.length;
  const kids: OgElement[] = [
    text("SEALED-SPOT ODDS · ENTRY 1 CAN WIN", { x: 20, cy: 24, size: 20, weight: 700, color: GOLD2, letterSpacing: 1 }),
  ];
  GIVEAWAY_WEIGHTED_BUCKETS.forEach((bucket, i) => {
    const cx = colW * i + colW / 2;
    if (i > 0) {
      kids.push(h("div", { style: { position: "absolute", left: colW * i, top: 44, width: 1, height: 70, display: "flex", background: "rgba(224,184,106,0.32)" } }));
    }
    const barH = Math.max(3, Math.round((bucket.percent / 35) * 16));
    kids.push(h("div", {
      style: {
        position: "absolute", left: cx - 22, top: 60 - barH, width: 44, height: barH,
        display: "flex", borderRadius: 3,
        background: `rgba(224,184,106,${(90 + Math.round((bucket.percent / 35) * 165)) / 255})`,
      },
    }));
    kids.push(text(`${bucket.percent}%`, { x: cx - 40, cy: 80, size: 30, weight: 700, color: bucket.percent < 27 ? CREAM : GOLD2, width: 80, center: true }));
    kids.push(text(`${bucket.min}–${bucket.max}`, { x: cx - 40, cy: 110, size: 19, weight: 500, color: MUTED, width: 80, center: true }));
  });
  return panel(kids);
}

function legacyPanel(): OgElement {
  return panel([
    text("SEALED SPOT · 30–50", { x: 20, cy: 28, size: 22, weight: 700, color: GOLD2, letterSpacing: 1 }),
    text("Entries 1–29 cannot win", { x: 20, cy: 68, size: 30, weight: 700, color: CREAM }),
    text("One sealed spot opens it by entry 50", { x: 20, cy: 102, size: 22, weight: 500, color: MUTED }),
  ]);
}

function genericPanel(): OgElement {
  return panel([
    text("50 ENTRIES · ONE SEALED SPOT", { x: 20, cy: 28, size: 22, weight: 700, color: GOLD2, letterSpacing: 1 }),
    text("Free entry · Fee 0", { x: 20, cy: 68, size: 30, weight: 700, color: CREAM }),
    text("Winner gets the full prize", { x: 20, cy: 102, size: 22, weight: 500, color: MUTED }),
  ]);
}

export function giveawayOgCardElement(card: GiveawayOgCard | null): OgElement {
  const weighted = card?.rulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED;
  const prize = card ? `${formatGiveawaySol(BigInt(card.prizeLamports))} SOL` : "SOL";
  return h("div", { style: { position: "relative", width: 1200, height: 630, display: "flex", background: "#090705" } },
    h("img", { src: GIVEAWAY_OG_GUARDIAN_BG_DATA_URL, width: 1200, height: 630, style: { position: "absolute", left: 0, top: 0 } }),
    text("SOLPORTAL · GIVEAWAY LINKS", { x: 58, cy: 58, size: 25, weight: 700, color: GOLD2, letterSpacing: 2 }),
    h("div", { style: { position: "absolute", left: 58, top: 88, width: 92, height: 3, display: "flex", background: GOLD } }),
    text(prize, { x: 54, cy: 158, size: prize.length <= 7 ? 104 : 96, weight: 700, color: CREAM, font: SERIF }),
    text("SEALED IN THIS LINK", { x: 58, cy: 242, size: 50, weight: 700, color: GOLD, letterSpacing: 1 }),
    text("50 entries · Free entry · Fee 0", { x: 60, cy: 310, size: 34, weight: 700, color: CREAM }),
    text(
      weighted ? "Winner gets the full prize · odds rise as it fills" : "Winner gets the full prize and pays $0",
      { x: 60, cy: 354, size: 27, weight: 500, color: MUTED },
    ),
    card ? (weighted ? oddsPanel() : legacyPanel()) : genericPanel(),
  );
}

export async function renderGiveawayMainnetOg(card: GiveawayOgCard | null = null): Promise<Response> {
  const png = await renderCardPng(giveawayOgCardElement(card), [
    { name: SERIF, weight: 700, data: GIVEAWAY_OG_SERIF_B64 },
  ]);
  return new Response(png as BodyInit, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(png.byteLength),
      // Versioned in the OG path (?v=4); a drop's prize/version never
      // change after sealing, so per-drop cards cache immutably. The
      // generic card is the same bytes for every unknown drop.
      "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
