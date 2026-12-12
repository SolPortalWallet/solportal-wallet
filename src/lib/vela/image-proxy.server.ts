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
import { clientIp, getRateStore } from "@/lib/rate-store";
import { hostIsSafe, type Resolver } from "@/lib/vela/frame-check.server";

export const IMAGE_MAX_REDIRECTS = 3;
export const IMAGE_TIMEOUT_MS = 6_000;
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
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

export async function handleImageProxy(request: Request, deps: ImageProxyDeps = {}): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) return refuse(403);
  let url = imageUrl(new URL(request.url).searchParams.get("u"));
  if (!url) return refuse(400);
  const rate = await getRateStore().consume(deps.now ?? Date.now(), [
    { key: "imageproxy:global", limit: 3_000, windowMs: 60_000 },
    { key: `imageproxy:${clientIp(request)}`, limit: 300, windowMs: 60_000 },
    { key: `imageproxy:hour:${clientIp(request)}`, limit: 3_000, windowMs: 60 * 60_000 },
  ]);
  if (!rate.ok) return refuse(429);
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
