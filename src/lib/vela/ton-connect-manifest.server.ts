// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/ton-connect-manifest: fetch one dApp's TON Connect manifest.
 *
 * It goes through the server because the CSP connect-src rightly blocks arbitrary https
 * from the wallet page, and widening it to `https:` for this would be a much bigger hole
 * than this route. That makes this an outbound-URL surface, so it carries the frame-check
 * SSRF rules whole: https only, port 443 or none, hostIsSafe (public name, every resolved
 * address public) on EVERY redirect hop, redirects by hand (max 3), a 6-second timeout,
 * a 64 KB bounded read, JSON content validated before anything comes back, first-party
 * guard, per-IP and global rate limits, generic errors, and the URL is never logged.
 * Residual, same as frame-check: DNS is checked, then fetch resolves again, so a hostile
 * resolver could rebind between the two; https certificate checks bound what that buys.
 */
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { hostIsSafe, type Resolver } from "@/lib/vela/frame-check.server";
import { TON_CONNECT_MANIFEST_CONTENT, TON_CONNECT_MANIFEST_NOT_FOUND, TonConnectError, validateTonConnectManifest, type TonConnectManifest } from "@/lib/vela/ton-connect";
import { clientIp } from "@/lib/vela/xchain.server";

export const MANIFEST_MAX_REDIRECTS = 3;
export const MANIFEST_TIMEOUT_MS = 6_000;
export const MANIFEST_MAX_BYTES = 64 * 1024;
const NO_STORE = { "cache-control": "no-store" } as const;

export type ManifestDeps = { fetch?: typeof fetch; resolve?: Resolver; now?: number };

function manifestUrl(v: unknown): URL | null {
  if (typeof v !== "string" || v.length > 1024) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && (u.port === "" || u.port === "443") && !u.username && !u.password ? u : null;
  } catch { return null; }
}

/** Read at most the cap; a body that keeps coming is refused, never buffered whole. */
async function readBounded(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MANIFEST_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return new TextDecoder().decode(all);
}

/**
 * Fetch and validate one manifest, WITH the final URL that served it after redirects.
 * That final host is the only authenticated identity a manifest has (manifest.url is a
 * claim inside the file); the client refuses ton_proof/SignData unless they match.
 * Throws TonConnectError (2 not found, 3 content).
 */
export async function fetchTonConnectManifest(rawUrl: unknown, deps: ManifestDeps = {}): Promise<{ manifest: TonConnectManifest; finalUrl: string }> {
  let url = manifestUrl(rawUrl);
  if (!url) throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
  const doFetch = deps.fetch ?? globalThis.fetch;
  for (let hop = 0; ; hop++) {
    if (!(await hostIsSafe(url.hostname, deps.resolve))) throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
    let res: Response;
    try {
      res = await doFetch(url, { redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS) });
    } catch {
      throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (location) {
      void res.body?.cancel().catch(() => {});
      if (hop >= MANIFEST_MAX_REDIRECTS) throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
      let next: URL | null = null;
      try { next = manifestUrl(new URL(location, url).toString()); } catch { /* refused below */ }
      if (!next) throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
      url = next;
      continue;
    }
    if (!res.ok) throw new TonConnectError(2, "That app's manifest couldn't be loaded.", TON_CONNECT_MANIFEST_NOT_FOUND);
    const text = await readBounded(res).catch(() => null);
    if (text === null) throw new TonConnectError(3, "That app's manifest isn't valid.", TON_CONNECT_MANIFEST_CONTENT);
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new TonConnectError(3, "That app's manifest isn't valid.", TON_CONNECT_MANIFEST_CONTENT); }
    return { manifest: validateTonConnectManifest(json), finalUrl: url.toString() };
  }
}

export async function handleTonConnectManifest(request: Request, deps: ManifestDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const read = await readBoundedBody(request, 4096);
  if (!read.ok) return json({ error: read.reason === "too-large" ? "Too large." : "Bad request." }, read.reason === "too-large" ? 413 : 400);
  const text = read.text;
  let b: Record<string, unknown>;
  try { b = JSON.parse(text) as Record<string, unknown>; } catch { return json({ error: "Bad request." }, 400); }
  const rate = await getRateStore().consume(deps.now ?? Date.now(), [
    { key: "tonmanifest:global", limit: 120, windowMs: 60_000 },
    { key: `tonmanifest:${clientIp(request)}`, limit: 10, windowMs: 60_000 },
  ]);
  if (!rate.ok) return json({ error: "Too many connect requests. Wait a minute.", code: 0 }, 429);
  try {
    return json(await fetchTonConnectManifest(b.url, deps));
  } catch (e) {
    const code = e instanceof TonConnectError ? e.code : 0;
    // wire is one of the canonical protocol strings (never a URL or host); the
    // client allowlists it again before it can reach the bridge.
    return json({ error: e instanceof Error ? e.message : "That app's manifest couldn't be loaded.", code, wire: e instanceof TonConnectError ? e.wireMessage : undefined }, code === 3 ? 400 : 502);
  }
}
