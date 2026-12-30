// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic Token Check preview. Takes no input, so no token address or
 * result can be personalised into the image. Signals, not safety.
 */
import { TOKEN_CHECK_OG_DATA_URL } from "@/lib/vela/token-check-og-assets";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

export function tokenCheckCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: TOKEN_CHECK_OG_DATA_URL, width: OG_W, height: OG_H, style: { position: "absolute", left: 0, top: 0 } }),
  );
}

export async function renderTokenCheckOg(): Promise<Response> {
  const png = await renderCardPng(tokenCheckCardElement(), [], "token-check");
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    // Versioned in the OG path, identical for every link, so immutable is honest.
    "cache-control": OG_CACHE_SIGNED, "x-content-type-options": "nosniff" } });
}
