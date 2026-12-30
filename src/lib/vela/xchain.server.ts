// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of SOL -> GRAM: Instaswap calls, rate limits, and the partner ledger.
 *
 * - INSTASWAP_AFFILIATE_ID (server env, required; SolPortal's is F0S34SJY): attributes swaps to SolPortal's
 *   Instaswap partner account. Without it every /api/xchain route answers 503 "not configured".
 * - INSTASWAP_SUB_AFFILIATES (server env, optional): our partner ref code -> Instaswap sub-affiliate token,
 *   as JSON {"code":"token"} or "code=token,code2=token2". Sent as X-Sub-Affiliate-Id on quote, swap and status.
 * - INSTASWAP_WEBHOOK_SECRET (server env, optional): HMAC secret for POST /api/xchain/webhook. Unset = 404.
 * - INSTASWAP_UPSTREAM_PER_MIN (optional, default 18): one shared budget for all Instaswap calls. New partner
 *   accounts are limited to 20 requests/min (probation); raise this once Instaswap lifts it.
 * - XCHAIN_ADMIN_TOKEN (server env, optional): bearer token for GET /api/xchain/admin. Unset = the
 *   admin endpoint answers 404.
 * - Ledger: Upstash Redis (same KV_REST_API_* / UPSTASH_REDIS_REST_* pair as the rate store), memory
 *   fallback for local/preview. One JSON record per created swap plus a per-month id index.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { Redis } from "@upstash/redis";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { clientIp, getRateStore, rawClientIp, redisCredentials } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { INSTASWAP_API, canTransitionState, monthKey, type SwapRecord, type XchainState } from "@/lib/vela/xchain";

export function affiliateId(env: NodeJS.Dict<string> = process.env): string | null {
  const v = env.INSTASWAP_AFFILIATE_ID?.trim();
  return v ? v : null;
}

export const NOT_CONFIGURED = { error: "Swaps to other chains aren't available yet.", reason: "not_configured" } as const;
export const NO_STORE = { "cache-control": "no-store" } as const;

/* ---------------- rate limits ---------------- */

export type XchainRoute = "quote" | "swap" | "status";

/**
 * Per-IP and per-route budgets in front of the shared Instaswap budget (spendInstaswap). Status stays under
 * Instaswap's ~1,000/hour poll limit; the webhook keeps the log current without polling.
 */
export const XCHAIN_LIMITS: Record<XchainRoute, { ipPerMin: number; ipPerHour: number; globalPerMin: number; globalPerHour: number }> = {
  quote: { ipPerMin: 12, ipPerHour: 200, globalPerMin: 120, globalPerHour: 3_000 },
  swap: { ipPerMin: 3, ipPerHour: 10, globalPerMin: 30, globalPerHour: 300 },
  status: { ipPerMin: 10, ipPerHour: 240, globalPerMin: 60, globalPerHour: 900 },
};

/** Shared client-IP helper (rate-store); re-exported for the routes that already import it from here. */
export { clientIp };

function refuse(status: number, error: string, retryAfter?: number): Response {
  const headers: Record<string, string> = { ...NO_STORE };
  if (retryAfter !== undefined) headers["retry-after"] = String(Math.max(1, Math.ceil(retryAfter)));
  return Response.json({ error }, { status, headers });
}

/** Same first-party check as the paid routes, plus this route's own shared (Upstash) budgets. Null = go ahead. */
export async function guardXchain(request: Request, route: XchainRoute, now = Date.now()): Promise<Response | null> {
  if (!isFirstPartyBrowserRequest(request)) return refuse(403, "This endpoint is only for the SolPortal app.");
  const ip = clientIp(request);
  const l = XCHAIN_LIMITS[route];
  const r = await getRateStore().consume(now, [
    { key: `xchain:${route}:global`, limit: l.globalPerMin, windowMs: 60_000 },
    { key: `xchain:${route}:global:h`, limit: l.globalPerHour, windowMs: 3_600_000 },
    { key: `xchain:${route}:${ip}`, limit: l.ipPerMin, windowMs: 60_000 },
    { key: `xchain:${route}:h:${ip}`, limit: l.ipPerHour, windowMs: 3_600_000 },
  ]);
  if (r.ok) return null;
  if (r.failedKey?.includes(":global")) return refuse(429, "Swaps are busy right now. Try again in a minute.", r.retryAfterSec);
  return refuse(429, "Too many requests. Slow down and try again shortly.", r.retryAfterSec);
}

/* ---------------- Instaswap ---------------- */

export type Upstream = { ok: boolean; status: number; json: unknown; retryAfter?: string | null };

/** One Instaswap call with a timeout. Never throws; network errors come back as status 0. */
export async function instaswap(
  path: string,
  init: { method: "GET" | "POST"; body?: unknown; headers?: Record<string, string | null | undefined> },
  f: typeof fetch = fetch,
): Promise<Upstream> {
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(init.headers ?? {})) if (v) extra[k] = v;
  try {
    const res = await f(`${INSTASWAP_API}${path}`, {
      method: init.method,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...extra },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json, retryAfter: res.headers.get("retry-after") };
  } catch {
    return { ok: false, status: 0, json: null, retryAfter: null };
  }
}

