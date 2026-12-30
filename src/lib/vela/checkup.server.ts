// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Weekly Checkup, server side: opt-in tokens, subscriptions, the Telegram commands, and the weekly cron run.
 *
 * Storage: the existing Upstash Redis (same KV_REST_API_* / UPSTASH_REDIS_REST_* pair and `new Redis({ url, token })`
 * pattern as src/lib/rate-store.ts), keys under "chk:". In-memory when Redis isn't configured (dev, tests).
 *   chk:tok:<token>   → { address, baseline? }   15 min TTL, single use (GETDEL)
 *   chk:sub:<chatId>  → CheckupWallet[] (max 3)   refreshed on every scan, expires after 90 days untouched
 *   chk:chats         → set of chat ids with a subscription
 *   chk:lock          → one weekly run at a time
 * Only public wallet addresses, Telegram chat ids, and derived grades/counts are stored. /stop deletes all of it.
 *
 * Read-only: no signing, no keys, no private data. No analytics, no tracking parameters in links.
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";
import { clientIp, getRateStore, redisCredentials } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { isSolanaAddress } from "@/lib/vela/address";
import { truncateAddress, type XrayReport } from "@/lib/vela/xray";
import { pickShareParams, type XrayShareParams } from "@/lib/vela/xray-share";
import { verifyShareParams } from "@/lib/vela/xray-share.server";
import {
  CHECKUP_MAX_WALLETS_PER_CHAT,
  CHECKUP_MIN_RESCAN_MS,
  CHECKUP_TEXT,
  CHECKUP_TOKEN_CHARS,
  CHECKUP_TOKEN_TTL_SEC,
  checkupMessage,
  checkupStartUrl,
  isCheckupToken,
  snapshotFromReport,
  xrayUrlFor,
  type CheckupSnapshot,
  type CheckupWallet,
} from "@/lib/vela/checkup";

export const CHECKUP_KEY_PREFIX = "chk:";
const SUB_TTL_SEC = 90 * 24 * 60 * 60;
const LOCK_TTL_SEC = 15 * 60;
/** Most wallets one weekly run scans (Helius credits, and the 60s function limit). Leftovers go first next week (oldest scan first). */
export const CHECKUP_MAX_SCANS_PER_RUN = 24;
/** Scans run in small batches so one run never bursts Helius. */
export const CHECKUP_BATCH_SIZE = 4;
/** Stop starting new scans after this long: one batch (≤8s X-ray budget) plus sends still fit in 60s. */
export const CHECKUP_RUN_BUDGET_MS = 45_000;

export type CheckupToken = { address: string; baseline: CheckupSnapshot | null; exp: number };

export interface CheckupStore {
  putToken(token: string, data: CheckupToken): Promise<void>;
  /** Returns and deletes the token (single use). Null when missing or expired. */
  takeToken(token: string, now: number): Promise<CheckupToken | null>;
  getWallets(chatId: number): Promise<CheckupWallet[]>;
  putWallets(chatId: number, wallets: CheckupWallet[]): Promise<void>;
  deleteChat(chatId: number): Promise<void>;
  chats(): Promise<number[]>;
  lock(now: number): Promise<boolean>;
  unlock(): Promise<void>;
}

export class MemoryCheckupStore implements CheckupStore {
  readonly tokens = new Map<string, CheckupToken>();
  readonly subs = new Map<number, CheckupWallet[]>();
  private lockedUntil = 0;
  async putToken(token: string, data: CheckupToken) {
    this.tokens.set(token, { ...data });
  }
  async takeToken(token: string, now: number) {
    const data = this.tokens.get(token) ?? null;
    this.tokens.delete(token);
    return data && data.exp > now ? data : null;
  }
  async getWallets(chatId: number) {
    return (this.subs.get(chatId) ?? []).map((w) => ({ ...w }));
  }
  async putWallets(chatId: number, wallets: CheckupWallet[]) {
    if (wallets.length)
      this.subs.set(
        chatId,
        wallets.map((w) => ({ ...w })),
      );
    else this.subs.delete(chatId);
  }
  async deleteChat(chatId: number) {
    this.subs.delete(chatId);
  }
  async chats() {
    return [...this.subs.keys()];
  }
  async lock(now: number) {
    if (now < this.lockedUntil) return false;
    this.lockedUntil = now + LOCK_TTL_SEC * 1000;
    return true;
  }
  async unlock() {
    this.lockedUntil = 0;
  }
}

