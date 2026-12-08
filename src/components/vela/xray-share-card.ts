// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet X-ray share card: a 1200×630 PNG drawn on canvas. Shows the truncated address only.
 * Everything is drawn as shapes or plain text (no emoji glyphs) so it renders the same on every device.
 */
import { XRAY_DISCLAIMER, XRAY_SITE_URL, truncateAddress, type XrayReport, type XrayScore } from "@/lib/vela/xray";
import { GRADE_COLOR, checkSummaries, type Severity, SEVERITY_COLOR } from "@/components/vela/xray-shared";

const W = 1200;
const H = 630;
const SANS = '"Outfit", ui-sans-serif, system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
const GOLD = "#e0b86a";
const FG = "#f4efe6";
const MUTED = "#b6ae9f";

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
    [`700 100px ${SANS}`, `600 40px ${SANS}`, `500 20px ${SANS}`, `400 20px ${SANS}`, `500 20px ${MONO}`].map((spec) => fonts.load(spec).catch(() => undefined)),
  );
  await fonts.ready.catch(() => undefined);
}

/** Only graded reports get a card (never-used and incomplete scans have no score). */
export async function renderShareCard(report: XrayReport & { score: XrayScore }): Promise<Blob> {
  const [logo] = await Promise.all([loadImage("/icons/icon-512.png"), ensureFonts()]);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const color = GRADE_COLOR[report.score.grade] ?? GOLD;

  // Background: deep charcoal, warm glow top-right, faint grid.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#14110d");
  bg.addColorStop(0.55, "#0a0908");
  bg.addColorStop(1, "#050506");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(250, 300, 20, 250, 300, 420);
  glow.addColorStop(0, hexA(color, 0.16));
  glow.addColorStop(1, hexA(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(1080, 0, 10, 1080, 0, 520);
  glow2.addColorStop(0, "rgba(224,184,106,0.14)");
  glow2.addColorStop(1, "rgba(224,184,106,0)");
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(224,184,106,0.045)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }

  // Frame
  ctx.strokeStyle = "rgba(224,184,106,0.28)";
  ctx.lineWidth = 1.5;
  roundRect(ctx, 20, 20, W - 40, H - 40, 28);
  ctx.stroke();

  // Header: logo + wordmark + pill
  const pad = 64;
  if (logo) drawLogo(ctx, logo, pad, 52, 56);
  ctx.fillStyle = FG;
  ctx.font = `600 30px ${SANS}`;
  ctx.textBaseline = "middle";
  ctx.fillText("SolPortal", pad + 72, 80);
  const wordW = ctx.measureText("SolPortal").width;
  ctx.fillStyle = MUTED;
  ctx.font = `400 30px ${SANS}`;
  ctx.fillText("Wallet X-ray", pad + 72 + wordW + 14, 80);
  const xrW = ctx.measureText("Wallet X-ray").width;
  pill(ctx, pad + 72 + wordW + 14 + xrW + 16, 80, "BETA");

  // Address chip (top right)
  ctx.font = `500 22px ${MONO}`;
  const addr = truncateAddress(report.address);
  const aw = ctx.measureText(addr).width + 40;
  ctx.fillStyle = "rgba(255,255,255,0.05)";
  roundRect(ctx, W - pad - aw, 58, aw, 44, 22);
  ctx.fill();
  ctx.strokeStyle = "rgba(224,184,106,0.22)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.textAlign = "center";
  ctx.fillText(addr, W - pad - aw / 2, 81);
  ctx.textAlign = "left";

  // Score ring
  const cx = 228;
  const cy = 330;
  const r = 128;
  ctx.lineCap = "round";
  ctx.lineWidth = 20;
  ctx.strokeStyle = "rgba(255,255,255,0.07)";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  const pct = Math.max(0, Math.min(100, report.score.score)) / 100;
  const ring = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ring.addColorStop(0, lighten(color));
  ring.addColorStop(1, color);
  ctx.strokeStyle = ring;
  ctx.shadowColor = hexA(color, 0.45);
  ctx.shadowBlur = 24;
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(pct, 0.005));
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.lineCap = "butt";

  ctx.textAlign = "center";
  ctx.fillStyle = color;
  ctx.font = `700 ${report.score.grade.length > 1 ? 104 : 120}px ${SANS}`;
  ctx.fillText(report.score.grade, cx, cy - 12);
  ctx.fillStyle = MUTED;
  ctx.font = `500 24px ${SANS}`;
  ctx.fillText(`${report.score.score} / 100`, cx, cy + 62);
  ctx.textAlign = "left";

  // Title + checks
  const tx = 430;
  ctx.fillStyle = GOLD;
  ctx.font = `500 20px ${MONO}`;
  ctx.fillText("SAFETY REPORT CARD", tx, 196);
  ctx.fillStyle = FG;
  ctx.font = `700 56px ${SANS}`;
  ctx.fillText(fitText(ctx, report.score.title, W - pad - tx), tx, 252);

  const checks = checkSummaries(report);
  checks.forEach((check, i) => {
    const y = 330 + i * 66;
    const rowW = W - pad - tx;
    ctx.fillStyle = "rgba(255,255,255,0.035)";
    roundRect(ctx, tx, y - 26, rowW, 54, 14);
    ctx.fill();
    statusDot(ctx, tx + 30, y + 1, check.severity);
    ctx.fillStyle = FG;
    ctx.font = `500 24px ${SANS}`;
    ctx.fillText(check.label, tx + 58, y + 1);
    ctx.textAlign = "right";
    ctx.fillStyle = check.severity === "ok" ? SEVERITY_COLOR.ok : SEVERITY_COLOR[check.severity];
    ctx.font = `600 24px ${SANS}`;
    ctx.fillText(check.short, tx + rowW - 22, y + 1);
    ctx.textAlign = "left";
  });

  // Footer
  ctx.fillStyle = "rgba(224,184,106,0.22)";
  ctx.fillRect(pad, 538, W - pad * 2, 1);
  ctx.fillStyle = FG;
  ctx.font = `600 24px ${SANS}`;
  ctx.fillText("X-rayed by", pad, 572);
  const byW = ctx.measureText("X-rayed by ").width;
  ctx.fillStyle = GOLD;
  ctx.fillText("SolPortal", pad + byW, 572);
  ctx.fillStyle = MUTED;
  ctx.font = `400 17px ${SANS}`;
  ctx.fillText(XRAY_DISCLAIMER, pad, 600);
  ctx.textAlign = "right";
  ctx.fillStyle = FG;
  ctx.font = `500 22px ${MONO}`;
  ctx.fillText(XRAY_SITE_URL, W - pad, 572);
  ctx.fillStyle = MUTED;
  ctx.font = `400 17px ${SANS}`;
  ctx.fillText("Read-only · No wallet connect · Free", W - pad, 600);
  ctx.textAlign = "left";

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png failed"))), "image/png"));
}

