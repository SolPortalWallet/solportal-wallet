// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Canvas twin of the server dragon OG card. Truncated address only. */
import { XRAY_SITE_URL, permanentDelegateCount, truncateAddress, xraySafetyPartial, type XrayReport, type XrayScore } from "@/lib/vela/xray";
import { shareScanDate } from "@/lib/vela/xray-share";
import {
  CARD_DISCLAIMER, CARD_FG, CARD_GOLD, CARD_H, CARD_MUTED, CARD_W,
  DRAGON_COPY_X, DRAGON_MEDAL, DRAGON_PANEL_TOP, DRAGON_SCORE_DY, cardModel, countsLine, dragonMedalSvg,
} from "@/components/vela/xray-share-layout";

const SANS = '"Outfit", ui-sans-serif, system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => resolve(null); img.src = src; });
}
export async function renderShareCard(report: XrayReport & { score: XrayScore }): Promise<Blob> {
  const counts = { delegates: Array.isArray(report.delegates) ? report.delegates.length : Number.NaN, spam: Array.isArray(report.spam) ? report.spam.length : Number.NaN, empty: Array.isArray(report.empty) ? report.empty.length : Number.NaN,
    rentLamports: typeof report.emptyRentSol === "number" && Number.isFinite(report.emptyRentSol) && report.emptyRentSol >= 0 ? Math.round(report.emptyRentSol * 1e9) : Number.NaN,
    permanentDelegates: permanentDelegateCount(report.permanentDelegates), partial: xraySafetyPartial(report) };
  const m = cardModel(counts);
  const [dragon, medal] = await Promise.all([
    loadImage("/brand/dragon-share-frame.svg"),
    loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(dragonMedalSvg(m.checks))}`),
    document.fonts?.ready.catch(() => undefined),
  ]);
  const canvas = document.createElement("canvas"); canvas.width = CARD_W; canvas.height = CARD_H;
  const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("canvas unavailable");
  ctx.fillStyle = "#090705"; ctx.fillRect(0, 0, CARD_W, CARD_H);
  if (dragon) ctx.drawImage(dragon, 0, 0, CARD_W, DRAGON_PANEL_TOP);
  const shade = ctx.createLinearGradient(0, 0, 0, 132);
  shade.addColorStop(0, "rgba(0,0,0,0.88)"); shade.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shade; ctx.fillRect(0, 0, CARD_W, 132);
  ctx.fillStyle = "#090705"; ctx.fillRect(0, DRAGON_PANEL_TOP, CARD_W, CARD_H - DRAGON_PANEL_TOP);
  ctx.fillStyle = CARD_GOLD; ctx.fillRect(0, DRAGON_PANEL_TOP, CARD_W, 3);
  ctx.textBaseline = "middle";
  const draw = (value: string, x: number, y: number, size: number, weight: number, color: string, font = SANS, align: CanvasTextAlign = "left") => {
    ctx.font = `${weight} ${size}px ${font}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(value, x, y);
  };
  draw("SOLPORTAL", 46, 48, 40, 700, "#f6e7c4");
  draw("WALLET X-RAY", 48, 92, 24, 700, CARD_GOLD);
  ctx.strokeStyle = CARD_GOLD; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(318, 28, 92, 40, 20); ctx.stroke();
  draw("BETA", 364, 48, 22, 700, CARD_GOLD, SANS, "center");
  draw(truncateAddress(report.address), CARD_W - 46, 48, 26, 500, CARD_FG, MONO, "right");
  draw(shareScanDate(report), CARD_W - 46, 92, 22, 500, CARD_MUTED, SANS, "right");
  const d = DRAGON_MEDAL;
  if (medal) ctx.drawImage(medal, d.cx - d.r, d.cy - d.r, d.r * 2, d.r * 2);
  draw(m.grade, d.cx, d.cy - 14, m.grade.length > 1 ? 62 : 72, 700, "#f6e7c4", SANS, "center");
  draw(`${m.score}/100`, d.cx, d.cy + DRAGON_SCORE_DY, 23, 700, CARD_GOLD, SANS, "center");
  const titleSize = m.title.length <= 14 ? 58 : m.title.length <= 22 ? 48 : 42;
  draw(m.title, DRAGON_COPY_X, 422, titleSize, 700, "#f6e7c4");
  draw(m.findings, DRAGON_COPY_X, 474, 32, 600, m.findingsColor);
  draw(countsLine(counts), DRAGON_COPY_X, 510, 25, 500, CARD_MUTED);
  draw(CARD_DISCLAIMER, DRAGON_COPY_X, 544, 22, 400, CARD_MUTED);
  draw(XRAY_SITE_URL, CARD_W - 46, 544, 23, 500, CARD_GOLD, MONO, "right");
  return new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error("png failed")), "image/png"));
}