type RedisLike = Pick<Redis, "set" | "get" | "getdel" | "del" | "sadd" | "srem" | "smembers">;

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Small allowance for clock skew between the instance that ran a scan and the one reading it. */
export const CHECKUP_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * A scan time that may be trusted for dating a snapshot or deferring the weekly rescan, else 0 (no
 * usable date, so the wallet is due). Undated (0/absent, e.g. a legacy share link), malformed and
 * implausibly future times are not usable: re-dating them to today would show an old scan as fresh
 * and skip the weekly scan, and a far-future time would skip it indefinitely.
 */
function usableScanAt(at: unknown, now: number): number {
  return typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at <= now + CHECKUP_CLOCK_SKEW_MS
    ? at
    : 0;
}

export function parseSnapshot(raw: unknown): CheckupSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== "wallet" && r.kind !== "inactive" && r.kind !== "incomplete") return null;
  const grade =
    typeof r.grade === "string" && ["A+", "A", "B", "C", "D", "F"].includes(r.grade)
      ? (r.grade as CheckupSnapshot["grade"])
      : null;
  const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
  const delegates = count(r.delegates);
  const spam = count(r.spam);
  const empty = count(r.empty);
  const score = r.score === null || r.score === undefined ? null : count(r.score);
  // Malformed counts/score/rent are not a clean zero: the snapshot is dropped, never shown verified.
  if (delegates === null || spam === null || empty === null) return null;
  if (r.score !== null && r.score !== undefined && (score === null || score > 100)) return null;
  if (typeof r.emptyRentSol !== "number" || !Number.isFinite(r.emptyRentSol) || r.emptyRentSol < 0) return null;
  const u = r.safetyUnchecked;
  const unchecked =
    u && typeof u === "object" && typeof (u as Record<string, unknown>).spam === "boolean" && typeof (u as Record<string, unknown>).issuerControl === "boolean"
      ? { spam: (u as Record<string, unknown>).spam as boolean, issuerControl: (u as Record<string, unknown>).issuerControl as boolean }
      : null;
  return {
    kind: r.kind,
    grade,
    score,
    delegates,
    spam,
    empty,
    emptyRentSol: r.emptyRentSol,
    ...(typeof r.spamRentSol === "number" && Number.isFinite(r.spamRentSol) && r.spamRentSol >= 0 ? { spamRentSol: r.spamRentSol } : {}),
    // Only a well-formed count/flags are kept; absent or malformed stays absent, and checkup.ts reads it unknown.
    ...(typeof r.permanentDelegates === "number" && Number.isSafeInteger(r.permanentDelegates) && r.permanentDelegates >= 0
      ? { permanentDelegates: r.permanentDelegates }
      : {}),
    ...(unchecked ? { safetyUnchecked: unchecked } : {}),
    // 0 when no well-formed scan time was recorded; never backfilled with the read time.
    at: typeof r.at === "number" && Number.isSafeInteger(r.at) && r.at > 0 ? r.at : 0,
  };
}

export function parseWallets(raw: unknown): CheckupWallet[] {
  const v = parseJson(raw);
  if (!Array.isArray(v)) return [];
  const out: CheckupWallet[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.address !== "string" || !isSolanaAddress(r.address)) continue;
    out.push({
      address: r.address,
      addedAt: num(r.addedAt),
      lastScanAt: num(r.lastScanAt),
      last: parseSnapshot(r.last),
    });
  }
  return out.slice(0, CHECKUP_MAX_WALLETS_PER_CHAT);
}

function parseToken(raw: unknown): CheckupToken | null {
  const v = parseJson(raw);
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.address !== "string" || !isSolanaAddress(r.address)) return null;
  return { address: r.address, baseline: parseSnapshot(r.baseline), exp: num(r.exp) };
}

