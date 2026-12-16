// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Renders public/og/xray.png, the static link-preview image for the bare /xray page (and the fallback the
 * /api/xray/og route redirects to). It is the exact dragon fallback card the og route serves unsigned or
 * forged links (lib/vela/xray-og.server.ts): peak-fire dragon, BETA, "?" medal, no score or lit checks —
 * the bare link has no wallet, so it must never advertise a grade nobody earned. Static on purpose: the
 * image never changes, so no crawler waits on a satori render.
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/gen-xray-page-og.ts [out.png]
 *
 * After changing the image, bump the ?v= in XRAY_PAGE_OG_PATH (src/lib/vela/xray-share.ts) so crawlers re-fetch it.
 */
import { writeFileSync } from "node:fs";
import { CARD_H, CARD_W } from "@/components/vela/xray-share-layout";
import { fallbackCardElement, renderCardPng } from "@/lib/vela/xray-og.server";

const out = process.argv[2] ?? new URL("../public/og/xray.png", import.meta.url).pathname;
const png = await renderCardPng(fallbackCardElement());
writeFileSync(out, png);
console.log(`wrote ${out} (${png.byteLength} bytes, ${CARD_W}x${CARD_H})`);
