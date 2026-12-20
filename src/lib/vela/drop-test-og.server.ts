// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic Public Drop fake-counter preview. Takes no request input: no test
 * id, count, winner, salt, amount, handle, or secret can ride the image.
 */
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

const GOLD = "#e0b86a";
const FG = "#f6e7c4";
const MUTED = "#cbb98f";

export function dropTestCardElement(): OgElement {
  return h(
    "div",
    {
      style: {
        position: "relative",
        width: OG_W,
        height: OG_H,
        display: "flex",
        background: "radial-gradient(circle at 50% 38%, #2a1d0b 0%, #090705 68%)",
        border: `6px solid ${GOLD}`,
      },
    },
    text("SOLPORTAL", { x: 64, cy: 72, size: 34, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("PUBLIC DROP", { x: 64, cy: 218, size: 92, weight: 700, color: FG, letterSpacing: 1 }),
    text("FAKE COUNTER TEST", { x: 64, cy: 316, size: 62, weight: 700, color: GOLD, letterSpacing: 1 }),
    text("Test only — no prize. Opens by 50 entries.", { x: 64, cy: 414, size: 38, weight: 600, color: FG }),
    text("Only trust app.solportalwallet.com", { x: 64, cy: 540, size: 30, weight: 600, color: MUTED, font: "IBM Plex Mono" }),
    h("div", {
      style: {
        position: "absolute",
        right: 64,
        top: 150,
        width: 300,
        height: 300,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 150,
        border: `8px solid ${GOLD}`,
        background: "rgba(224,184,106,0.08)",
        color: FG,
        fontFamily: "Outfit",
        fontSize: 104,
        fontWeight: 700,
      },
    }, "50"),
  );
}

export async function renderDropTestOg(): Promise<Response> {
  const png = await renderCardPng(dropTestCardElement());
  return new Response(png as BodyInit, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(png.byteLength),
      "cache-control": OG_CACHE_SIGNED,
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
