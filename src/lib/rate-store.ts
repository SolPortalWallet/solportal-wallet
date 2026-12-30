// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared rate-limit store (audit L1).
 *
 * Counters used to live in per-instance Maps and reset on every cold start.
 * When a Redis REST URL and token are set, this store is shared across Vercel
 * instances. The Vercel Marketplace Upstash integration injects
 * KV_REST_API_URL/KV_REST_API_TOKEN (used first). UPSTASH_REDIS_REST_URL/TOKEN
 * are accepted as a secondary pair. The client is constructed with
 * `new Redis({ url, token })` — never Redis.fromEnv(), and never the
 * read-only token. With no pair set outside production, limits are in-memory
 * first-hit windows; in production a missing/half pair denies (UnavailableRateStore)
 * instead of silently degrading global ceilings to per-instance memory.
 * Configured Redis that errors or exceeds RATE_STORE_TIMEOUT_MS fails closed
 * by default; RATE_STORE_FAIL_OPEN=1 allows the memory fallback only outside
 * production (see RedisRateStore).
 */
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { Redis } from "@upstash/redis";

export const RATE_STORE_PREFIX = "rl:";
export const RATE_STORE_TIMEOUT_MS = 300;

export type RateAlgorithm = "fixed" | "sliding";

export type RateConsume = {
  key: string;
  limit: number;
  windowMs: number;
  n?: number;
  algorithm?: RateAlgorithm;
};

export type RateResult = {
  ok: boolean;
  remaining: number;
  retryAfterSec: number;
  failedKey?: string;
};

export interface RateStore {
  readonly backend: "memory" | "redis" | "unavailable";
  consume(now: number, ops: RateConsume[]): Promise<RateResult>;
  peek(now: number, ops: RateConsume[]): Promise<RateResult>;
  reset(prefix?: string): void;
}

export type RedisExecute = (now: number, ops: RateConsume[], mode: "consume" | "peek") => Promise<RateResult>;

type RedisEvalClient = {
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
};

export type RedisRateStoreOptions = {
  execute?: RedisExecute;
  redis?: RedisEvalClient;
  fallback?: RateStore;
  timeoutMs?: number;
  prefix?: string;
  /** On Redis error/timeout, use the memory fallback instead of denying. Default: RATE_STORE_FAIL_OPEN=1 outside production. */
  failOpen?: boolean;
  /** Env the RATE_STORE_FAIL_OPEN / production rules read. Default: process.env. */
  env?: NodeJS.Dict<string> | NodeJS.ProcessEnv;
};

type FixedEntry = { n: number; t: number };

function incOf(op: RateConsume): number {
  return op.n ?? 1;
}

function retryAfterSec(t: number, windowMs: number, now: number): number {
  return Math.max(1, Math.ceil((t + windowMs - now) / 1000));
}

function allowed(remaining: number): RateResult {
  return { ok: true, remaining, retryAfterSec: 0 };
}

function denied(failedKey: string, retry: number): RateResult {
  return { ok: false, remaining: 0, retryAfterSec: retry, failedKey };
}

type Planned = { op: RateConsume; newn: number; t: number; retry: number; current: number | number[] };

/** In-memory first-hit fixed windows (and optional sliding windows). Per process only. */
export class MemoryRateStore implements RateStore {
  readonly backend = "memory" as const;
  private readonly fixed = new Map<string, FixedEntry>();
  private readonly sliding = new Map<string, number[]>();

  async consume(now: number, ops: RateConsume[]): Promise<RateResult> {
    const planned = this.evaluate(now, ops);
    if (!planned.ok) return planned.result;
    this.apply(now, planned.steps);
    return planned.result;
  }

  async peek(now: number, ops: RateConsume[]): Promise<RateResult> {
    return this.evaluate(now, ops).result;
  }

  reset(prefix?: string): void {
    if (!prefix) {
      this.fixed.clear();
      this.sliding.clear();
      return;
    }
    for (const map of [this.fixed, this.sliding]) {
      for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    }
  }

