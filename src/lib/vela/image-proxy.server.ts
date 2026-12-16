// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/image?u=<https image>: privacy proxy for issuer-controlled art.
 *
 * This is deliberately not a general fetch proxy. It reuses the manifest/
 * frame-check SSRF rules (https/443 only, no credentials, public DNS on every
 * manual redirect hop), requires a first-party-looking browser request, has
 * per-IP/global budgets, a short timeout and a bounded streamed body, and
 * serves only bytes whose magic is a known image. The upstream content type
 * is never trusted. SVG is served sandboxed with no subresources; scripts in
 * an <img> do not run, and direct navigation gets the same locked policy.
 * Residuals, as frame-check: DNS can rebind between check and fetch (TLS
 * bounds it), and the issuer can still see SolPortal's server timing on a
 * cache miss — never the user's IP. URLs are never logged here.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore, type RateConsume } from "@/lib/rate-store";
import { hostIsSafe, type Resolver } from "@/lib/vela/frame-check.server";

export const IMAGE_MAX_REDIRECTS = 3;
export const IMAGE_TIMEOUT_MS = 6_000;
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
/**
 * Miss ceilings (quota, 2026-12-16). Only requests that reach this function
 * count: a CDN hit (s-maxage 7 days) or browser hit (1 day) never runs it, so
 * shared coin icons are charged about once a week, not once per user. The
 * 3 MiB cap stays (real NFT art); the counts are what bound the bill.
 *
 * Screen shape: a Market board is 80 coins (market-feed.server.ts), a TON
 * NFT page 24 (ton-nfts.server.ts), headlines 12, trending 40, and failed
 * Telegram art retries up to twice with a cache-busting query
 * (image-retry.ts). 300/min per IP stays, so a cold Market + NFT page + news
 * in one minute fits. A heavy cold hour — several Market tabs, ten NFT pages,
 * news and retries, counting every icon as a miss — is roughly 700-900
 * misses, so the per-IP hour cuts 3,000 to 1,200 and still leaves headroom.
 * Global 15,000/hour is about 187 all-miss cold Market screens (or 12 IPs at
 * their full hour) and 60,000/day is four such hours; beta traffic is far
 * under that because shared icons come from the CDN, not this function.
 *
 * Worst-case function egress at 3 MiB per miss, per fixed window:
 * before, the 3,000/min global alone allowed 180,000 misses/hour
 * (527 GiB/hour) and 4,320,000/day (12.4 TiB/day), 3,000/hour per IP
 * (8.8 GiB/hour). After: 15,000/hour (43.9 GiB), 60,000/day (175.8 GiB),
 * 1,200/hour per IP (3.5 GiB) — a 12x hour and 72x day cut. Real icons are
 * kilobytes, so this is the attacker ceiling, not expected use. Residuals:
 * fixed first-hit windows can burst across a reset (the minute cap bounds
 * the speed), about 13 IPs can spend the global day in four hours (art then
 * falls back below; CDN hits and the wallet are untouched), and without
 * shared Redis every counter is per-instance (rate-store.ts).
 */
export const IMAGE_GLOBAL_PER_MIN = 3_000;
export const IMAGE_GLOBAL_PER_HOUR = 15_000;
export const IMAGE_GLOBAL_PER_DAY = 60_000;
export const IMAGE_IP_PER_MIN = 300;
export const IMAGE_IP_PER_HOUR = 1_200;
export const IMAGE_HOUR_MS = 60 * 60_000;
export const IMAGE_DAY_MS = 24 * IMAGE_HOUR_MS;

/** Every miss ceiling for one caller, for one atomic rate-store consume: a denial charges nothing. */
export function imageProxyRateOps(ip: string): RateConsume[] {
  return [
    { key: "imageproxy:global", limit: IMAGE_GLOBAL_PER_MIN, windowMs: 60_000 },
    { key: "imageproxy:global:hour", limit: IMAGE_GLOBAL_PER_HOUR, windowMs: IMAGE_HOUR_MS },
    { key: "imageproxy:global:day", limit: IMAGE_GLOBAL_PER_DAY, windowMs: IMAGE_DAY_MS },
    { key: `imageproxy:${ip}`, limit: IMAGE_IP_PER_MIN, windowMs: 60_000 },
    { key: `imageproxy:hour:${ip}`, limit: IMAGE_IP_PER_HOUR, windowMs: IMAGE_HOUR_MS },
  ];
}
export type ImageProxyDeps = { fetch?: typeof fetch; resolve?: Resolver; now?: number };

