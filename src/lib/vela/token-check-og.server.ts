// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Generic Token Check preview. Takes no input, so no token address or
 * result can be personalised into the image. Signals, not safety.
 *
 * Serves the approved card's JPEG bytes directly. Re-rendering the same
 * full-bleed image through satori/Resvg inflated 207KB to a 1.17MB PNG
 * and added cold-render latency to the crawler's first fetch, which is
 * when X decides whether the link gets a clickable card.
 */
import { TOKEN_CHECK_OG_DATA_URL } from "@/lib/vela/token-check-og-assets";

const JPEG_PREFIX = "data:image/jpeg;base64,";
if (!TOKEN_CHECK_OG_DATA_URL.startsWith(JPEG_PREFIX)) {
  throw new Error("Token Check OG asset must be an inlined JPEG");
}
const JPEG = Buffer.from(TOKEN_CHECK_OG_DATA_URL.slice(JPEG_PREFIX.length), "base64");

export async function renderTokenCheckOg(): Promise<Response> {
  return new Response(JPEG as BodyInit, { status: 200, headers: {
    "content-type": "image/jpeg", "content-length": String(JPEG.byteLength),
    // Versioned in the OG path, identical for every link, so immutable is honest.
    "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable",
    "x-content-type-options": "nosniff" } });
}