export function upstreamPerMin(env: NodeJS.Dict<string> = process.env): number {
  const n = Number(env.INSTASWAP_UPSTREAM_PER_MIN);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 18;
}

/* ---------------- Instaswap token list ---------------- */

/**
 * Ids from GET /tokens-lite ("eth.pepe", "ton.gram", ...), cached ~10 minutes so quote/swap
 * validation does not fetch the list on every call. Null when the list cannot be loaded: the
 * caller falls back to the curated targets only.
 */
const TOKEN_IDS_TTL_MS = 10 * 60_000;
let tokenIdsCache: { at: number; ids: Set<string> } | null = null;

export async function loadInstaswapTokenIds(f: typeof fetch = fetch, now = Date.now()): Promise<Set<string> | null> {
  if (tokenIdsCache && now - tokenIdsCache.at < TOKEN_IDS_TTL_MS) return tokenIdsCache.ids;
  const u = await instaswap("/tokens-lite", { method: "GET" }, f);
  const root = u.ok && u.json && typeof u.json === "object" ? (u.json as Record<string, unknown>) : null;
  const list = Array.isArray(root?.tokens) ? root.tokens : null;
  if (!list) return null;
  const ids = new Set<string>();
  for (const item of list) {
    if (item && typeof item === "object") {
      const id = (item as Record<string, unknown>).id;
      if (typeof id === "string" && id) ids.add(id.toLowerCase());
    }
  }
  if (!ids.size) return null;
  tokenIdsCache = { at: now, ids };
  return ids;
}

/** Test hook: drop the cached token list. */
export function clearInstaswapTokenIds(): void {
  tokenIdsCache = null;
}

/** Spend one call of the shared Instaswap budget. False = over budget (answer 429 without calling). */
export async function spendInstaswap(now = Date.now(), env: NodeJS.Dict<string> = process.env): Promise<boolean> {
  const r = await getRateStore().consume(now, [{ key: "xchain:upstream", limit: upstreamPerMin(env), windowMs: 60_000 }]);
  return r.ok;
}

/* ---------------- sub-affiliates ---------------- */

/** Parses INSTASWAP_SUB_AFFILIATES: JSON {"code":"token"} or "code=token,code2=token2". Codes lowercased. */
export function parseSubAffiliates(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const v = raw?.trim();
  if (!v) return out;
  const add = (code: unknown, token: unknown) => {
    const c = typeof code === "string" ? code.trim().toLowerCase() : "";
    const t = typeof token === "string" ? token.trim() : "";
    if (/^[a-z0-9_-]{2,32}$/.test(c) && /^[A-Za-z0-9_.:-]{1,128}$/.test(t)) out.set(c, t);
  };
  if (v.startsWith("{")) {
    try {
      for (const [c, t] of Object.entries(JSON.parse(v) as Record<string, unknown>)) add(c, t);
    } catch {
      console.warn("[xchain] INSTASWAP_SUB_AFFILIATES is not valid JSON");
    }
    return out;
  }
  for (const pair of v.split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) add(pair.slice(0, i), pair.slice(i + 1));
  }
  return out;
}

export function subAffiliateFor(ref: string | null, env: NodeJS.Dict<string> = process.env): string | null {
  if (!ref) return null;
  return parseSubAffiliates(env.INSTASWAP_SUB_AFFILIATES).get(ref) ?? null;
}

/** The end user's real IP for Instaswap's endUserIp (not the /64-grouped rate-limit key). */
export function endUserIp(request: Request): string | null {
  const raw = rawClientIp(request);
  return isIP(raw) ? raw : null;
}

/* ---------------- webhook ---------------- */

/** True when X-Instaswap-Signature is "sha256=<hex HMAC-SHA256(secret, raw body)>" (bare hex accepted). */
export function verifyWebhookSignature(rawBody: string | Uint8Array, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const given = header.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(given, "hex"), expected);
}

/** Map an upstream failure to our status: 429 stays 429, other 4xx are a client problem (422), the rest 502/503. */
export function failStatus(u: Upstream): number {
  if (u.status === 429) return 429;
  if (u.status === 503) return 503;
  return u.status >= 400 && u.status < 500 ? 422 : 502;
}