function imageUrl(v: string | null): URL | null {
  if (!v || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && (!u.port || u.port === "443") && !u.username && !u.password ? u : null;
  } catch { return null; }
}

async function readBounded(res: Response): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) {
    void res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > IMAGE_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return all;
}

const starts = (b: Uint8Array, bytes: number[], at = 0) => bytes.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Content type from the bytes themselves, never the issuer's header. */
export function sniffImageType(b: Uint8Array): string | null {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return "image/gif";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (ascii(b, 4, "ftyp") && (ascii(b, 8, "avif") || ascii(b, 8, "avis"))) return "image/avif";
  if (starts(b, [0, 0, 1, 0]) || starts(b, [0, 0, 2, 0])) return "image/x-icon";
  if (ascii(b, 0, "BM")) return "image/bmp";
  // SVG only when the document really starts as SVG/XML and contains an svg
  // root near the front; an HTML page that merely mentions <svg> is refused.
  const head = new TextDecoder().decode(b.slice(0, 4096)).replace(/^\uFEFF/, "").trimStart();
  if (/^(?:<\?xml[\s>]|<!--|<!DOCTYPE\s+svg[\s>]|<svg[\s>])/i.test(head) && /<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

const refuse = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

/**
 * Graceful art when a miss ceiling denies: a tiny dark/gold tile instead of
 * the browser's broken-image mark (several art spots, e.g. Home
 * Collectibles, have no onError fallback of their own). The status stays an
 * honest 429: the HTML standard says an img must ignore whether the response
 * status was ok when deciding if the body is a valid image, exactly so
 * servers can return images with error responses and have them displayed
 * (html.spec.whatwg.org/multipage/images.html; real-device rendering still
 * unproven until Joe sees it). no-store, so the tile
 * is never CDN/browser cached in place of the real art, and no upstream is
 * fetched. The tile carries nothing from the requested URL.
 */
const FALLBACK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#171108"/><rect x="34" y="34" width="28" height="28" rx="4" transform="rotate(45 48 48)" fill="none" stroke="#e0b86a" stroke-width="3"/></svg>';
function rateLimitedArt(retryAfterSec: number): Response {
  return new Response(FALLBACK_SVG, {
    status: 429,
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
      "x-solportal-image-fallback": "rate-limited",
      "retry-after": String(Math.max(1, retryAfterSec)),
    },
  });
}

export async function handleImageProxy(request: Request, deps: ImageProxyDeps = {}): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) return refuse(403);
  let url = imageUrl(new URL(request.url).searchParams.get("u"));
  if (!url) return refuse(400);
  const rate = await getRateStore().consume(deps.now ?? Date.now(), imageProxyRateOps(clientIp(request)));
  if (!rate.ok) return rateLimitedArt(rate.retryAfterSec);
  const doFetch = deps.fetch ?? globalThis.fetch;
  for (let hop = 0; ; hop++) {
    if (!(await hostIsSafe(url.hostname, deps.resolve))) return refuse(400);
    let res: Response;
    try {
      res = await doFetch(url, {
        redirect: "manual",
        headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/x-icon" },
        signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      });
    } catch { return refuse(502); }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (location) {
      void res.body?.cancel().catch(() => {});
      if (hop >= IMAGE_MAX_REDIRECTS) return refuse(502);
      let next: URL | null = null;
      try { next = imageUrl(new URL(location, url).toString()); } catch { /* refused below */ }
      if (!next) return refuse(400);
      url = next;
      continue;
    }
    if (!res.ok) return refuse(502);
    const bytes = await readBounded(res).catch(() => null);
    const type = bytes ? sniffImageType(bytes) : null;
    if (!bytes || !type) return refuse(415);
    return new Response(bytes as BodyInit, {
      headers: {
        "content-type": type,
        "content-length": String(bytes.length),
        // Shared cache: most opens never reach the issuer at all.
        "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "referrer-policy": "no-referrer",
      },
    });
  }
}