export class RedisCheckupStore implements CheckupStore {
  private readonly redis: RedisLike;
  constructor(redis: RedisLike) {
    this.redis = redis;
  }
  async putToken(token: string, data: CheckupToken) {
    await this.redis.set(`${CHECKUP_KEY_PREFIX}tok:${token}`, JSON.stringify(data), {
      ex: CHECKUP_TOKEN_TTL_SEC,
    });
  }
  async takeToken(token: string, now: number) {
    const data = parseToken(await this.redis.getdel(`${CHECKUP_KEY_PREFIX}tok:${token}`));
    return data && data.exp > now ? data : null;
  }
  async getWallets(chatId: number) {
    return parseWallets(await this.redis.get(`${CHECKUP_KEY_PREFIX}sub:${chatId}`));
  }
  async putWallets(chatId: number, wallets: CheckupWallet[]) {
    if (!wallets.length) return this.deleteChat(chatId);
    await this.redis.set(`${CHECKUP_KEY_PREFIX}sub:${chatId}`, JSON.stringify(wallets), {
      ex: SUB_TTL_SEC,
    });
    await this.redis.sadd(`${CHECKUP_KEY_PREFIX}chats`, String(chatId));
  }
  async deleteChat(chatId: number) {
    await this.redis.del(`${CHECKUP_KEY_PREFIX}sub:${chatId}`);
    await this.redis.srem(`${CHECKUP_KEY_PREFIX}chats`, String(chatId));
  }
  async chats() {
    const ids = (await this.redis.smembers(`${CHECKUP_KEY_PREFIX}chats`)) as unknown[];
    return ids.map((id) => Number(id)).filter((id) => Number.isSafeInteger(id));
  }
  async lock(now: number) {
    const ok = await this.redis.set(`${CHECKUP_KEY_PREFIX}lock`, String(now), {
      nx: true,
      ex: LOCK_TTL_SEC,
    });
    return ok === "OK";
  }
  async unlock() {
    await this.redis.del(`${CHECKUP_KEY_PREFIX}lock`);
  }
}

let storeOverride: CheckupStore | null = null;
let storeCached: CheckupStore | null = null;

export function getCheckupStore(): CheckupStore {
  if (storeOverride) return storeOverride;
  if (!storeCached) {
    const creds = redisCredentials(process.env);
    storeCached = creds
      ? new RedisCheckupStore(new Redis({ url: creds.url, token: creds.token }))
      : new MemoryCheckupStore();
  }
  return storeCached;
}

/** Test hook. */
export function setCheckupStore(store: CheckupStore | null): void {
  storeOverride = store;
  storeCached = null;
}

// ---------- opt-in token ----------

export function newCheckupToken(): string {
  return randomBytes(16).toString("base64url").slice(0, CHECKUP_TOKEN_CHARS);
}

/**
 * Issues a 15-minute, single-use opt-in token for one PUBLIC address. When the page passes the scan's signed
 * share summary for the same address, its grade and counts become the baseline for "what changed", dated by
 * the signed scan time — never by the opt-in. A stale signed scan therefore stays due for the next weekly
 * run (the same one scan a due wallet would get; nothing is scanned here), and an undated legacy link
 * (generatedAt 0) or an implausibly future time yields no baseline at all rather than a fresh-looking one.
 */
export async function issueCheckupToken(
  address: string,
  share: XrayShareParams | null,
  now = Date.now(),
  store: CheckupStore = getCheckupStore(),
): Promise<string> {
  let baseline: CheckupSnapshot | null = null;
  const summary = share ? verifyShareParams(share) : null;
  const scannedAt = summary && !summary.legacy ? usableScanAt(summary.generatedAt, now) : 0;
  if (summary && summary.address === address && scannedAt) {
    baseline = {
      kind: "wallet",
      grade: summary.grade,
      score: summary.score,
      delegates: summary.delegates,
      spam: summary.spam,
      empty: summary.empty,
      emptyRentSol: summary.rentLamports / 1e9,
      // A current link carries the issuer count and one aggregated unfinished flag, not which check was
      // unfinished: a set flag therefore leaves the per-check flags unrecorded (unknown) rather than
      // claiming both unchecked.
      permanentDelegates: summary.permanentDelegates,
      ...(summary.partial ? {} : { safetyUnchecked: { spam: false, issuerControl: false } }),
      at: scannedAt,
    };
  }
  const token = newCheckupToken();
  await store.putToken(token, { address, baseline, exp: now + CHECKUP_TOKEN_TTL_SEC * 1000 });
  return token;
}

