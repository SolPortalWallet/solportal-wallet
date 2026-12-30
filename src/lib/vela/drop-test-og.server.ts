// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic Giveaway Links redirect-link banner (Joe 2026-12-22: "add a
 * banner now to the redirect link"). Takes no request input: no test
 * id, count, winner, amount, or secret can ride the image — one safe
 * Practice preview for every private link. Art: the existing gold
 * envelope emblem Joe pointed at plus the real SolPortal flame mark.
 */
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";
import { GIVEAWAY_OG_ENVELOPE_DATA_URL, GIVEAWAY_OG_MARK_DATA_URL } from "@/lib/vela/giveaway-og-assets";
import { giveawayEntryWeight } from "@/lib/vela/giveaway-odds";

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
        background: "radial-gradient(circle at 72% 42%, #2a1d0b 0%, #090705 68%)",
        border: `6px solid ${GOLD}`,
      },
    },
    h("div", {
      style: {
        position: "absolute",
        left: 18,
        top: 18,
        width: OG_W - 48,
        height: OG_H - 48,
        display: "flex",
        border: "1px solid rgba(224,184,106,0.45)",
        borderRadius: 18,
      },
    }),
    h("img", {
      src: GIVEAWAY_OG_MARK_DATA_URL,
      width: 88,
      height: 88,
      style: { position: "absolute", left: 56, top: 44, borderRadius: 44, border: `3px solid ${GOLD}` },
    }),
    text("SOLPORTAL · GIVEAWAY LINKS", { x: 166, cy: 88, size: 32, weight: 700, color: GOLD, letterSpacing: 3 }),
    h(
      "div",
      {
        style: {
          position: "absolute",
          right: 56,
          top: 52,
          height: 44,
          padding: "0 20px",
          display: "flex",
          alignItems: "center",
          borderRadius: 22,
          background: "rgba(10,7,4,0.9)",
          border: `2px solid ${GOLD}`,
          color: GOLD,
          fontFamily: "Outfit",
          fontSize: 23,
          fontWeight: 700,
          letterSpacing: 3,
        },
      },
      "PRACTICE",
    ),
    text("Sealed envelope", { x: 56, cy: 238, size: 92, weight: 700, color: FG }),
    text("Practice only — no real prize", { x: 56, cy: 330, size: 44, weight: 700, color: GOLD }),
    text("Free entry · SolPortal fee 0 · winner pays $0", { x: 56, cy: 402, size: 34, weight: 600, color: FG }),
    text("Entry 1 can win. Odds rise as it fills.", { x: 56, cy: 458, size: 30, weight: 600, color: MUTED }),
    h(
      "div",
      { style: { position: "absolute", left: 56, top: 502, display: "flex", gap: 7 } },
      Array.from({ length: 50 }, (_, i) =>
        h("div", {
          style: {
            width: 11,
            height: 11,
            borderRadius: 6,
            border: `1px solid ${GOLD}`,
            background: `rgba(224,184,106,${(0.16 + 0.72 * (giveawayEntryWeight(i + 1) / 35)).toFixed(2)})`,
            display: "flex",
          },
        }),
      ),
    ),
    text("giveaway.solportalwallet.com", { x: 56, cy: 566, size: 28, weight: 600, color: GOLD, font: "IBM Plex Mono" }),
    h("img", {
      src: GIVEAWAY_OG_ENVELOPE_DATA_URL,
      width: 330,
      height: 330,
      style: {
        position: "absolute",
        right: 64,
        top: 150,
        borderRadius: 64,
        border: `4px solid ${GOLD}`,
      },
    }),
    h("img", {
      src: GIVEAWAY_OG_MARK_DATA_URL,
      width: 132,
      height: 132,
      style: {
        position: "absolute",
        right: 356,
        top: 408,
        borderRadius: 66,
        border: `4px solid ${GOLD}`,
      },
    }),
  );
}

export async function renderDropTestOg(): Promise<Response> {
  const png = await renderCardPng(dropTestCardElement(), [], "drop-test");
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
