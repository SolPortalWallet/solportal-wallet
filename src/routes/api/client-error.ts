// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { scrubSecrets } from "@/lib/vela/claim-scrub";

/** Client crash reports. Logged to Vercel runtime logs only; nothing is stored. */
const hits = new Map<string, { n: number; t: number }>();

export const CLIENT_ERROR_WINDOW_MS = 60_000;
export const CLIENT_ERROR_MAX_PER_WINDOW = 20;
/** Hard bound on remembered IPs: expired windows are pruned first, and a still-full map drops the new report. */
export const CLIENT_ERROR_MAX_IPS = 5_000;
/**
 * The reporter sends one message, one stack and a pathname, and the log line
 * keeps at most 500 + 2000 + 300 characters of them. 32 KiB is far above a
 * real browser stack in UTF-8/JSON escaping; an over-cap report is refused
 * rather than buffered, which costs at most one crash log line.
 */
export const CLIENT_ERROR_MAX_BODY_BYTES = 32 * 1024;

/**
 * Note one report from an IP; false when it is over the window limit or the
 * map is full of unexpired windows. The map can never grow past maxIps, and
 * an expired window never holds a slot (audit 2026-12-16: it never evicted).
 */
export function noteClientErrorHit(
  map: Map<string, { n: number; t: number }>,
  ip: string,
  now: number,
  maxIps = CLIENT_ERROR_MAX_IPS,
): boolean {
  const hit = map.get(ip);
  if (hit && now - hit.t < CLIENT_ERROR_WINDOW_MS) return ++hit.n <= CLIENT_ERROR_MAX_PER_WINDOW;
  if (hit) map.delete(ip);
  if (map.size >= maxIps) {
    for (const [key, value] of map) if (now - value.t >= CLIENT_ERROR_WINDOW_MS) map.delete(key);
    if (map.size >= maxIps) return false;
  }
  map.set(ip, { n: 1, t: now });
  return true;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let out = "";
  for (const ch of value.slice(0, max)) {
    const code = ch.charCodeAt(0);
    out += code === 10 || code >= 32 ? ch : " ";
  }
  return out;
}

/** The one log line for a report. Fragments and claim-link secrets are scrubbed from every field. */
export function clientErrorLine(body: Record<string, unknown>, ua: string | null): string {
  return JSON.stringify({
    message: scrubSecrets(text(body.message, 500)),
    stack: scrubSecrets(text(body.stack, 2000)),
    url: scrubSecrets(text(body.url, 300)),
    ua: text(ua, 200),
  });
}

export async function handleClientError(request: Request, now = Date.now()): Promise<Response> {
  if (!noteClientErrorHit(hits, clientIp(request), now)) return new Response(null, { status: 204 });
  const read = await readBoundedBody(request, CLIENT_ERROR_MAX_BODY_BYTES);
  if (!read.ok) return new Response(null, { status: read.reason === "too-large" ? 413 : 204 });
  let body: unknown;
  try {
    body = JSON.parse(read.text) as unknown;
  } catch {
    return new Response(null, { status: 204 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return new Response(null, { status: 204 });
  console.error("[client-error]", clientErrorLine(body as Record<string, unknown>, request.headers.get("user-agent")));
  return new Response(null, { status: 204 });
}

export const Route = createFileRoute("/api/client-error")({
  server: {
    handlers: {
      POST: async ({ request }) => handleClientError(request),
    },
  },
});