function drawLogo(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, size: number) {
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
  ctx.font = `600 15px ${MONO}`;
  const w = ctx.measureText(text).width + 24;
  ctx.fillStyle = "rgba(224,184,106,0.14)";
  roundRect(ctx, x, cy - 15, w, 30, 15);
  ctx.fill();
  ctx.strokeStyle = "rgba(224,184,106,0.5)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = GOLD;
  ctx.textAlign = "center";
  ctx.fillText(text, x + w / 2, cy + 1);
  ctx.textAlign = "left";
}

function statusDot(ctx: CanvasRenderingContext2D, cx: number, cy: number, severity: Severity) {
  const c = SEVERITY_COLOR[severity];
  ctx.fillStyle = hexA(c, 0.16);
  ctx.beginPath();
  ctx.arc(cx, cy, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = c;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (severity === "ok") {
    ctx.moveTo(cx - 6, cy);
    ctx.lineTo(cx - 1.5, cy + 5);
    ctx.lineTo(cx + 7, cy - 5);
    ctx.stroke();
  } else {
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx, cy + 2);
    ctx.stroke();
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(cx, cy + 7, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = "butt";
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

function lighten(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const mix = (v: number) => Math.round(v + (255 - v) * 0.35);
  return `rgb(${mix((n >> 16) & 255)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}