const NO_STORE = { "cache-control": "no-store" } as const;
export const CHECKUP_TOKEN_IP_PER_10MIN = 10;
export const CHECKUP_TOKEN_GLOBAL_PER_MIN = 120;

/** POST /api/checkup/token { address, share? } → { url } (t.me/SolPortalWalletbot?start=chk_<token>). App pages only. */
export async function handleCheckupToken(request: Request, now = Date.now()): Promise<Response> {
  if (!isFirstPartyBrowserRequest(request)) {
    return Response.json(
      { error: "This endpoint is only for the SolPortal app." },
      { status: 403, headers: NO_STORE },
    );
  }
  const read = await readBoundedBody(request, 4_096);
  if (!read.ok && read.reason === "too-large")
    return Response.json({ error: "Request too large." }, { status: 413, headers: NO_STORE });
  const raw = read.ok ? read.text : "";
  let body: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* handled below */
  }
  const address = typeof body.address === "string" ? body.address.trim() : "";
  if (!isSolanaAddress(address))
    return Response.json(
      { error: "Paste a valid Solana wallet address." },
      { status: 400, headers: NO_STORE },
    );
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "checkup-token:global", limit: CHECKUP_TOKEN_GLOBAL_PER_MIN, windowMs: 60_000 },
    { key: `checkup-token:${ip}`, limit: CHECKUP_TOKEN_IP_PER_10MIN, windowMs: 600_000 },
  ]);
  if (!rate.ok) {
    return Response.json(
      { error: "Too many requests. Try again in a few minutes." },
      { status: 429, headers: { ...NO_STORE, "retry-after": String(rate.retryAfterSec) } },
    );
  }
  const share =
    body.share && typeof body.share === "object"
      ? pickShareParams(body.share as Record<string, unknown>)
      : null;
  try {
    const token = await issueCheckupToken(address, share, now);
    return Response.json(
      { url: checkupStartUrl(token), expiresInSec: CHECKUP_TOKEN_TTL_SEC },
      { headers: NO_STORE },
    );
  } catch {
    return Response.json(
      { error: "Weekly Checkup is unavailable right now." },
      { status: 503, headers: NO_STORE },
    );
  }
}

// ---------- Telegram commands ----------

/** "/start chk_<token>": subscribes this chat to the token's address. Returns the reply text. */
export async function startCheckup(
  chatId: number,
  token: string,
  now = Date.now(),
  store: CheckupStore = getCheckupStore(),
): Promise<string> {
  if (!isCheckupToken(token)) return CHECKUP_TEXT.expired;
  try {
    const data = await store.takeToken(token, now);
    if (!data) return CHECKUP_TEXT.expired;
    const wallets = await store.getWallets(chatId);
    if (wallets.some((w) => w.address === data.address)) return CHECKUP_TEXT.already(data.address);
    if (wallets.length >= CHECKUP_MAX_WALLETS_PER_CHAT) return CHECKUP_TEXT.full;
    // The baseline counts as scanned when the signed scan ran, not when the link was tapped, so a
    // fresh X-ray counts as this week's and a stale one is already due. A stored baseline with no
    // usable date (undated or implausibly future) is dropped, never dated today.
    const baselineAt = data.baseline ? usableScanAt(data.baseline.at, now) : 0;
    wallets.push({
      address: data.address,
      addedAt: now,
      lastScanAt: baselineAt,
      last: baselineAt ? data.baseline : null,
    });
    await store.putWallets(chatId, wallets);
    return CHECKUP_TEXT.on(data.address);
  } catch {
    return CHECKUP_TEXT.unavailable;
  }
}

/** /stop: deletes the chat's subscription and everything saved for it. */
export async function stopCheckup(
  chatId: number,
  store: CheckupStore = getCheckupStore(),
): Promise<string> {
  try {
    const wallets = await store.getWallets(chatId);
    await store.deleteChat(chatId);
    return wallets.length ? CHECKUP_TEXT.stopped : CHECKUP_TEXT.notOn;
  } catch {
    return CHECKUP_TEXT.unavailable;
  }
}

export type CheckupOut = { text: string; button: { text: string; url: string } | null };

