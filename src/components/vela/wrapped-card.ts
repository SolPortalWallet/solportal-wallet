// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet Wrapped share card: a 1080×1350 portrait PNG (fits X and Instagram feeds), drawn on canvas.
 * Truncated address only. Shapes and plain text, no emoji glyphs, so it renders the same everywhere.
 */
import { truncateAddress } from "@/lib/vela/xray";
import type { Wrapped } from "@/lib/vela/wrapped";
import { GRADE_COLOR } from "@/components/vela/xray-shared";

const W = 1080;
const H = 1350;
const SANS = '"Outfit", ui-sans-serif, system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
const GOLD = "#e0b86a";
const GOLD_HI = "#f6dfa6";
const FG = "#fbf7ef";
const SUB = "#d9d1c2";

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
  await Promise.all([`800 200px ${SANS}`, `700 60px ${SANS}`, `600 30px ${SANS}`, `600 24px ${MONO}`].map((spec) => fonts.load(spec).catch(() => undefined)));
  await fonts.ready.catch(() => undefined);
}

export async function renderWrappedCard(w: Wrapped): Promise<Blob> {
  const [logo] = await Promise.all([loadImage("/icons/icon-512.png"), ensureFonts()]);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");

  // Background: near-black with warm gold glows.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#1a140b");
  bg.addColorStop(0.5, "#0b0907");
  bg.addColorStop(1, "#050505");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  glow(ctx, 900, 120, 560, "rgba(224,184,106,0.22)");
  glow(ctx, 120, 1250, 520, "rgba(224,150,60,0.16)");

  // Gold frame.
  ctx.strokeStyle = "rgba(224,184,106,0.55)";
  ctx.lineWidth = 3;
  roundRect(ctx, 28, 28, W - 56, H - 56, 44);
  ctx.stroke();

  // Header: logo + name.
  if (logo) drawLogo(ctx, logo, 80, 80, 84);
  ctx.textBaseline = "middle";
  ctx.fillStyle = FG;
  ctx.font = `700 40px ${SANS}`;
  ctx.fillText("SolPortal", logo ? 184 : 80, 122);
  ctx.textAlign = "right";
  ctx.fillStyle = GOLD;
  ctx.font = `600 24px ${MONO}`;
  ctx.fillText(truncateAddress(w.address), W - 80, 122);
  ctx.textAlign = "left";

  // Title.
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = SUB;
  ctx.font = `700 40px ${SANS}`;
  ctx.fillText("SOLANA WALLET WRAPPED", 80, 262);
  const yearGrad = ctx.createLinearGradient(80, 300, 700, 470);
  yearGrad.addColorStop(0, GOLD_HI);
  yearGrad.addColorStop(1, GOLD);
  ctx.fillStyle = yearGrad;
  ctx.font = `800 210px ${SANS}`;
  ctx.fillText(String(w.year), 72, 455);

  // Grade badge (right).
  if (w.grade) {
    const color = GRADE_COLOR[w.grade] ?? GOLD;
    const cx = W - 190;
    const cy = 370;
    ctx.beginPath();
    ctx.arc(cx, cy, 108, 0, Math.PI * 2);
    ctx.fillStyle = hexA(color, 0.14);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = color;
    ctx.font = `800 96px ${SANS}`;
    ctx.textBaseline = "middle";
    ctx.fillText(w.grade, cx, cy - 6);
    ctx.font = `700 22px ${SANS}`;
    ctx.fillStyle = FG;
    ctx.fillText("WALLET GRADE", cx, cy + 136);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  // Headline.
  ctx.fillStyle = FG;
  ctx.font = `700 46px ${SANS}`;
  ctx.fillText(fit(ctx, w.headline, W - 160), 80, 572);

  // 8 tiles: 2 columns × 4 rows.
  const top = 604;
  const gap = 16;
  const tileW = (W - 160 - gap) / 2;
  const tileH = 132;
  w.tiles.slice(0, 8).forEach((tile, i) => {
    const x = 80 + (i % 2) * (tileW + gap);
    const y = top + Math.floor(i / 2) * (tileH + gap);
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    roundRect(ctx, x, y, tileW, tileH, 26);
    ctx.fill();
    ctx.strokeStyle = tile.key === "dust" || tile.key === "spam" ? "rgba(224,184,106,0.6)" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = GOLD;
    ctx.font = `700 22px ${SANS}`;
    ctx.fillText(tile.label.toUpperCase(), x + 26, y + 38);
    ctx.fillStyle = FG;
    ctx.font = `800 48px ${SANS}`;
    ctx.fillText(fit(ctx, tile.value, tileW - 52), x + 26, y + 88);
    ctx.fillStyle = SUB;
    ctx.font = `600 22px ${SANS}`;
    ctx.fillText(fit(ctx, tile.sub, tileW - 52), x + 26, y + 118);
  });

  // Footer.
  ctx.fillStyle = GOLD;
  ctx.font = `700 30px ${SANS}`;
  ctx.fillText("Get yours: app.solportalwallet.com/wrapped", 80, H - 92);
  ctx.fillStyle = SUB;
  ctx.font = `600 20px ${SANS}`;
  ctx.fillText("Read-only. A guide, not a security guarantee. Not financial advice.", 80, H - 58);

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png failed"))), "image/png"));
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  const g = ctx.createRadialGradient(x, y, 10, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawLogo(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, size: number) {
  const crop = img.width * 0.78;
  const sx = (img.width - crop) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, sx, sx, crop, crop, x, y, size, size);
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

function hexA(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
