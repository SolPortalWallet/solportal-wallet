// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic claim-link preview: the same sealed gold envelope for every link.
 * The secret is in the URL fragment and never reaches a server; this module
 * takes no input at all, so no amount, sender, handle, network value or
 * secret can be personalised into the image.
 */
import { CARD_FG, CARD_GOLD, CARD_MUTED } from "@/components/vela/xray-share-layout";
import { OG_ENVELOPE_DATA_URL } from "@/lib/vela/claim-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function claimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "linear-gradient(135deg, #171208 0%, #090705 58%, #1d1408 100%)" } },
    h("div", { style: { position: "absolute", left: 34, top: 34, width: OG_W - 68, height: OG_H - 68, display: "flex", border: `2px solid ${CARD_GOLD}`, borderRadius: 36 } }),
    h("img", { src: OG_ENVELOPE_DATA_URL, width: 380, height: 380, style: { position: "absolute", right: 92, top: 112, borderRadius: 64, border: `3px solid ${CARD_GOLD}` } }),
    text("SOLPORTAL", { x: 72, cy: 104, size: 40, weight: 700, color: "#f6e7c4", letterSpacing: 1 }),
    text("CLAIM LINK", { x: 74, cy: 150, size: 24, weight: 700, color: CARD_GOLD, letterSpacing: 3 }),
    text("SolPortal claim link", { x: 72, cy: 268, size: 58, weight: 700, color: "#f6e7c4", width: 620 }),
    text("A sealed link. Open it to claim.", { x: 72, cy: 338, size: 32, weight: 600, color: CARD_FG, width: 600 }),
    text("Anyone with the link can claim it.", { x: 72, cy: 398, size: 24, weight: 400, color: CARD_MUTED, width: 560 }),
    text("app.solportalwallet.com", { x: 72, cy: 540, size: 23, weight: 500, color: CARD_GOLD }),
  );
}

export async function renderClaimOg(): Promise<Response> {
  const png = await renderCardPng(claimCardElement());
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in CLAIM_OG_PATH, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}