/** /checkup: the latest saved report for each wallet in this chat (no new scan, so no Helius credits). */
export async function checkupNow(
  chatId: number,
  store: CheckupStore = getCheckupStore(),
): Promise<CheckupOut[]> {
  let wallets: CheckupWallet[];
  try {
    wallets = await store.getWallets(chatId);
  } catch {
    return [{ text: CHECKUP_TEXT.unavailable, button: null }];
  }
  if (!wallets.length) return [{ text: CHECKUP_TEXT.notOn, button: null }];
  return wallets.map((w) => {
    const button = { text: "Open X-ray", url: xrayUrlFor(w.address) };
    if (!w.last)
      return {
        text: `Latest checkup · ${truncateAddress(w.address)}\n${CHECKUP_TEXT.pending}`,
        button,
      };
    const msg = checkupMessage(w.address, null, w.last, { heading: "Latest checkup" });
    const when =
      Number.isSafeInteger(w.last.at) && w.last.at > 0
        ? `Scanned ${new Date(w.last.at).toISOString().slice(0, 10)}.`
        : "Scan date not recorded.";
    return { text: `${msg.text}\n\n${when}`, button };
  });
}

// ---------- Telegram bot API ----------

export type TgSend = (
  chatId: number,
  text: string,
  button: CheckupOut["button"],
) => Promise<{ ok: boolean; blocked: boolean }>;

/** sendMessage with an optional URL button. The token is only ever used in the request URL, never logged. */
export function telegramSender(token: string, f: typeof fetch = fetch): TgSend {
  return async (chatId, text, button) => {
    try {
      const res = await f(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
          ...(button ? { reply_markup: { inline_keyboard: [[button]] } } : {}),
        }),
        signal: AbortSignal.timeout(5_000),
      });
      // 403: the user blocked the bot or deleted the chat.
      return { ok: res.ok, blocked: res.status === 403 };
    } catch {
      return { ok: false, blocked: false };
    }
  };
}

// ---------- weekly run ----------

export type ScanFn = (address: string) => Promise<XrayReport | "not-wallet" | null>;

export type CheckupRunDeps = {
  store?: CheckupStore;
  scan?: ScanFn;
  send: TgSend;
  now?: () => number;
  maxScans?: number;
  batchSize?: number;
  budgetMs?: number;
};

export type CheckupRunResult = {
  ok: boolean;
  locked?: boolean;
  chats: number;
  due: number;
  scanned: number;
  failed: number;
  sent: number;
  skippedRecent: number;
  deferred: number;
  removed: number;
};

/** Default scan: takes a slot from the shared X-ray cold-scan budget (xray-api.server.ts), then runs the X-ray. */
async function defaultScan(address: string): Promise<XrayReport | "not-wallet" | null> {
  const { takeColdScan } = await import("@/lib/vela/xray-api.server");
  const { loadXray, XrayNotWalletError } = await import("@/lib/vela/xray.server");
  if (!(await takeColdScan(Date.now()))) return null;
  try {
    return await loadXray(address);
  } catch (error) {
    if (error instanceof XrayNotWalletError) return "not-wallet";
    return null;
  }
}

/**
 * One weekly pass. Wallets scanned in the last 6 days are skipped; the rest are scanned oldest-first, each address
 * once even when several chats watch it, in small batches, capped per run and by a time budget.
 */