  private evaluate(now: number, ops: RateConsume[]): { ok: true; result: RateResult; steps: Planned[] } | { ok: false; result: RateResult; steps: Planned[] } {
    if (this.fixed.size + this.sliding.size > 10_000) this.evict(now);
    const steps: Planned[] = [];
    let minRemaining = Number.POSITIVE_INFINITY;
    let failed: RateResult | null = null;
    for (const op of ops) {
      const add = incOf(op);
      if (op.algorithm === "sliding") {
        const kept = (this.sliding.get(op.key) ?? []).filter((t) => now - t < op.windowMs);
        const newn = kept.length + add;
        const t = kept[0] ?? now;
        const retry = retryAfterSec(t, op.windowMs, now);
        steps.push({ op, newn, t, retry, current: kept });
        if (newn > op.limit) failed ??= denied(op.key, retry);
        minRemaining = Math.min(minRemaining, Math.max(0, op.limit - newn));
      } else {
        const hit = this.fixed.get(op.key);
        const fresh = !hit || now - hit.t >= op.windowMs;
        const n = fresh ? 0 : hit.n;
        const t = fresh ? now : hit.t;
        const newn = n + add;
        const retry = retryAfterSec(t, op.windowMs, now);
        steps.push({ op, newn, t, retry, current: n });
        if (newn > op.limit) failed ??= denied(op.key, retry);
        minRemaining = Math.min(minRemaining, Math.max(0, op.limit - newn));
      }
    }
    if (failed) return { ok: false, result: failed, steps };
    return { ok: true, result: allowed(Number.isFinite(minRemaining) ? minRemaining : 0), steps };
  }

  private apply(now: number, steps: Planned[]): void {
    for (const step of steps) {
      if (step.op.algorithm === "sliding") {
        const kept = Array.isArray(step.current) ? [...step.current] : [];
        for (let i = 0; i < incOf(step.op); i++) kept.push(now);
        this.sliding.set(step.op.key, kept);
      } else {
        this.fixed.set(step.op.key, { n: step.newn, t: step.t });
      }
    }
  }

  private evict(now: number): void {
    for (const [key, hit] of this.fixed) if (now - hit.t >= 60_000 * 60) this.fixed.delete(key);
    for (const [key, list] of this.sliding) {
      const kept = list.filter((t) => now - t < 60_000 * 60);
      if (kept.length === 0) this.sliding.delete(key);
      else this.sliding.set(key, kept);
    }
  }
}

/** Test double that records calls and delegates to MemoryRateStore. */
export class FakeRateStore implements RateStore {
  readonly backend = "memory" as const;
  readonly calls: { method: "consume" | "peek" | "reset"; now?: number; ops?: RateConsume[]; prefix?: string }[] = [];
  private readonly inner = new MemoryRateStore();

  async consume(now: number, ops: RateConsume[]): Promise<RateResult> {
    this.calls.push({ method: "consume", now, ops });
    return this.inner.consume(now, ops);
  }

  async peek(now: number, ops: RateConsume[]): Promise<RateResult> {
    this.calls.push({ method: "peek", now, ops });
    return this.inner.peek(now, ops);
  }

  reset(prefix?: string): void {
    this.calls.push({ method: "reset", prefix });
    this.inner.reset(prefix);
  }
}

/**
 * Production with no Redis pair configured: deny like a Redis outage instead of
 * silently counting per instance. Same denial shape consumers already handle;
 * backend "unavailable" also keeps Coinbase's backend === "redis" refusal closed.
 */
export class UnavailableRateStore implements RateStore {
  readonly backend = "unavailable" as const;
  async consume(): Promise<RateResult> {
    return denied("redis-unavailable", 5);
  }
  async peek(): Promise<RateResult> {
    return denied("redis-unavailable", 5);
  }
  reset(): void {}
}

