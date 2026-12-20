// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic claim previews. Both modules take no input at all, so nothing
 * personal can be personalised into either image.
 */
import { CLAIM_LINKS_SOLOMON_DATA_URL, OG_ENVELOPE_DATA_URL } from "@/lib/vela/claim-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function claimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_ENVELOPE_DATA_URL, width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
  );
}

export function claimLinksCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("div", { style: { position: "absolute", left: 0, top: 0, width: 570, height: OG_H, display: "flex",
      background: "linear-gradient(145deg, #1d1408 0%, #0d0904 58%, #090705 100%)" } }),
    h("div", { style: { position: "absolute", left: 24, top: 24, width: 522, height: 582, display: "flex",
      border: "1px solid rgba(224,184,106,0.38)", borderRadius: 18 } }),
    text("SOLPORTAL DISPATCH", { x: 52, cy: 88, size: 25, weight: 700, color: "#e0b86a", letterSpacing: 4 }),
    text("Send SOL", { x: 50, cy: 196, size: 78, weight: 700, color: "#f6e7c4" }),
    text("by DM.", { x: 50, cy: 282, size: 78, weight: 700, color: "#f6e7c4" }),
    text("Seal it in a link.", { x: 52, cy: 382, size: 32, weight: 600, color: "#f5ead2" }),
    text("DM it to one person.", { x: 52, cy: 426, size: 32, weight: 600, color: "#f5ead2" }),
    text("Anyone with the link can claim it ·", { x: 52, cy: 502, size: 22, weight: 500, color: "#cbbd9d" }),
    text("Private DM only", { x: 52, cy: 534, size: 22, weight: 500, color: "#cbbd9d" }),
    text("app.solportalwallet.com/claim-links", { x: 52, cy: 580, size: 20, weight: 500, color: "#e0b86a", font: "IBM Plex Mono" }),
    h("div", { style: { position: "absolute", left: 567, top: 0, width: 3, height: OG_H, display: "flex", background: "#e0b86a" } }),
    h("img", { src: CLAIM_LINKS_SOLOMON_DATA_URL, width: 630, height: 630, style: { position: "absolute", left: 570, top: 0 } }),
  );
}

async function pngResponse(element: OgElement): Promise<Response> {
  const png = await renderCardPng(element);
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in the OG path, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}

export async function renderClaimOg(): Promise<Response> {
  return pngResponse(claimCardElement());
}

export async function renderClaimLinksOg(): Promise<Response> {
  return pngResponse(claimLinksCardElement());
}
