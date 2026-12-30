// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic GRAM claim-link preview: the same sealed gold envelope for every
 * link, so a DM preview shows the banner instead of a plain grey domain.
 * The secret is in the URL fragment and never reaches a server; this module
 * takes no input at all, so nothing personal can be rendered into the image.
 * Beta truth is stamped on the card — the SOL card is never reused here.
 */
import { TON_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/ton-claim-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

const CREAM = "#f6e7c4";
const GOLD = "#e0b86a";
const MUTED = "#b3a78d";

export function tonClaimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", {
      src: TON_CLAIM_OG_ENVELOPE_DATA_URL, width: 430, height: 562,
      style: { position: "absolute", right: 44, top: 34, borderRadius: 18, border: `2px solid ${GOLD}` },
    }),
    text("SOLPORTAL DISPATCH", { x: 56, cy: 78, size: 26, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("Seal GRAM", { x: 54, cy: 196, size: 92, weight: 700, color: CREAM }),
    text("in a DM.", { x: 54, cy: 302, size: 92, weight: 700, color: GOLD }),
    text("DM it to one person.", { x: 56, cy: 402, size: 38, weight: 500, color: CREAM }),
    h("div", {
      style: {
        position: "absolute", left: 56, top: 452, display: "flex", padding: "10px 18px",
        border: `2px solid ${GOLD}`, background: "rgba(0,0,0,0.72)", color: CREAM,
        fontFamily: "IBM Plex Mono", fontSize: 26, fontWeight: 700, letterSpacing: 3,
        transform: "rotate(-2deg)",
      },
    }, "REAL GRAM · BETA · 10 MAX"),
    text("Anyone with the link can claim it · Private DM only",
      { x: 56, cy: 584, size: 24, weight: 400, color: MUTED }),
  );
}

export async function renderTonClaimOg(): Promise<Response> {
  const png = await renderCardPng(tonClaimCardElement(), [], "ton-claim");
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in TON_CLAIM_OG_PATH, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}
