// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of partner stats: who is a partner, Telegram Login verification, and the stats lookup.
 *
 * - XCHAIN_PARTNERS (server env): Telegram user id -> partner ref code, as JSON {"123456789":"gamea"}
 *   or "123456789=gamea,987654321=channelb". Several ids may share one ref. Unlisted ids are not partners.
 * - TELEGRAM_BOT_TOKEN (already used by the bot): verifies Login Widget and Mini App sign-ins. Never logged or returned.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { monthKey, parseRefCode, previousMonth } from "@/lib/vela/xchain";
import { clientIp, getLedger, readJsonBody } from "@/lib/vela/xchain.server";
import { getRateStore } from "@/lib/rate-store";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { verifyTelegramInitData } from "@/lib/telegram/verify-init-data.server";
import { monthStatsFor, partnerLinks, type PartnerStats } from "@/lib/vela/partner-stats";
import { getClaimFeeStore } from "@/lib/vela/claim-fee-stats.server";

export function parsePartnerMap(raw: string | undefined): Map<number, string> {
  const out = new Map<number, string>();
  const v = raw?.trim();
  if (!v) return out;
  const add = (id: unknown, ref: unknown) => {
    const n = Number(typeof id === "string" ? id.trim() : id);
    const r = parseRefCode(ref);
    if (Number.isSafeInteger(n) && n > 0 && r) out.set(n, r);
  };
  if (v.startsWith("{")) {
    try {
      for (const [id, ref] of Object.entries(JSON.parse(v) as Record<string, unknown>)) add(id, ref);
    } catch {
      console.warn("[partner] XCHAIN_PARTNERS is not valid JSON");
    }
    return out;
  }
  for (const pair of v.split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) add(pair.slice(0, i), pair.slice(i + 1));
  }
  return out;
}

export function partnerRefFor(telegramUserId: number, env: NodeJS.Dict<string> = process.env): string | null {
  return parsePartnerMap(env.XCHAIN_PARTNERS).get(telegramUserId) ?? null;
}

/** This month's and last month's numbers for one ref (UTC months). */
export async function statsForRef(ref: string, now = Date.now()): Promise<PartnerStats> {
  const thisM = monthKey(now);
  const lastM = previousMonth(thisM);
  const ledger = getLedger();
  const claimFees = getClaimFeeStore();
  const [a, b, ca, cb] = await Promise.all([ledger.month(thisM), ledger.month(lastM), claimFees.month(thisM), claimFees.month(lastM)]);
  return { ref, links: partnerLinks(ref), thisMonth: monthStatsFor(ref, thisM, a, ca), lastMonth: monthStatsFor(ref, lastM, b, cb) };
}

/* ---------------- Telegram Login Widget ---------------- */

/** Replay window for a signed Telegram login: 1 h (was 24 h; Manus audit 2026-12-11). Later step: a one-time session so a captured login cannot be replayed at all. */
export const LOGIN_MAX_AGE_SEC = 60 * 60;
const LOGIN_FIELDS = ["id", "first_name", "last_name", "username", "photo_url", "auth_date"] as const;

/**
 * Verifies Telegram Login Widget data (https://core.telegram.org/widgets/login#checking-authorization):
 * hash = HMAC-SHA256(key = SHA256(bot token), data_check_string of the other fields sorted by key).
 * Returns the Telegram user id, or null.
 */
export function verifyTelegramLogin(data: unknown, botToken: string, nowSec = Math.floor(Date.now() / 1000)): number | null {
  if (!botToken || !data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const hash = typeof d.hash === "string" ? d.hash.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const pairs: string[] = [];
  for (const k of LOGIN_FIELDS) {
    const v = d[k];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" && typeof v !== "number") return null;
    const s = String(v);
    if (s.length > 512) return null;
    pairs.push(`${k}=${s}`);
  }
  pairs.sort();
  const key = createHash("sha256").update(botToken).digest();
  const computed = createHmac("sha256", key).update(pairs.join("\n")).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== computed.length || !timingSafeEqual(given, computed)) return null;
  const authDate = Number(d.auth_date);
  if (!Number.isFinite(authDate) || nowSec - authDate > LOGIN_MAX_AGE_SEC || authDate - nowSec > 60) return null;
  const id = Number(d.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The bot's numeric id (the part of the token before ":"). Public: Telegram shows it in the login URL. */
export function botIdFromToken(token: string | undefined): string | null {
  const m = token?.trim().match(/^(\d{5,15}):/);
  return m ? m[1]! : null;
}

/* ---------------- HTTP handlers ---------------- */


type Deps = { now?: number; env?: NodeJS.Dict<string> };
const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** GET /api/partner/config: the public bot id the page needs for Telegram's login URL. */
export function handlePartnerConfig(deps: Deps = {}): Response {
  const botId = botIdFromToken((deps.env ?? process.env).TELEGRAM_BOT_TOKEN);
  if (!botId) return json({ error: "telegram not configured" }, 503);
  return json({ botId });
}

/**
 * POST /api/partner/stats {initData} (inside the Telegram Mini App) or {login: {...Login Widget fields}}.
 * Verifies the Telegram signature with TELEGRAM_BOT_TOKEN, then returns only the caller's own ref stats,
 * or {partner:false}. 20 requests per IP per minute.
 */
export async function handlePartnerStats(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return json({ error: "telegram not configured" }, 503);
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const now = deps.now ?? Date.now();
  const rate = await getRateStore().consume(now, [{ key: `partner:stats:${clientIp(request)}`, limit: 20, windowMs: 60_000 }]);
  if (!rate.ok) return json({ error: "Too many requests." }, 429);
  const body = await readJsonBody(request);
  if (!body) return json({ error: "Bad request." }, 400);
  const nowSec = Math.floor(now / 1000);
  let userId: number | null = null;
  if (typeof body.initData === "string") userId = verifyTelegramInitData(body.initData, token, nowSec)?.id ?? null;
  else if (body.login) userId = verifyTelegramLogin(body.login, token, nowSec);
  if (!userId) return json({ error: "Telegram sign-in expired or invalid. Sign in again." }, 401);
  const ref = partnerRefFor(userId, env);
  if (!ref) return json({ partner: false });
  return json({ partner: true, stats: await statsForRef(ref, now) });
}
