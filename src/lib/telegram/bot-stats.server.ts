// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Anonymous daily usage count for the Telegram bot (@SolPortalWalletbot).
 *
 * What is stored, per UTC day ("YYYY-MM-DD"), and nothing else:
 *   - users:    distinct Telegram users who messaged the bot in a private chat that day
 *   - messages: private-chat messages the bot received
 *   - starts:   /start commands
 *
 * No Telegram user id, chat id, username, name, message text or IP is ever written anywhere.
 * De-duplication within a day uses a one-way keyed hash:
 *   daySalt  = HMAC-SHA256(server secret, "solportal-tg-dau-v1|" + day)   (rotates every UTC day)
 *   userHash = HMAC-SHA256(daySalt, userId), truncated to 128 bits
 * The server secret is the bot's webhook secret (derived from TELEGRAM_BOT_TOKEN, see webhookSecret in
 * src/routes/api/telegram-webhook.ts); it is never logged or returned.
 * The hash only lives as a "seen today" marker in the existing rate store (src/lib/rate-store.ts, keys
 * "rl:tgdau:<day>:<hash>") with a 48 h expiry. Because the salt changes daily, markers from different days
 * cannot be linked to each other, and they cannot be reversed without the server secret.
 *
 * Totals live in Redis hashes "tgstats:<day>" (same KV_REST_API_* / UPSTASH_REDIS_REST_* pair as the rate store),
 * kept 120 days; in memory when Redis is not configured (dev, tests).
 *
 * Fail-open: recordBotActivity never throws and gives up after STATS_TIMEOUT_MS, so counting can never
 * delay or break a bot reply.
 *
 * Read the totals (admin only): GET /api/telegram-stats with Authorization: Bearer <CRON_SECRET>.
 */
import { createHmac } from "node:crypto";
import { Redis } from "@upstash/redis";
import { getRateStore, redisCredentials, type RateStore } from "@/lib/rate-store";

export const STATS_KEY_PREFIX = "tgstats:";
export const DEDUPE_KEY_PREFIX = "tgdau:";
export const DEDUPE_TTL_MS = 48 * 60 * 60 * 1000;
export const STATS_TTL_SEC = 120 * 24 * 60 * 60;
export const STATS_TIMEOUT_MS = 500;
export const STATS_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type DayTotals = { day: string; users: number; messages: number; starts: number };
type Field = "users" | "messages" | "starts";

export interface BotStatsStore {
  incr(day: string, fields: Partial<Record<Field, number>>): Promise<void>;
  get(day: string): Promise<Omit<DayTotals, "day">>;
}

/** UTC day key for a timestamp. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Per-day salt derived from a server secret. One-way; changes every UTC day. */
export function daySalt(secret: string, day: string): Buffer {
  return createHmac("sha256", secret).update(`solportal-tg-dau-v1|${day}`).digest();
}

/** Anonymous, day-scoped user marker. Not reversible without the secret; not linkable across days. */
export function anonUserHash(secret: string, day: string, userId: number): string {
  return createHmac("sha256", daySalt(secret, day)).update(String(userId)).digest("hex").slice(0, 32);
}

function toCount(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export class MemoryBotStatsStore implements BotStatsStore {
  readonly days = new Map<string, Record<Field, number>>();
  async incr(day: string, fields: Partial<Record<Field, number>>) {
    const cur = this.days.get(day) ?? { users: 0, messages: 0, starts: 0 };
    for (const [k, v] of Object.entries(fields) as [Field, number][]) cur[k] += v;
    this.days.set(day, cur);
    if (this.days.size > 400) {
      const oldest = [...this.days.keys()].sort()[0];
      if (oldest) this.days.delete(oldest);
    }
  }
  async get(day: string) {
    const cur = this.days.get(day);
    return { users: cur?.users ?? 0, messages: cur?.messages ?? 0, starts: cur?.starts ?? 0 };
  }
}

type RedisLike = Pick<Redis, "hincrby" | "hgetall" | "expire">;

export class RedisBotStatsStore implements BotStatsStore {
  private readonly redis: RedisLike;
  constructor(redis: RedisLike) {
    this.redis = redis;
  }
  async incr(day: string, fields: Partial<Record<Field, number>>) {
    const key = `${STATS_KEY_PREFIX}${day}`;
    await Promise.all(Object.entries(fields).map(([k, v]) => this.redis.hincrby(key, k, v as number)));
    await this.redis.expire(key, STATS_TTL_SEC);
  }
  async get(day: string) {
    const h = ((await this.redis.hgetall(`${STATS_KEY_PREFIX}${day}`)) ?? {}) as Record<string, unknown>;
    return { users: toCount(h.users), messages: toCount(h.messages), starts: toCount(h.starts) };
  }
}

let storeOverride: BotStatsStore | null = null;
let storeCached: BotStatsStore | null = null;

export function getBotStatsStore(): BotStatsStore {
  if (storeOverride) return storeOverride;
  if (!storeCached) {
    const creds = redisCredentials(process.env);
    storeCached = creds ? new RedisBotStatsStore(new Redis({ url: creds.url, token: creds.token })) : new MemoryBotStatsStore();
  }
  return storeCached;
}

/** Test hook: inject a store (null restores the default). */
export function setBotStatsStore(store: BotStatsStore | null): void {
  storeOverride = store;
  storeCached = null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export type ActivityDeps = { store?: BotStatsStore; rate?: RateStore; timeoutMs?: number };

/**
 * Count one private-chat message. userId is used only to compute the day-scoped hash in memory; it is
 * never stored. Never throws.
 */
export async function recordBotActivity(
  secret: string | undefined,
  userId: number | undefined,
  isStart: boolean,
  now: number,
  deps: ActivityDeps = {},
): Promise<void> {
  try {
    if (!secret) return;
    const day = utcDay(now);
    const work = async () => {
      const fields: Partial<Record<Field, number>> = { messages: 1 };
      if (isStart) fields.starts = 1;
      if (typeof userId === "number" && Number.isSafeInteger(userId)) {
        const rate = deps.rate ?? getRateStore();
        const key = `${DEDUPE_KEY_PREFIX}${day}:${anonUserHash(secret, day, userId)}`;
        // limit 1: the first message of the day from this user is allowed (new), later ones are denied (seen).
        const first = await rate.consume(now, [{ key, limit: 1, windowMs: DEDUPE_TTL_MS }]);
        if (first.ok) fields.users = 1;
      }
      await (deps.store ?? getBotStatsStore()).incr(day, fields);
    };
    await withTimeout(work(), deps.timeoutMs ?? STATS_TIMEOUT_MS);
  } catch {
    // Fail-open: stats are best effort and must never affect the bot.
  }
}

/** Last `days` UTC days, newest first. */
export async function readBotStats(now: number, days = STATS_DAYS, store: BotStatsStore = getBotStatsStore()): Promise<DayTotals[]> {
  const keys = Array.from({ length: days }, (_, i) => utcDay(now - i * DAY_MS));
  const rows = await Promise.all(keys.map(async (day) => ({ day, ...(await store.get(day)) })));
  return rows;
}
