// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet X-ray link-preview PNG: peak-fire dragon above a solid grade panel. Signed summary only for grades. */
import { createHash } from "node:crypto";
import type { ReactNode } from "react";
import type { Resvg as ResvgClass } from "@resvg/resvg-js";
import type satoriFn from "satori";
import {
  CARD_DISCLAIMER, CARD_FG, CARD_GOLD, CARD_H, CARD_MUTED, CARD_W,
  DRAGON_COPY_X, DRAGON_MEDAL, DRAGON_PANEL_TOP, DRAGON_SCORE_DY, cardModel, countsLine, dragonMedalSvg,
} from "@/components/vela/xray-share-layout";
import { XRAY_SITE_URL, truncateAddress } from "@/lib/vela/xray";
import { OG_DRAGON_DATA_URL, OG_FONTS_B64 } from "@/lib/vela/xray-og-assets";
import { shareScanDate, type XrayShareSummary } from "@/lib/vela/xray-share";

export const OG_W = CARD_W;
export const OG_H = CARD_H;
export const OG_CACHE_SIGNED = "public, max-age=31536000, s-maxage=31536000, immutable";
export const OG_CACHE_FALLBACK = "public, max-age=3600, s-maxage=86400";
const SANS = "Outfit", MONO = "IBM Plex Mono";
export type OgElement = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };
type El = OgElement;
function h(type: string, props: Record<string, unknown>, ...children: unknown[]): El {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { ...props, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
}
function text(value: string, o: { x?: number; right?: number; cy: number; size: number; weight: number; color: string; font?: string; width?: number; letterSpacing?: number; center?: boolean }): El {
  const height = Math.round(o.size * 1.4);
  return h("div", { style: { position: "absolute", top: o.cy - height / 2,
    ...(o.right !== undefined ? { right: o.right, justifyContent: "flex-end" } : { left: o.x }),
    ...(o.width ? { width: o.width } : {}), ...(o.center ? { justifyContent: "center" } : {}), height, display: "flex", alignItems: "center",
    fontFamily: o.font ?? SANS, fontSize: o.size, fontWeight: o.weight, color: o.color,
    letterSpacing: o.letterSpacing ?? 0, whiteSpace: "nowrap", overflow: "hidden" } }, value);
}
const svgUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

function card(o: { address: string | null; date?: string | null; mark: string; under: string | null; title: string; findings: string; findingsColor: string; counts: string; checks: ReturnType<typeof cardModel>["checks"]; pills?: string[] }): El {
  const m = DRAGON_MEDAL;
  const titleSize = o.title.length <= 14 ? 58 : o.title.length <= 22 ? 48 : 42;
  return h("div", { style: { position: "relative", width: OG_W, height: OG_H, display: "flex", background: "#090705" } },
    h("img", { src: OG_DRAGON_DATA_URL, width: OG_W, height: DRAGON_PANEL_TOP, style: { position: "absolute", left: 0, top: 0 } }),
    h("div", { style: { position: "absolute", left: 0, top: 0, width: OG_W, height: 132, display: "flex", background: "linear-gradient(180deg, rgba(0,0,0,0.88), rgba(0,0,0,0))" } }),
    h("div", { style: { position: "absolute", left: 0, top: DRAGON_PANEL_TOP, width: OG_W, height: OG_H - DRAGON_PANEL_TOP, display: "flex", background: "#090705", borderTop: `3px solid ${CARD_GOLD}` } }),
    text("SOLPORTAL", { x: 46, cy: 48, size: 40, weight: 700, color: "#f6e7c4", letterSpacing: 1 }),
    text("WALLET X-RAY", { x: 48, cy: 92, size: 24, weight: 700, color: CARD_GOLD, letterSpacing: 3 }),
    h("div", { style: { position: "absolute", left: 318, top: 28, height: 40, padding: "0 16px", display: "flex", alignItems: "center", borderRadius: 20, background: "rgba(10,7,4,0.9)", border: `2px solid ${CARD_GOLD}`, color: CARD_GOLD, fontFamily: SANS, fontSize: 22, fontWeight: 700 } }, "BETA"),
    o.address ? text(truncateAddress(o.address), { right: 46, cy: 48, size: 26, weight: 500, color: CARD_FG, font: MONO }) : null,
    o.date ? text(o.date, { right: 46, cy: 92, size: 22, weight: 500, color: CARD_MUTED }) : null,
    h("img", { src: svgUri(dragonMedalSvg(o.checks)), width: m.r * 2, height: m.r * 2, style: { position: "absolute", left: m.cx - m.r, top: m.cy - m.r } }),
    text(o.mark, { x: m.cx - 75, cy: m.cy - 14, size: o.mark.length > 1 ? 62 : 72, weight: 700, color: "#f6e7c4", width: 150, center: true }),
    o.under ? text(o.under, { x: m.cx - 60, cy: m.cy + DRAGON_SCORE_DY, size: 23, weight: 700, color: CARD_GOLD, width: 120, center: true }) : null,
    text(o.title, { x: DRAGON_COPY_X, cy: 422, size: titleSize, weight: 700, color: "#f6e7c4", width: 860 }),
    text(o.findings, { x: DRAGON_COPY_X, cy: 474, size: 32, weight: 600, color: o.findingsColor, width: 860 }),
    o.pills
      ? h("div", { style: { position: "absolute", left: DRAGON_COPY_X, top: 492, height: 36, display: "flex", gap: 12 } },
          o.pills.map((pill) => h("div", { style: { height: 36, padding: "0 16px", display: "flex", alignItems: "center", borderRadius: 18, background: "rgba(224,184,106,0.08)", border: `2px solid ${CARD_GOLD}`, color: "#f6e7c4", fontFamily: SANS, fontSize: 22, fontWeight: 600 } }, pill)))
      : text(o.counts, { x: DRAGON_COPY_X, cy: 510, size: 25, weight: 500, color: CARD_MUTED, width: 860 }),
    text(CARD_DISCLAIMER, { x: DRAGON_COPY_X, cy: 544, size: 22, weight: 400, color: CARD_MUTED }),
    text(XRAY_SITE_URL, { right: 46, cy: 544, size: 23, weight: 500, color: CARD_GOLD, font: MONO }),
  );
}

export function gradeCardElement(s: XrayShareSummary): El {
  const counts = { delegates: s.delegates, spam: s.spam, empty: s.empty, rentLamports: s.rentLamports, permanentDelegates: s.permanentDelegates, partial: s.partial };
  const m = cardModel(counts);
  return card({ address: s.address, date: shareScanDate(s), mark: m.grade, under: `${m.score}/100`, title: m.title,
    findings: m.findings, findingsColor: m.findingsColor, counts: countsLine(counts), checks: m.checks });
}
export function fallbackCardElement(): El {
  return card({ address: null, mark: "?", under: null, title: "X-ray any Solana wallet",
    findings: "Delegates · spam tokens · wasted rent", findingsColor: CARD_MUTED,
    counts: "", checks: [], pills: ["Read-only", "No signing", "No connect"] });
}

let fontCache: Array<{ name: string; data: ArrayBuffer; weight: 400 | 500 | 600 | 700; style: "normal" }> | null = null;
function fonts() {
  if (!fontCache) fontCache = OG_FONTS_B64.map((f) => {
    const buf = Buffer.from(f.data, "base64");
    return { name: f.name, weight: f.weight, style: "normal" as const, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
  });
  return fontCache;
}
export type OgExtraFont = { name: string; weight: 400 | 500 | 600 | 700; data: string };

/**
 * M5 render budget: identical cards render once per instance (bounded
 * memo + in-flight dedupe, keyed by the card's real inputs — ignored
 * query rotation can never force a fresh Satori/Resvg render), and at
 * most OG_MAX_CONCURRENT_RENDERS run at once with a bounded queue.
 */
export const OG_MEMO_MAX = 64;
export const OG_MAX_CONCURRENT_RENDERS = 2;
export const OG_MAX_QUEUED_RENDERS = 16;
const ogMemo = new Map<string, Promise<Uint8Array>>();
let ogActive = 0;
const ogWaiters: Array<() => void> = [];

async function withRenderBudget<T>(work: () => Promise<T>): Promise<T> {
  if (ogActive >= OG_MAX_CONCURRENT_RENDERS) {
    if (ogWaiters.length >= OG_MAX_QUEUED_RENDERS) throw new Error("og render budget exhausted");
    await new Promise<void>((resolve) => ogWaiters.push(resolve));
  }
  ogActive++;
  try {
    return await work();
  } finally {
    ogActive--;
    ogWaiters.shift()?.();
  }
}

export async function renderCardPng(element: El, extraFonts: readonly OgExtraFont[] = [], cacheKey?: string): Promise<Uint8Array> {
  const render = () =>
    withRenderBudget(async () => {
      const { satori, Resvg } = await renderer();
      const extra = extraFonts.map((f) => {
        const buf = Buffer.from(f.data, "base64");
        return { name: f.name, weight: f.weight, style: "normal" as const, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
      });
      const svg = await satori(element as unknown as ReactNode, { width: OG_W, height: OG_H, fonts: [...fonts(), ...extra] });
      return new Resvg(svg, { fitTo: { mode: "width", value: OG_W } }).render().asPng();
    });
  if (!cacheKey) return render();
  const hit = ogMemo.get(cacheKey);
  if (hit) {
    // LRU touch.
    ogMemo.delete(cacheKey);
    ogMemo.set(cacheKey, hit);
    return hit;
  }
  const promise = render().catch((err) => {
    ogMemo.delete(cacheKey);
    throw err;
  });
  ogMemo.set(cacheKey, promise);
  if (ogMemo.size > OG_MEMO_MAX) ogMemo.delete(ogMemo.keys().next().value as string);
  return promise;
}

/** Test hook: drop memoized OG renders. */
export function resetOgMemo(): void {
  ogMemo.clear();
}
let rendererPromise: Promise<{ satori: typeof satoriFn; Resvg: typeof ResvgClass }> | null = null;
function renderer() {
  rendererPromise ??= Promise.all([import("satori"), import("@resvg/resvg-js")])
    .then(([s, r]) => ({ satori: s.default, Resvg: r.Resvg }))
    .catch((err) => { rendererPromise = null; throw err; });
  return rendererPromise;
}
export async function renderXrayOg(summary: XrayShareSummary | null): Promise<Response> {
  const key = summary
    ? `xray:${createHash("sha256").update(JSON.stringify(summary)).digest("hex")}`
    : "xray:fallback";
  const png = await renderCardPng(summary ? gradeCardElement(summary) : fallbackCardElement(), [], key);
  return new Response(png as BodyInit, { status: 200, headers: {
    "content-type": "image/png", "content-length": String(png.byteLength),
    "cache-control": summary ? OG_CACHE_SIGNED : OG_CACHE_FALLBACK, "x-content-type-options": "nosniff" } });
}

/** Shared element helpers so other generic SolPortal previews use this one renderer. */
export { h as ogElement, text as ogText };