const LUA = `
local now = tonumber(ARGV[1])
local mode = ARGV[2]
local nonce = ARGV[#ARGV]
local nops = #KEYS
local firstFailed = ""
local firstRetry = 0
local minRemaining = nil
local states = {}

for i = 1, nops do
  local key = KEYS[i]
  local base = 2 + (i - 1) * 5
  local limit = tonumber(ARGV[base + 1])
  local window = tonumber(ARGV[base + 2])
  local inc = tonumber(ARGV[base + 3])
  local algo = ARGV[base + 4]
  local logical = ARGV[base + 5]
  local n, t, newn, retry
  if algo == "sliding" then
    local minScore = now - window
    n = tonumber(redis.call("ZCOUNT", key, "(" .. minScore, "+inf"))
    local first = redis.call("ZRANGEBYSCORE", key, "(" .. minScore, "+inf", "WITHSCORES", "LIMIT", 0, 1)
    t = now
    if first[2] then t = tonumber(first[2]) end
    newn = n + inc
    retry = math.max(1, math.ceil((t + window - now) / 1000))
  else
    n, t = 0, now
    local raw = redis.call("GET", key)
    if raw then
      local colon = string.find(raw, ":", 1, true)
      if colon then
        local storedN = tonumber(string.sub(raw, 1, colon - 1))
        local storedT = tonumber(string.sub(raw, colon + 1))
        if storedT and now - storedT < window then
          n, t = storedN, storedT
        end
      end
    end
    newn = n + inc
    retry = math.max(1, math.ceil((t + window - now) / 1000))
  end
  local rem = limit - newn
  if rem < 0 then rem = 0 end
  if minRemaining == nil or rem < minRemaining then minRemaining = rem end
  if newn > limit and firstFailed == "" then
    firstFailed = logical
    firstRetry = retry
  end
  states[i] = {key = key, algo = algo, newn = newn, t = t, inc = inc, window = window}
end

if firstFailed ~= "" then
  return {0, 0, firstRetry, firstFailed}
end

if mode == "consume" then
  for i = 1, nops do
    local s = states[i]
    if s.algo == "sliding" then
      redis.call("ZREMRANGEBYSCORE", s.key, "-inf", now - s.window)
      for j = 1, s.inc do
        redis.call("ZADD", s.key, now, now .. "-" .. nonce .. "-" .. i .. "-" .. j)
      end
      redis.call("PEXPIRE", s.key, s.window)
    else
      local ttl = s.t + s.window - now
      if ttl < 1 then ttl = 1 end
      redis.call("SET", s.key, tostring(s.newn) .. ":" .. tostring(s.t), "PX", ttl)
    end
  end
end

return {1, minRemaining or 0, 0, ""}
`;

function parseLua(raw: unknown): RateResult {
  const row = Array.isArray(raw) ? raw : [];
  const ok = Number(row[0]) === 1;
  const remaining = Number(row[1] ?? 0);
  const retryAfterSec = Number(row[2] ?? 0);
  const failedKey = typeof row[3] === "string" && row[3] ? row[3] : undefined;
  return { ok, remaining, retryAfterSec, failedKey };
}

