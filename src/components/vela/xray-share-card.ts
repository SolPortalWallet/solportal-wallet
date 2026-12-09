// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray share card: a 1200×630 PNG drawn on canvas ("Save card image"). Same design as the link-preview
 * card (lib/vela/xray-og.server.ts): the flame medal with the live grade and per-check ring on the left, the grade
 * title, what was found and a call to action on the right. Layout and copy come from xray-share-layout.ts.
 * Shows the truncated address only. Everything is drawn as shapes or plain text (no emoji glyphs) so it renders
 * the same on every device.
 */
import { XRAY_SITE_URL, truncateAddress, type XrayReport, type XrayScore } from "@/lib/vela/xray";
import {
  CHECK_RING_STROKE,
  MEDAL_CX,
  arcPath,
  checkSegments,
  ringPoint,
} from "@/components/vela/xray-medal";
import {
  CARD_CTA,
  CARD_DISCLAIMER,
  CARD_FG,
  CARD_GOLD,
  CARD_H,
  CARD_MUTED,
  CARD_W,
  COPY_BOTTOM,
  COPY_TOP,
  COPY_W,
  COPY_X,
  DISCLAIMER_CY,
  GRADE_ART_Y,
  MEDAL_BOX,
  MEDAL_CENTER,
  MEDAL_SCALE,
  SCORE_ART_Y,
  cardModel,
  medalToCard,
  type CardModel,
} from "@/components/vela/xray-share-layout";

const W = CARD_W;
const H = CARD_H;
const PAD = 64;
const SANS = '"Outfit", ui-sans-serif, system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
const GOLD = CARD_GOLD;
const FG = CARD_FG;
const MUTED = CARD_MUTED;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function ensureFonts() {
  const fonts = document.fonts;
  if (!fonts) return;
  await Promise.all(
    [
      `700 100px ${SANS}`,
      `600 30px ${SANS}`,
      `500 24px ${SANS}`,
      `400 22px ${SANS}`,
      `500 24px ${MONO}`,
    ].map((spec) => fonts.load(spec).catch(() => undefined)),
  );
  await fonts.ready.catch(() => undefined);
}