export async function runWeeklyCheckup(deps: CheckupRunDeps): Promise<CheckupRunResult> {
  const store = deps.store ?? getCheckupStore();
  const scan = deps.scan ?? defaultScan;
  const clock = deps.now ?? (() => Date.now());
  const maxScans = deps.maxScans ?? CHECKUP_MAX_SCANS_PER_RUN;
  const batchSize = Math.max(1, deps.batchSize ?? CHECKUP_BATCH_SIZE);
  const budgetMs = deps.budgetMs ?? CHECKUP_RUN_BUDGET_MS;
  const started = clock();
  const result: CheckupRunResult = {
    ok: true,
    chats: 0,
    due: 0,
    scanned: 0,
    failed: 0,
    sent: 0,
    skippedRecent: 0,
    deferred: 0,
    removed: 0,
  };

  if (!(await store.lock(started))) return { ...result, ok: false, locked: true };
  try {
    const chatIds = await store.chats();
    result.chats = chatIds.length;
    const subs = new Map<number, CheckupWallet[]>();
    // address → oldest lastScanAt among the chats due for it
    const due = new Map<string, number>();
    for (const chatId of chatIds) {
      const wallets = await store.getWallets(chatId);
      if (!wallets.length) {
        await store.deleteChat(chatId);
        continue;
      }
      subs.set(chatId, wallets);
      for (const w of wallets) {
        // Only a usable scan time can defer a wallet: undated or implausibly future storage is due
        // now (and orders oldest), never skipped as recent.
        const lastScanAt = usableScanAt(w.lastScanAt, started);
        if (lastScanAt && started - lastScanAt < CHECKUP_MIN_RESCAN_MS) {
          result.skippedRecent += 1;
          continue;
        }
        due.set(w.address, Math.min(due.get(w.address) ?? Number.POSITIVE_INFINITY, lastScanAt));
      }
    }
    const queue = [...due.entries()].sort((a, b) => a[1] - b[1]).map(([address]) => address);
    result.due = queue.length;
    const picked = queue.slice(0, Math.max(0, maxScans));
    result.deferred = queue.length - picked.length;

    const reports = new Map<string, XrayReport | "not-wallet">();
    for (let i = 0; i < picked.length; i += batchSize) {
      if (clock() - started > budgetMs) {
        result.deferred += picked.length - i;
        break;
      }
      const batch = picked.slice(i, i + batchSize);
      const out = await Promise.all(batch.map((address) => scan(address).catch(() => null)));
      batch.forEach((address, j) => {
        const report = out[j];
        if (report) {
          reports.set(address, report);
          result.scanned += 1;
        } else {
          result.failed += 1;
        }
      });
    }

    for (const [chatId, wallets] of subs) {
      let dirty = false;
      let blocked = false;
      const kept: CheckupWallet[] = [];
      for (const w of wallets) {
        const report = reports.get(w.address);
        if (!report) {
          kept.push(w);
          continue;
        }
        dirty = true;
        if (report === "not-wallet") continue; // drop it: it can't be graded
        const at = clock();
        const next = snapshotFromReport(report, at);
        if (!blocked) {
          const msg = checkupMessage(w.address, w.last, next);
          const sent = await deps.send(chatId, msg.text, {
            text: "Open X-ray",
            url: xrayUrlFor(w.address),
          });
          if (sent.ok) result.sent += 1;
          if (sent.blocked) blocked = true;
        }
        // An unfinished scan doesn't replace the last good one, so next week compares with real numbers.
        const keepLast = next.kind === "incomplete" || report.partial ? w.last : next;
        kept.push({ ...w, lastScanAt: at, last: keepLast });
      }
      if (blocked) {
        await store.deleteChat(chatId);
        result.removed += 1;
      } else if (dirty) {
        await store.putWallets(chatId, kept);
      }
    }
    return result;
  } finally {
    await store.unlock().catch(() => {});
  }
}

// ---------- cron route ----------

/** Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. Missing secret on the server → 503; wrong/missing header → 401. */
export function cronAuthorized(
  request: Request,
  env: NodeJS.Dict<string> = process.env,
): boolean | "unconfigured" {
  const secret = env.CRON_SECRET?.trim();
  if (!secret) return "unconfigured";
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const a = createHash("sha256").update(header.slice(7)).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export async function handleCheckupCron(
  request: Request,
  deps: Partial<CheckupRunDeps> & { env?: NodeJS.Dict<string>; fetch?: typeof fetch } = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const auth = cronAuthorized(request, env);
  if (auth === "unconfigured")
    return Response.json(
      { ok: false, error: "cron not configured" },
      { status: 503, headers: NO_STORE },
    );
  if (!auth) return Response.json({ ok: false }, { status: 401, headers: NO_STORE });
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token && !deps.send)
    return Response.json(
      { ok: false, error: "telegram not configured" },
      { status: 503, headers: NO_STORE },
    );
  const send = deps.send ?? telegramSender(token!, deps.fetch ?? fetch);
  try {
    const result = await runWeeklyCheckup({ ...deps, send });
    return Response.json(result, { status: result.locked ? 409 : 200, headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, error: "run failed" }, { status: 500, headers: NO_STORE });
  }
}