/* ---------------- request bodies ---------------- */

export const XCHAIN_MAX_BODY = 4_096;

export async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  // M6: streaming bound, so a chunked body is cancelled at the cap
  // instead of buffered whole before the length check.
  const read = await readBoundedBody(request, XCHAIN_MAX_BODY);
  if (!read.ok) return null;
  const text = read.text;
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/* ---------------- ledger ---------------- */

export interface Ledger {
  put(rec: SwapRecord): Promise<void>;
  get(id: string): Promise<SwapRecord | null>;
  setState(id: string, state: XchainState, now: number, source?: "poll" | "webhook"): Promise<void>;
  month(month: string): Promise<SwapRecord[]>;
}

const REC_PREFIX = "xchain:swap:";
const MONTH_PREFIX = "xchain:month:";
/** Records are kept ~13 months so last year's same month can still be reconciled. */
const TTL_SEC = 400 * 24 * 3600;

export class MemoryLedger implements Ledger {
  private readonly recs = new Map<string, SwapRecord>();
  async put(rec: SwapRecord) {
    this.recs.set(rec.id, { ...rec });
  }
  async get(id: string) {
    const r = this.recs.get(id);
    return r ? { ...r } : null;
  }
  async setState(id: string, state: XchainState, now: number, source: "poll" | "webhook" = "poll") {
    const r = this.recs.get(id);
    // Forward-only: a replayed webhook / stale poll cannot roll the ledger back.
    if (r && canTransitionState(r.state, state)) this.recs.set(id, { ...r, state, updatedAt: now, stateSource: source });
  }
  async month(month: string) {
    return [...this.recs.values()].filter((r) => monthKey(r.createdAt) === month).map((r) => ({ ...r }));
  }
}

type RedisLike = Pick<Redis, "set" | "get" | "sadd" | "smembers" | "mget" | "expire">;

export class RedisLedger implements Ledger {
  private readonly redis: RedisLike;
  constructor(redis: RedisLike) {
    this.redis = redis;
  }
  async put(rec: SwapRecord) {
    const idx = MONTH_PREFIX + monthKey(rec.createdAt);
    await this.redis.set(REC_PREFIX + rec.id, JSON.stringify(rec), { ex: TTL_SEC });
    await this.redis.sadd(idx, rec.id);
    await this.redis.expire(idx, TTL_SEC);
  }
  async get(id: string) {
    return parseRecord(await this.redis.get(REC_PREFIX + id));
  }
  async setState(id: string, state: XchainState, now: number, source: "poll" | "webhook" = "poll") {
    const rec = await this.get(id);
    if (!rec || rec.state === state || !canTransitionState(rec.state, state)) return;
    await this.redis.set(REC_PREFIX + id, JSON.stringify({ ...rec, state, updatedAt: now, stateSource: source }), { ex: TTL_SEC });
  }
  async month(month: string) {
    const ids = (await this.redis.smembers(MONTH_PREFIX + month)) as string[];
    const out: SwapRecord[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      if (!chunk.length) continue;
      const rows = (await this.redis.mget(...chunk.map((id) => REC_PREFIX + id))) as unknown[];
      for (const row of rows) {
        const rec = parseRecord(row);
        if (rec) out.push(rec);
      }
    }
    return out;
  }
}

/** Upstash's client may hand back the parsed object or the raw string. */
export function parseRecord(raw: unknown): SwapRecord | null {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const r = v as SwapRecord;
  if (typeof r.id !== "string" || typeof r.createdAt !== "number" || typeof r.amountSol !== "number") return null;
  return r;
}

let ledgerOverride: Ledger | null = null;
let ledgerCached: Ledger | null = null;

export function getLedger(): Ledger {
  if (ledgerOverride) return ledgerOverride;
  if (!ledgerCached) {
    const creds = redisCredentials(process.env);
    ledgerCached = creds ? new RedisLedger(new Redis({ url: creds.url, token: creds.token })) : new MemoryLedger();
  }
  return ledgerCached;
}

/** Test hook. */
export function setLedger(l: Ledger | null): void {
  ledgerOverride = l;
  ledgerCached = null;
}

/* ---------------- admin auth ---------------- */

/** Constant-time bearer check against XCHAIN_ADMIN_TOKEN. Tokens shorter than 24 chars are never accepted. */
export function adminAuthorized(request: Request, env: NodeJS.Dict<string> = process.env): boolean {
  const expected = env.XCHAIN_ADMIN_TOKEN?.trim();
  if (!expected || expected.length < 24) return false;
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export function adminConfigured(env: NodeJS.Dict<string> = process.env): boolean {
  const t = env.XCHAIN_ADMIN_TOKEN?.trim();
  return Boolean(t && t.length >= 24);
}
