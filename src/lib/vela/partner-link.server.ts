// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of the private partner stats link (/partner/link#k=<key>), for partners without Telegram.
 *
 * - XCHAIN_PARTNER_KEYS (server env): JSON {"<sha256 hex of key>":"<ref code>"}. Only hashes are stored;
 *   make a key with scripts/partner-link-key.mjs. Bad JSON, bad hashes and bad ref codes are dropped.
 * - POST /api/partner/link-stats takes the key in the x-partner-key header or a JSON body {"key": "..."},
 *   never the URL. It returns that one ref's stats (statsForRef: counts and USD sums only, no addresses).
 *   Every failure (no env, no key, wrong key, not from the app) is the same 404 "Link not found".
 *   20 requests per IP per minute.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { parseRefCode } from "@/lib/vela/xchain";
import { clientIp, readJsonBody } from "@/lib/vela/xchain.server";
import { getRateStore } from "@/lib/rate-store";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { statsForRef } from "@/lib/vela/partner-stats.server";
import { PARTNER_KEY_HEADER, isWellFormedPartnerKey } from "@/lib/vela/partner-link";

export const PARTNER_LINK_IP_PER_MIN = 20;
const HASH_RE = /^[0-9a-f]{64}$/;

export function hashPartnerKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** sha256 hex -> ref code. Never logs the env value. */
export function parsePartnerKeyMap(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const v = raw?.trim();
  if (!v) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(v);
  } catch {
    console.warn("[partner-link] XCHAIN_PARTNER_KEYS is not valid JSON; no partner links are active");
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.warn("[partner-link] XCHAIN_PARTNER_KEYS must be a JSON object; no partner links are active");
    return out;
  }
  for (const [h, ref] of Object.entries(parsed as Record<string, unknown>)) {
    const hash = h.trim().toLowerCase();
    const r = parseRefCode(ref);
    if (HASH_RE.test(hash) && r) out.set(hash, r);
  }
  return out;
}

/**
 * The ref for a raw key, or null. Hashes the key (or a placeholder when it is malformed) and compares it
 * against every entry with timingSafeEqual, without stopping early, so failures take about the same time.
 */
export function refForPartnerKey(key: unknown, map: Map<string, string>): string | null {
  const ok = isWellFormedPartnerKey(key);
  const given = Buffer.from(hashPartnerKey(ok ? key : "-"), "hex");
  let found: string | null = null;
  for (const [hash, ref] of map) {
    const want = Buffer.from(hash, "hex");
    if (want.length === given.length && timingSafeEqual(want, given) && ok && found === null) found = ref;
  }
  return found;
}

type Deps = { now?: number; env?: NodeJS.Dict<string> };
const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
export const NOT_FOUND_ERROR = "Link not found";
const notFound = () => json({ error: NOT_FOUND_ERROR }, 404);

async function keyFrom(request: Request): Promise<unknown> {
  const h = request.headers.get(PARTNER_KEY_HEADER);
  if (h) return h.trim();
  const body = await readJsonBody(request);
  return body?.key;
}

/** POST /api/partner/link-stats: one partner's own stats for a valid link key, else 404. */
export async function handlePartnerLinkStats(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now();
  const rate = await getRateStore().consume(now, [
    { key: `partner:link:${clientIp(request)}`, limit: PARTNER_LINK_IP_PER_MIN, windowMs: 60_000 },
  ]);
  if (!rate.ok) {
    return Response.json(
      { error: "Too many requests. Try again in a minute." },
      { status: 429, headers: { ...NO_STORE, "retry-after": String(Math.max(1, Math.ceil(rate.retryAfterSec))) } },
    );
  }
  const firstParty = isFirstPartyBrowserRequest(request);
  const key = await keyFrom(request);
  const ref = refForPartnerKey(key, parsePartnerKeyMap(env.XCHAIN_PARTNER_KEYS));
  if (!ref || !firstParty) return notFound();
  return json({ stats: await statsForRef(ref, now) });
}