async function luaExecute(redis: RedisEvalClient, prefix: string, now: number, ops: RateConsume[], mode: "consume" | "peek"): Promise<RateResult> {
  if (ops.length === 0) return allowed(0);
  const keys = ops.map((op) => prefix + op.key);
  const args: (string | number)[] = [now, mode];
  for (const op of ops) {
    args.push(op.limit, op.windowMs, incOf(op), op.algorithm ?? "fixed", op.key);
  }
  // Unique per consume (L14): same-millisecond sliding members used to
  // collide on now-i-j and ZADD overwrote instead of counting.
  args.push(randomUUID());
  return parseLua(await redis.eval(LUA, keys, args));
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("rate-store timeout")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

/** Production per the codebase convention (NODE_ENV), refined by VERCEL_ENV when Vercel sets it (preview also runs NODE_ENV=production). */
export function isProductionEnv(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV ? env.VERCEL_ENV === "production" : env.NODE_ENV === "production";
}

/** True only when RATE_STORE_FAIL_OPEN=1 may take effect: never in production. */
export function rateStoreFailOpen(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): boolean {
  return !isProductionEnv(env) && env.RATE_STORE_FAIL_OPEN === "1";
}

/**
 * Redis-backed store. On a Redis error or timeout it fails closed (429) by default, since a
 * per-isolate memory counter would turn the global ceilings into per-instance ones (review #4)
 * and hand every instance a fresh copy of the shared upstream budget. The outage denial is
 * never put in the deny cache, so the first request after Redis answers again goes straight
 * through — a bounded, retryable refusal, not a bricked wallet or an open budget.
 * RATE_STORE_FAIL_OPEN=1 falls back to memory instead during an outage, but only
 * outside production (Manus audit 2026-12-11 L-01): production always stays
 * fail-closed, so a stray env flag can never turn the shared ceilings into
 * per-instance ones. An explicit failOpen option (tests) is still honoured.
 */
export class RedisRateStore implements RateStore {
  readonly backend = "redis" as const;
  private readonly execute: RedisExecute;
  private readonly fallback: RateStore;
  private readonly timeoutMs: number;
  private readonly failOpen: boolean;
  private readonly blocked = new Map<string, { key: string; resetAt: number }>();

  constructor(opts: RedisRateStoreOptions = {}) {
    const prefix = opts.prefix ?? RATE_STORE_PREFIX;
    if (opts.execute) this.execute = opts.execute;
    else if (opts.redis) this.execute = (now, ops, mode) => luaExecute(opts.redis!, prefix, now, ops, mode);
    else throw new Error("RedisRateStore needs a redis client or an execute function");
    this.fallback = opts.fallback ?? new MemoryRateStore();
    this.timeoutMs = opts.timeoutMs ?? RATE_STORE_TIMEOUT_MS;
    this.failOpen = opts.failOpen ?? rateStoreFailOpen(opts.env ?? process.env);
  }

  async consume(now: number, ops: RateConsume[]): Promise<RateResult> {
    const cached = this.cachedDeny(now, ops);
    if (cached) return cached;
    try {
      const result = await withTimeout(this.execute(now, ops, "consume"), this.timeoutMs);
      this.rememberDenied(now, ops, result);
      return result;
    } catch {
      if (!this.failOpen) return denied("redis-unavailable", 5);
      return this.fallback.consume(now, ops);
    }
  }

  async peek(now: number, ops: RateConsume[]): Promise<RateResult> {
    const cached = this.cachedDeny(now, ops);
    if (cached) return cached;
    try {
      const result = await withTimeout(this.execute(now, ops, "peek"), this.timeoutMs);
      this.rememberDenied(now, ops, result);
      return result;
    } catch {
      if (!this.failOpen) return denied("redis-unavailable", 5);
      return this.fallback.peek(now, ops);
    }
  }

  reset(prefix?: string): void {
    if (!prefix) this.blocked.clear();
    else for (const [id, entry] of this.blocked) if (entry.key.startsWith(prefix)) this.blocked.delete(id);
    this.fallback.reset(prefix);
  }

  /**
   * A denial is only a fact about the exact op that was refused. Tiered
   * budgets deliberately consume ONE counter at several limits (Toncenter:
   * optional/read/send against the same key), so caching by key alone let a
   * read-tier denial block sends that still had reserved headroom — for the
   * rest of the day window, in the day counter's case (re-audit 2026-12-11
   * M1). Cost is part of the identity too: refused at cost 3 does not prove
   * cost 1 would be refused. Anything not an exact match asks Redis again.
   */
  private static denyId(op: RateConsume): string {
    return JSON.stringify([op.key, op.limit, op.windowMs, op.algorithm ?? "fixed", incOf(op)]);
  }

  private cachedDeny(now: number, ops: RateConsume[]): RateResult | null {
    for (const op of ops) {
      const id = RedisRateStore.denyId(op);
      const entry = this.blocked.get(id);
      if (entry && now < entry.resetAt) {
        return denied(op.key, Math.max(1, Math.ceil((entry.resetAt - now) / 1000)));
      }
      if (entry && now >= entry.resetAt) this.blocked.delete(id);
    }
    return null;
  }

  private rememberDenied(now: number, ops: RateConsume[], result: RateResult): void {
    if (result.ok || !result.failedKey) return;
    // The store reports the first failed key; cache that op only. If the key
    // is not among the ops (a store bug), cache nothing rather than guess.
    const op = ops.find((o) => o.key === result.failedKey);
    if (!op) return;
    this.blocked.set(RedisRateStore.denyId(op), { key: op.key, resetAt: now + result.retryAfterSec * 1000 });
  }
}

let override: RateStore | null = null;
let cached: RateStore | null = null;
const cachedByTimeout = new Map<number, RateStore>();

function trimEnv(env: NodeJS.Dict<string> | NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

/** Credentials the Vercel Marketplace Upstash integration may inject. KV_* first; never the read-only token. */
export function redisCredentials(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const kvUrl = trimEnv(env, "KV_REST_API_URL");
  const kvToken = trimEnv(env, "KV_REST_API_TOKEN");
  if (kvUrl && kvToken) return { url: kvUrl, token: kvToken };
  const upstashUrl = trimEnv(env, "UPSTASH_REDIS_REST_URL");
  const upstashToken = trimEnv(env, "UPSTASH_REDIS_REST_TOKEN");
  if (upstashUrl && upstashToken) return { url: upstashUrl, token: upstashToken };
  return null;
}

let warnedMissingRedis = false;

export function createRateStore(
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
  timeoutMs: number = RATE_STORE_TIMEOUT_MS,
): RateStore {
  const creds = redisCredentials(env);
  if (creds) {
    try {
      return new RedisRateStore({
        redis: new Redis({ url: creds.url, token: creds.token }),
        timeoutMs,
        prefix: RATE_STORE_PREFIX,
        env,
      });
    } catch {
      // Malformed URL (e.g. a rediss:// value in the REST URL name): same fail-loud
      // path as a missing pair below, never a 500 with the value in the log.
      if (!warnedMissingRedis) {
        warnedMissingRedis = true;
        console.warn("[rate-store] WARNING: shared Redis URL is malformed in the KV/Upstash env names; check the values in Vercel");
      }
      return isProductionEnv(env) ? new UnavailableRateStore() : new MemoryRateStore();
    }
  }
  if (isProductionEnv(env)) {
    if (!warnedMissingRedis) {
      warnedMissingRedis = true;
      // Names only, never values. Fail loud: quota routes deny until the pair is set,
      // rather than global ceilings silently becoming per-instance memory counts.
      console.warn(
        "[rate-store] WARNING: shared Redis is not configured in production (set KV_REST_API_URL/KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN); quota routes are denied until it is",
      );
    }
    return new UnavailableRateStore();
  }
  return new MemoryRateStore();
}

/**
 * The shared store, or a same-Redis/keys/limits variant with a longer
 * timeout for routes whose Redis budget is bigger than the 300ms default
 * (Coinbase nonce ops, RPC proxy): a cold Upstash eval must not masquerade
 * as a spent rate limit there. Fail-closed rules are identical; a test
 * override wins over every variant.
 */
export function getRateStore(timeoutMs?: number): RateStore {
  if (override) return override;
  if (timeoutMs === undefined || timeoutMs === RATE_STORE_TIMEOUT_MS) {
    cached ??= createRateStore(process.env);
    return cached;
  }
  let store = cachedByTimeout.get(timeoutMs);
  if (!store) {
    store = createRateStore(process.env, timeoutMs);
    cachedByTimeout.set(timeoutMs, store);
  }
  return store;
}

/** Test hook: inject a store (pass null to clear). */
export function setRateStore(store: RateStore | null): void {
  override = store;
}

/** Test hook: drop the memoized default store so the next getRateStore() re-reads env. */
export function resetRateStoreCache(): void {
  cached = null;
  cachedByTimeout.clear();
  warnedMissingRedis = false;
}


/**
 * Normalize a client IP for RateStore keys (audit M2 limiter extras).
 * IPv4 is unchanged. IPv4-mapped IPv6 (`::ffff:a.b.c.d` or the hex form) is
 * treated as that IPv4 address. Other IPv6 addresses are grouped by /64 so one
 * allocated prefix cannot spread across 2^64 interface identifiers. Zone IDs
 * are stripped. Unparseable or invalid values share RATE_LIMIT_UNKNOWN_IP so
 * keys stay short and garbage X-Forwarded-For values cannot fan out.
 */
export const RATE_LIMIT_UNKNOWN_IP = "unknown";

export function rateLimitIp(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return RATE_LIMIT_UNKNOWN_IP;
  const ip = stripIpv6Zone(trimmed);
  const v4 = ipv4FromClientIp(ip);
  if (v4) return v4;
  if (isIP(ip) !== 6) return RATE_LIMIT_UNKNOWN_IP;
  const groups = parseIpv6(ip);
  if (!groups) return RATE_LIMIT_UNKNOWN_IP;
  return `${compressIpv6([...groups.slice(0, 4), 0, 0, 0, 0])}/64`;
}

/**
 * The one client-IP reader (L15). On a deployed platform (Vercel env or
 * NODE_ENV=production) only Vercel's trusted x-vercel-forwarded-for counts:
 * x-forwarded-for / x-real-ip are caller-spoofable and must never reset a
 * per-IP budget or Sybil bound. The fallback headers remain only for local
 * development/tests, where there is no trusted edge. First list entry,
 * trimmed; "" when no trusted header carries one.
 */
export function trustedIpOnly(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.VERCEL || env.VERCEL_ENV) || env.NODE_ENV === "production";
}

export function rawClientIp(request: Request, env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): string {
  const headers = trustedIpOnly(env)
    ? ["x-vercel-forwarded-for"]
    : ["x-vercel-forwarded-for", "x-forwarded-for", "x-real-ip"];
  for (const header of headers) {
    const first = request.headers.get(header)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return "";
}

/** Normalized trusted-edge IP, or null when absent/invalid (fail-closed callers). */
export function trustedClientIp(request: Request): string | null {
  const first = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (!first) return null;
  const ip = rateLimitIp(first);
  return ip === RATE_LIMIT_UNKNOWN_IP ? null : ip;
}

/** Rate-limit identity for a request: rawClientIp through the existing rateLimitIp normalization (/64, unknown). */
export function clientIp(request: Request): string {
  return rateLimitIp(rawClientIp(request));
}

function stripIpv6Zone(ip: string): string {
  const pct = ip.lastIndexOf("%");
  return pct === -1 ? ip : ip.slice(0, pct);
}

function ipv4FromClientIp(ip: string): string | null {
  if (isIP(ip) === 4) return ip;
  const dotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (dotted) return isIP(dotted[1]!) === 4 ? dotted[1]! : null;
  const groups = parseIpv6(ip);
  if (!groups) return null;
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    const a = (groups[6]! >> 8) & 0xff;
    const b = groups[6]! & 0xff;
    const c = (groups[7]! >> 8) & 0xff;
    const d = groups[7]! & 0xff;
    const mapped = `${a}.${b}.${c}.${d}`;
    return isIP(mapped) === 4 ? mapped : null;
  }
  return null;
}

function parseHexGroup(part: string): number | null {
  if (!part || part.length > 4 || /[^0-9a-fA-F]/.test(part)) return null;
  return Number.parseInt(part, 16);
}

function parseIpv6(ip: string): number[] | null {
  let input = ip;
  const dotted = ip.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) {
    const oct = dotted[2]!.split(".").map(Number);
    if (oct.some((n) => n > 255)) return null;
    const hi = ((oct[0]! << 8) | oct[1]!).toString(16);
    const lo = ((oct[2]! << 8) | oct[3]!).toString(16);
    input = `${dotted[1]}${hi}:${lo}`;
  }
  if (input.includes(".")) return null;
  const sides = input.split("::");
  if (sides.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const out: number[] = [];
    for (const part of side.split(":")) {
      const n = parseHexGroup(part);
      if (n === null) return null;
      out.push(n);
    }
    return out;
  };
  if (sides.length === 1) {
    const groups = parseSide(sides[0]!);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseSide(sides[0]!);
  const right = parseSide(sides[1]!);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function compressIpv6(groups: number[]): string {
  let bestStart = -1;
  let bestLen = 0;
  let i = 0;
  while (i < 8) {
    if (groups[i] === 0) {
      let j = i;
      while (j < 8 && groups[j] === 0) j += 1;
      const len = j - i;
      if (len > bestLen) {
        bestStart = i;
        bestLen = len;
      }
      i = j;
    } else {
      i += 1;
    }
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(":");
  const head = hex.slice(0, bestStart).join(":");
  const tail = hex.slice(bestStart + bestLen).join(":");
  return `${head}::${tail}`;
}
