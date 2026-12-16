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

export async function readBoundedBody(request: Request, maxBytes: number): Promise<BoundedBody> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too-large" };
  if (!request.body) return { ok: true, text: "" };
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
  // Non-fatal UTF-8, exactly like request.text(): bad bytes become U+FFFD and
  // the route's JSON parse refuses them, rather than a new error shape here.
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}
