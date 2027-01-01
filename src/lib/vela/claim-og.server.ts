// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim previews. Bearer claim cards take no input. Request cards take only
 * revalidated public amount/token/handle/direct fields; note/address/secret
 * can never enter the image.
 */
import { OG_ENVELOPE_DATA_URL } from "@/lib/vela/claim-og-assets";
import { ETH_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/eth-claim-og-asset";
import { BNB_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/bnb-claim-og-asset";
import { BTC_CLAIM_OG_ENVELOPE_DATA_URL } from "@/lib/vela/btc-claim-og-asset";
import type { ClaimRequestCard } from "@/lib/vela/claim-request-og";
import { CLAIM_LINKS_SOLOMON_DATA_URL } from "@/lib/vela/claim-solomon-asset";
import { OG_CACHE_SIGNED, OG_H, OG_W, ogElement as h, ogText as text, renderCardPng, type OgElement } from "@/lib/vela/xray-og.server";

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

/** Generic ETH claim preview: stamp envelope art, no input — amount,
 * address, handle and bearer secret can never ride the banner. */
export function ethClaimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705", border: `3px solid ${GOLD}` } },
    h("img", { src: ETH_CLAIM_OG_ENVELOPE_DATA_URL, width: 560, height: 574, style: { position: "absolute", right: 36, top: 28, borderRadius: 18, border: `2px solid ${GOLD}` } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: 760, height: OG_H, display: "flex", background: "linear-gradient(90deg, #090705 72%, rgba(9,7,5,0))" } }),
    text("SOLPORTAL DISPATCH", { x: 56, cy: 78, size: 26, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("Seal ETH", { x: 54, cy: 186, size: 92, weight: 700, color: CREAM }),
    text("in a link.", { x: 54, cy: 292, size: 92, weight: 700, color: GOLD }),
    text("DM it to one person. Anyone with", { x: 56, cy: 392, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("the link can claim it. Take it back", { x: 56, cy: 442, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("until it lands.", { x: 56, cy: 492, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("Beta cap 0.04 ETH + 0.5 SOL value \u00b7 0.5% fee \u00b7 Private DM only", { x: 56, cy: 574, size: 24, weight: 400, color: MUTED, width: 680 }),
  );
}

export async function renderEthClaimOg(): Promise<Response> {
  return pngResponse(ethClaimCardElement(), "claim-eth-v2");
}

/** Generic BNB claim preview: stamp envelope art, no input — amount,
 * address, handle and bearer secret can never ride the banner. */
export function bnbClaimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705", border: `3px solid ${GOLD}` } },
    h("img", { src: BNB_CLAIM_OG_ENVELOPE_DATA_URL, width: 560, height: 574, style: { position: "absolute", right: 36, top: 28, borderRadius: 18, border: `2px solid ${GOLD}` } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: 760, height: OG_H, display: "flex", background: "linear-gradient(90deg, #090705 72%, rgba(9,7,5,0))" } }),
    text("SOLPORTAL DISPATCH", { x: 56, cy: 78, size: 26, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("Seal BNB", { x: 54, cy: 186, size: 92, weight: 700, color: CREAM }),
    text("in a link.", { x: 54, cy: 292, size: 92, weight: 700, color: GOLD }),
    text("DM it to one person. Anyone with", { x: 56, cy: 392, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("the link can claim it. Take it back", { x: 56, cy: 442, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("until it lands.", { x: 56, cy: 492, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("Beta cap 0.2 BNB + 0.5 SOL value \u00b7 0.5% fee \u00b7 Private DM only", { x: 56, cy: 574, size: 24, weight: 400, color: MUTED, width: 680 }),
  );
}

export async function renderBnbClaimOg(): Promise<Response> {
  return pngResponse(bnbClaimCardElement(), "claim-bnb-v1");
}

/** Generic BTC claim preview: stamp envelope art, no input — amount,
 * address, handle and secret can never ride the banner. */
export function btcClaimCardElement(): OgElement {
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705", border: `3px solid ${GOLD}` } },
    h("img", { src: BTC_CLAIM_OG_ENVELOPE_DATA_URL, width: 560, height: 574, style: { position: "absolute", right: 36, top: 28, borderRadius: 18, border: `2px solid ${GOLD}` } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: 760, height: OG_H, display: "flex", background: "linear-gradient(90deg, #090705 72%, rgba(9,7,5,0))" } }),
    text("SOLPORTAL DISPATCH", { x: 56, cy: 78, size: 26, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("Seal BTC", { x: 54, cy: 186, size: 92, weight: 700, color: CREAM }),
    text("in a link.", { x: 54, cy: 292, size: 92, weight: 700, color: GOLD }),
    text("DM it to one person. Anyone with", { x: 56, cy: 392, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("the link can claim it. Take it back", { x: 56, cy: 442, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("until it lands.", { x: 56, cy: 492, size: 36, weight: 500, color: CREAM, width: 640 }),
    text("Beta cap 0.002 BTC \u00b7 0.5 SOL value \u00b7 No fee", { x: 56, cy: 574, size: 24, weight: 400, color: MUTED, width: 680 }),
  );
}

export async function renderBtcClaimOg(): Promise<Response> {
  return pngResponse(btcClaimCardElement(), "claim-btc-v1");
}

export async function renderClaimLinksOg(): Promise<Response> {
  return pngResponse(claimLinksCardElement(), "claim-links");
}


const CREAM = "#f6e7c4";
const GOLD = "#e0b86a";
const MUTED = "#b3a78d";

export function claimRequestCardElement(card: ClaimRequestCard): OgElement {
  const amount = `${card.amount} ${card.token}`;
  const amountSize = amount.length <= 10 ? 104 : amount.length <= 14 ? 88 : 72;
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705", border: `3px solid ${GOLD}` } },
    card.token === "ETH"
      ? h("img", { src: ETH_CLAIM_OG_ENVELOPE_DATA_URL, width: 470, height: 482, style: { position: "absolute", right: 24, top: 74, borderRadius: 18, border: `2px solid ${GOLD}` } })
      : card.token === "BNB"
        ? h("img", { src: BNB_CLAIM_OG_ENVELOPE_DATA_URL, width: 470, height: 482, style: { position: "absolute", right: 24, top: 74, borderRadius: 18, border: `2px solid ${GOLD}` } })
        : card.token === "BTC"
          ? h("img", { src: BTC_CLAIM_OG_ENVELOPE_DATA_URL, width: 470, height: 482, style: { position: "absolute", right: 24, top: 74, borderRadius: 18, border: `2px solid ${GOLD}` } })
      : h("img", { src: CLAIM_LINKS_SOLOMON_DATA_URL, width: 470, height: 630, style: { position: "absolute", right: 0, top: 0 } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: 760, height: OG_H, display: "flex", background: "linear-gradient(90deg, #090705 78%, rgba(9,7,5,0))" } }),
    text("SOLPORTAL · REQUEST", { x: 56, cy: 72, size: 26, weight: 700, color: GOLD, letterSpacing: 4 }),
    text("Request", { x: 54, cy: 176, size: 88, weight: 700, color: CREAM }),
    text(amount, { x: 54, cy: 286, size: amountSize, weight: 700, color: GOLD, width: 680 }),
    text(card.handle ? `for ${card.handle}` : "Open request", { x: 56, cy: 386, size: 40, weight: 600, color: CREAM, width: 650 }),
    text(card.direct ? "Tap to pay directly." : "Seal it in a claim link.", { x: 56, cy: 462, size: 38, weight: 500, color: CREAM, width: 650 }),
    text(card.token === "ETH" ? (card.direct ? "Ethereum · Check handle + amount · Cap 0.04 ETH / 1 SOL value" : "Ethereum · DM it back · Cap 0.04 ETH / 0.5 SOL value") : card.token === "BNB" ? (card.direct ? "BNB Chain · Check handle + amount · Cap 0.2 BNB / 1 SOL value" : "BNB Chain · DM it back · Cap 0.2 BNB / 0.5 SOL value") : card.token === "BTC" ? (card.direct ? "Bitcoin · Check handle + amount · Cap 0.002 BTC / 1 SOL value" : "Bitcoin · DM it back · Cap 0.002 BTC / 0.5 SOL value") : card.direct ? "Check handle + amount first · Beta cap 0.5 SOL" : "DM it back · Check handle + amount first", { x: 56, cy: 574, size: 24, weight: 400, color: MUTED, width: 680 }),
  );
}

export async function renderClaimRequestOg(card: ClaimRequestCard): Promise<Response> {
  const key = `claim-request:${card.token}:${card.amount}:${card.handle ?? ""}:${card.direct ? "direct" : "seal"}`;
  return pngResponse(claimRequestCardElement(card), key);
}
