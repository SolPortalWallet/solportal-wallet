// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic claim-link preview: the same owned dragon card for every link.
 * The secret is in the URL fragment and never reaches a server; this module
 * takes no input at all, so no amount, sender, handle, network value or
 * secret can be personalised into the image.
 */
import { CARD_FG, CARD_GOLD, CARD_MUTED, DRAGON_PANEL_TOP } from "@/components/vela/xray-share-layout";
import { OG_DRAGON_DATA_URL } from "@/lib/vela/xray-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function claimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_DRAGON_DATA_URL, width: OG_W, height: DRAGON_PANEL_TOP, style: { position: "absolute", left: 0, top: 0 } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: OG_W, height: 132, display: "flex", background: "linear-gradient(180deg, rgba(0,0,0,0.88), rgba(0,0,0,0))" } }),
    h("div", { style: { position: "absolute", left: 0, top: DRAGON_PANEL_TOP, width: OG_W, height: OG_H - DRAGON_PANEL_TOP, display: "flex", background: "#090705", borderTop: `3px solid ${CARD_GOLD}` } }),
    text("SOLPORTAL", { x: 46, cy: 48, size: 40, weight: 700, color: "#f6e7c4", letterSpacing: 1 }),
    text("CLAIM LINK", { x: 48, cy: 92, size: 24, weight: 700, color: CARD_GOLD, letterSpacing: 3 }),
    text("SolPortal claim link", { x: 46, cy: 438, size: 58, weight: 700, color: "#f6e7c4", width: 1000 }),
    text("A sealed link. Open it to claim.", { x: 46, cy: 496, size: 32, weight: 600, color: CARD_FG, width: 1000 }),
    text("Anyone with the link can claim it.", { x: 46, cy: 544, size: 24, weight: 400, color: CARD_MUTED, width: 800 }),
    text("app.solportalwallet.com", { right: 46, cy: 544, size: 23, weight: 500, color: CARD_GOLD }),
  );
}

export async function renderClaimOg(): Promise<Response> {
  const png = await renderCardPng(claimCardElement());
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in CLAIM_OG_PATH, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}
