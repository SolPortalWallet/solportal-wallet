// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * The one bounded POST body read for the small JSON routes (audit 2026-12-16,
 * unbounded bodies). A declared Content-Length over the cap is refused before
 * a byte is read, but the declaration is only a hint: the stream itself is
 * read chunk by chunk and cancelled the moment it passes the hard byte cap,
 * so a missing or lying header cannot buffer an unbounded request, and no
 * JSON parse ever runs on an over-cap body. The body is never logged here.
 *
 * Caps live with their routes and are sized from what the route's own client
 * can legitimately send, with headroom — never guessed tight enough to break
 * a real request.
 */
export type BoundedBody = { ok: true; text: string } | { ok: false; reason: "too-large" | "unreadable" };
export type BoundedBytes = { ok: true; bytes: Uint8Array } | { ok: false; reason: "too-large" | "unreadable" };

/** Raw-bytes form (webhook HMAC must verify the exact bytes sent, M6). */
export async function readBoundedBodyBytes(request: Request, maxBytes: number): Promise<BoundedBytes> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too-large" };
  if (!request.body) return { ok: true, bytes: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  return { ok: true, bytes: Buffer.concat(chunks) };
}

export async function readBoundedBody(request: Request, maxBytes: number): Promise<BoundedBody> {
  const read = await readBoundedBodyBytes(request, maxBytes);
  if (!read.ok) return read;
  // Non-fatal UTF-8, exactly like request.text(): bad bytes become U+FFFD and
  // the route's JSON parse refuses them, rather than a new error shape here.
  return { ok: true, text: Buffer.from(read.bytes).toString("utf8") };
}

/**
 * Bounded upstream response text (M8/L20): stream-cancel past maxBytes
 * instead of res.text()/res.json() buffering whatever upstream sends.
 * Returns null when over cap or unreadable; caller maps to its 502 shape.
 */
export async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readBoundedResponseJson(res: Response, maxBytes: number): Promise<unknown> {
  const text = await readBoundedResponseText(res, maxBytes);
  if (text === null) throw new Error("upstream body too large");
  return JSON.parse(text) as unknown;
}
