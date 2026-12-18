// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic claim-link preview: the same sealed gold envelope for every link.
 * The secret is in the URL fragment and never reaches a server; this module
 * takes no input at all, so no amount, sender, handle, network value or
 * secret can be personalised into the image.
 */
import { OG_ENVELOPE_DATA_URL } from "@/lib/vela/claim-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function claimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_ENVELOPE_DATA_URL, width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
  );
}

export async function renderClaimOg(): Promise<Response> {
  const png = await renderCardPng(claimCardElement());
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in CLAIM_OG_PATH, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}
