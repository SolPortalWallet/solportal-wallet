// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic Giveaway Links mainnet banner (banner 1 "Vault Ticket",
 * Joe-approved still 2026-12-22). Takes no request input: nothing
 * per-drop or private can ride the image — one safe preview for
 * every entry link. Serves the approved card's JPEG
 * bytes directly (same pattern as demo-og.server.ts): re-rendering a
 * full-bleed card through satori/Resvg inflates it and adds cold-render
 * latency to the crawler's first fetch. Flag-off 404 lives in the route.
 */
import { GIVEAWAY_MAINNET_OG_BANNER_DATA_URL } from "@/lib/vela/giveaway-og-assets";

const JPEG_PREFIX = "data:image/jpeg;base64,";
if (!GIVEAWAY_MAINNET_OG_BANNER_DATA_URL.startsWith(JPEG_PREFIX)) {
  throw new Error("Giveaway mainnet OG asset must be an inlined JPEG");
}
const JPEG = Buffer.from(GIVEAWAY_MAINNET_OG_BANNER_DATA_URL.slice(JPEG_PREFIX.length), "base64");

export async function renderGiveawayMainnetOg(): Promise<Response> {
  return new Response(JPEG as BodyInit, {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(JPEG.byteLength),
      // Versioned in the OG path (?v=3), identical for every link.
      "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