/** Only graded reports get a card (never-used and incomplete scans have no score). */
export async function renderShareCard(report: XrayReport & { score: XrayScore }): Promise<Blob> {
  const [logo, medal] = await Promise.all([
    loadImage("/icons/icon-512.png"),
    loadImage("/brand/xray-medal.webp"),
    ensureFonts(),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const m = cardModel({
    delegates: report.delegates.length,
    spam: report.spam.length,
    empty: report.empty.length,
    rentLamports: Math.max(0, Math.round(report.emptyRentSol * 1e9)),
  });

  drawBackdrop(ctx, m.color);
  drawMedal(ctx, medal, m);
  drawHeader(ctx, logo, report.address);
  drawCopy(ctx, m);

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png failed"))), "image/png"),
  );
}

function drawBackdrop(ctx: CanvasRenderingContext2D, color: string) {
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#14110d");
  bg.addColorStop(0.55, "#0a0908");
  bg.addColorStop(1, "#050506");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(224,184,106,0.04)";
  ctx.lineWidth = 1;
  for (let x = 40; x <= W; x += 40) line(ctx, x + 0.5, 0, x + 0.5, H);
  for (let y = 0; y <= H; y += 40) line(ctx, 0, y + 0.5, W, y + 0.5);
  const c = MEDAL_CENTER;
  const glow = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, 380);
  glow.addColorStop(0, hexA(color, 0.26));
  glow.addColorStop(0.5, hexA(color, 0.08));
  glow.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(1080, 0, 0, 1080, 0, 560);
  glow2.addColorStop(0, "rgba(224,184,106,0.13)");
  glow2.addColorStop(1, "rgba(224,184,106,0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(224,184,106,0.28)";
  ctx.lineWidth = 1.5;
  roundRect(ctx, 20.75, 20.75, W - 41.5, H - 41.5, 28);
  ctx.stroke();
}

function drawMedal(ctx: CanvasRenderingContext2D, medal: HTMLImageElement | null, m: CardModel) {
  if (medal) ctx.drawImage(medal, MEDAL_BOX.left, MEDAL_BOX.top, MEDAL_BOX.width, MEDAL_BOX.height);
  ctx.save();
  // Work in the artwork's own pixels so the ring matches the in-app ScoreMedal exactly.
  ctx.translate(MEDAL_BOX.left, MEDAL_BOX.top);
  ctx.scale(MEDAL_SCALE, MEDAL_SCALE);
  // Dark pool under the grade so it reads on the gold flame.
  ctx.save();
  ctx.translate(MEDAL_CX, GRADE_ART_Y + 4);
  ctx.scale(1, 118 / 140);
  const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, 140);
  pool.addColorStop(0, "rgba(0,0,0,0.9)");
  pool.addColorStop(0.55, "rgba(0,0,0,0.72)");
  pool.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = pool;
  ctx.beginPath();
  ctx.arc(0, 0, 140, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  const segs = checkSegments(m.checks.length);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const sg of segs) {
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = CHECK_RING_STROKE;
    ctx.stroke(new Path2D(arcPath(sg.start, sg.end)));
  }
  m.checks.forEach((check, i) => {
    const sg = segs[i];
    if (!sg) return;
    const c = check.ok ? m.color : check.color;
    const arc = new Path2D(arcPath(sg.start, sg.end));
    ctx.shadowColor = hexA(c, 0.8);
    ctx.shadowBlur = 16;
    ctx.strokeStyle = c;
    ctx.lineWidth = CHECK_RING_STROKE + 2;
    ctx.stroke(arc);
    ctx.shadowBlur = 0;
    const p = ringPoint(sg.mid);
    ctx.fillStyle = "#0b0a08";
    ctx.beginPath();
    ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.beginPath();
    if (check.ok) {
      ctx.moveTo(p.x - 9, p.y + 0.5);
      ctx.lineTo(p.x - 3, p.y + 7);
      ctx.lineTo(p.x + 9, p.y - 6);
    } else {
      ctx.moveTo(p.x, p.y - 10);
      ctx.lineTo(p.x, p.y + 1);
      ctx.moveTo(p.x, p.y + 9);
      ctx.lineTo(p.x, p.y + 9.5);
    }
    ctx.stroke();
  });
  ctx.restore();

  const g = medalToCard(MEDAL_CX, GRADE_ART_Y);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${m.gradeSize}px ${SANS}`;
  ctx.fillStyle = m.color;
  ctx.shadowColor = "rgba(0,0,0,0.95)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  ctx.fillText(m.grade, g.x, g.y + 4);
  ctx.shadowColor = hexA(m.color, 0.85);
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 0;
  ctx.fillText(m.grade, g.x, g.y + 4);
  const u = medalToCard(MEDAL_CX, SCORE_ART_Y);
  ctx.font = `700 32px ${SANS}`;
  ctx.fillStyle = "#ffd77a";
  ctx.shadowColor = "rgba(0,0,0,0.95)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.fillText(`${m.score}/100`, u.x, u.y);
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.textAlign = "left";
}

function drawHeader(ctx: CanvasRenderingContext2D, logo: HTMLImageElement | null, address: string) {
  if (logo) drawLogo(ctx, logo, PAD, 44, 52);
  ctx.textBaseline = "middle";
  ctx.fillStyle = FG;
  ctx.font = `600 30px ${SANS}`;
  ctx.fillText("SolPortal", PAD + 66, 70);
  const wordW = ctx.measureText("SolPortal").width;
  ctx.fillStyle = MUTED;
  ctx.font = `400 30px ${SANS}`;
  ctx.fillText("Wallet X-ray", PAD + 66 + wordW + 12, 70);
  const xrW = ctx.measureText("Wallet X-ray").width;
  pill(ctx, PAD + 66 + wordW + 12 + xrW + 14, 70, "BETA");

  ctx.font = `500 24px ${MONO}`;
  const addr = truncateAddress(address);
  const aw = ctx.measureText(addr).width + 40;
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  roundRect(ctx, W - PAD - aw, 46, aw, 48, 24);
  ctx.fill();
  ctx.strokeStyle = "rgba(224,184,106,0.3)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = FG;
  ctx.textAlign = "center";
  ctx.fillText(addr, W - PAD - aw / 2, 71);
  ctx.textAlign = "right";
  ctx.fillStyle = MUTED;
  ctx.font = `400 22px ${SANS}`;
  ctx.fillText(CARD_DISCLAIMER, W - PAD, DISCLAIMER_CY);
  ctx.textAlign = "left";
}

/** Canvas letter spacing (Chrome/Edge 99+, Safari 17+, Firefox 115+); a no-op where unsupported. */
function tracking(ctx: CanvasRenderingContext2D, px: number) {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ("letterSpacing" in c) c.letterSpacing = `${px}px`;
}

function drawCopy(ctx: CanvasRenderingContext2D, m: CardModel) {
  ctx.font = `700 ${m.titleSize}px ${SANS}`;
  tracking(ctx, -2);
  const titleLines = wrap(ctx, m.title, COPY_W, 2);
  const titleLineH = Math.round(m.titleSize * 1.02);
  // kicker 36 + 6 + title + 16 + findings 45 + 30 + rule 2 + 26 + cta 48 + 8 + url 45
  const total = 36 + 6 + titleLines.length * titleLineH + 16 + 45 + 30 + 2 + 26 + 48 + 8 + 45;
  let y = COPY_TOP + Math.max(0, (COPY_BOTTOM - COPY_TOP - total) / 2);
  ctx.textBaseline = "middle";
  tracking(ctx, 0);
  ctx.fillStyle = GOLD;
  ctx.font = `500 24px ${MONO}`;
  spaced(ctx, "WALLET SAFETY GRADE", COPY_X, y + 18, 3);
  y += 36 + 6;
  ctx.fillStyle = FG;
  ctx.font = `700 ${m.titleSize}px ${SANS}`;
  tracking(ctx, -2);
  for (const l of titleLines) {
    ctx.fillText(l, COPY_X, y + titleLineH / 2);
    y += titleLineH;
  }
  tracking(ctx, 0);
  y += 16;
  ctx.fillStyle = m.findingsColor;
  ctx.beginPath();
  ctx.arc(COPY_X + 7, y + 22, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `600 30px ${SANS}`;
  ctx.fillText(m.findings, COPY_X + 28, y + 22);
  y += 45 + 30;
  ctx.fillStyle = "rgba(224,184,106,0.28)";
  ctx.fillRect(COPY_X, y, COPY_W, 2);
  y += 2 + 26;
  ctx.fillStyle = FG;
  ctx.font = `700 38px ${SANS}`;
  tracking(ctx, -0.5);
  ctx.fillText(CARD_CTA, COPY_X, y + 24);
  const ctaW = ctx.measureText(CARD_CTA).width;
  tracking(ctx, 0);
  arrow(ctx, COPY_X + ctaW + 12 + 19, y + 24, 19);
  y += 48 + 8;
  ctx.fillStyle = GOLD;
  ctx.font = `500 30px ${MONO}`;
  ctx.fillText(XRAY_SITE_URL, COPY_X, y + 22);
}

function arrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.fillStyle = GOLD;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#14110d";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 9, cy);
  ctx.lineTo(cx + 8, cy);
  ctx.moveTo(cx + 1, cy - 7.5);
  ctx.lineTo(cx + 8.5, cy);
  ctx.lineTo(cx + 1, cy + 7.5);
  ctx.stroke();
  ctx.lineCap = "butt";
}

/** Greedy word wrap into at most `max` lines; the last line is ellipsised if it still overflows. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > width) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = fitText(ctx, lines.slice(max - 1).join(" "), width);
  return kept;
}

function spaced(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  spacing: number,
) {
  let cx = x;
  for (const ch of text) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + spacing;
  }
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function drawLogo(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  size: number,
) {
  // The ring fills ~76% of the square source; crop to it so the dark square edge never shows.
  const crop = img.width * 0.78;
  const sx = (img.width - crop) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, sx, sx, crop, crop, x, y, size, size);
  ctx.restore();
}

function pill(ctx: CanvasRenderingContext2D, x: number, cy: number, text: string) {
  ctx.font = `500 22px ${MONO}`;
  const w = ctx.measureText(text).width + 24;
  ctx.fillStyle = "rgba(224,184,106,0.14)";
  roundRect(ctx, x, cy - 17, w, 34, 17);
  ctx.fill();
  ctx.strokeStyle = "rgba(224,184,106,0.5)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = GOLD;
  ctx.textAlign = "center";
  ctx.fillText(text, x + w / 2, cy + 1);
  ctx.textAlign = "left";
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1);
  return `${out}…`;
}

function hexA(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
