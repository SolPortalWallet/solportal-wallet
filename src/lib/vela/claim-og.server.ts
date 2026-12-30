// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic claim previews. Both modules take no input at all, so nothing
 * personal can be personalised into either image.
 */
import { OG_ENVELOPE_DATA_URL } from "@/lib/vela/claim-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function claimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_ENVELOPE_DATA_URL, width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
  );
}

export function claimLinksCardElement(): OgElement {
  // Same premium engraved-gold Solomon card as the /claim preview: one
  // full-bleed approved image, no live-composed text panel to diverge.
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_ENVELOPE_DATA_URL, width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
  );
}

async function pngResponse(element: OgElement, key: string): Promise<Response> {
  const png = await renderCardPng(element, [], key);
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in the OG path, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}

export async function renderClaimOg(): Promise<Response> {
  return pngResponse(claimCardElement(), "claim");
}

export async function renderClaimLinksOg(): Promise<Response> {
  return pngResponse(claimLinksCardElement(), "claim-links");
}
