// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Public Drop fake-counter test, server side.
 *
 * Closed Preview-origin measurement only. Production refuses in code even if
 * the flag is set. There is no prize, custody, claim secret, fee, wallet
 * connect, or sender flow. Redis is the atomic authority: if Redis or
 * Turnstile verification is unavailable, entry fails closed and nothing is
 * counted. There is deliberately no per-instance memory fallback, because a
 * memory counter could crown two winners.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";
import { UnavailableRateStore, clientIp, createRateStore, getRateStore, redisCredentials, type RateStore } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import {
  DROP_TEST_CLAIM_WINDOW_MS,
  DROP_TEST_COMMAND_BUDGET,
  DROP_TEST_ENTRY_CAP,
  DROP_TEST_EXPIRY_MS,
  DROP_TEST_IP_ATTEMPT_LIMIT,
  DROP_TEST_IP_COUNTED_LIMIT,
  DROP_TEST_PREVIEW_ALIAS_ORIGIN,
  DROP_TEST_SIGNAL_TTL_SEC,
  GIVEAWAY_ORIGIN,
  dropTestCommitment,
  dropTestMode,
  type DropTestMode,
  isDropTestHarnessClaimWindowMs,
  isDropTestHarnessWinningEntry,
  isDropTestId,
  isDropTestIdempotencyKey,
  publicDropTestSnapshot,
  type DropTestEntryOutcome,
  type DropTestInternalState,
  type DropTestSnapshot,
  type DropTestState,
} from "@/lib/vela/drop-test";
import { dropTestRulesHash } from "@/lib/vela/giveaway-verify";
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  drawWeightedSpot,
  giveawayRulesVersionOrLegacy,
  giveawaySpotRange,
  isGiveawaySpot,
} from "@/lib/vela/giveaway-odds";

export const DROP_TEST_COOKIE = "sp_drop_test";
/**
 * Modeled Redis commands per surface, counted against the per-drop budget.
 * Weights cover the actual Lua redis.call count on the worst path plus the
 * pre-reads and rate-bucket eval, so the budget cannot undercount a flood.
 */
// Worst-path recount incl. rate-bucket eval (2 GET + 2 SET), pre-reads,
// transition writes, and audit trim: snapshot 18, entry 36, claim 24.
export const DROP_TEST_SNAPSHOT_WEIGHT = 18;
export const DROP_TEST_ENTRY_WEIGHT = 36;
export const DROP_TEST_CLAIM_WEIGHT = 24;
/** Separate drop-test rate buckets, checked before any drop Redis read. */
export const DROP_TEST_RATE_LIMITS = {
  page: { ip: 30, global: 300 },
  counter: { ip: 60, global: 600 },
  entry: { ip: 30, global: 300 },
  claim: { ip: 20, global: 120 },
} as const;
export type DropTestRateSurface = keyof typeof DROP_TEST_RATE_LIMITS;
const REDIS_TIMEOUT_MS = 3_000;
const BODY_MAX_BYTES = 4_096;
const SIGNAL_TTL_MS = DROP_TEST_SIGNAL_TTL_SEC * 1000;

export type DropTestConfig = {
  siteKey: string;
  secretKey: string;
  seedToken: string;
  fakeVerifier: boolean;
  mode: DropTestMode;
  /** Pinned success-link origin for this mode; never request origin. */
  linkOrigin: string;
};

export type DropTestEntryResult = {
  outcome: DropTestEntryOutcome | "not-found" | "idempotency-conflict";
  state: DropTestState | "not-found";
  count: number;
  ordinal: number | null;
  winner: boolean;
  replay: boolean;
};

export type DropTestClaimResult = {
  outcome: "claimed-sim" | "already-claimed-sim" | "not-winner" | "closed" | "not-found" | "paused-budget";
  state: DropTestState | "not-found";
  count: number;
};

export interface DropTestStore {
  seed(record: DropTestInternalState): Promise<boolean>;
  snapshot(id: string, now: number): Promise<DropTestInternalState | null | "paused-budget">;
  ipSalt(id: string): Promise<string | null>;
  idempotent(id: string, key: string, cookieHash: string): Promise<DropTestEntryResult | null>;
  enter(args: { id: string; now: number; cookieHash: string; ipHash: string; idempotencyKey: string }): Promise<DropTestEntryResult>;
  claim(args: { id: string; now: number; cookieHash: string }): Promise<DropTestClaimResult>;
}

export type DropTestTurnstileAction = "drop-test-entry" | "drop-test-claim";

export type DropTestVerifier = (args: {
  token: string;
  ip: string;
  hostname: string;
  idempotencyKey: string;
  action: DropTestTurnstileAction;
  config: DropTestConfig;
}) => Promise<boolean>;

export type DropTestDeps = {
  env?: NodeJS.Dict<string> | NodeJS.ProcessEnv;
  now?: number;
  store?: DropTestStore | null;
  verifier?: DropTestVerifier;
  rateStore?: RateStore;
  /** Page-load request, for the rate bucket and dedupe-cookie issuance. */
  request?: Request | null;
  /** Receives the Set-Cookie value when page load issues the dedupe cookie. */
  setCookieHeader?: (value: string) => void;
  randomBytes?: (n: number) => Uint8Array;
  randomWinningEntry?: () => number;
  fetch?: typeof fetch;
};

function trim(env: NodeJS.Dict<string> | NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Flag-off by default. Preview (or a local non-production server) only:
 * production refuses even when every test variable is present.
 */
export function dropTestConfig(
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
  hostname?: string | null,
): DropTestConfig | null {
  const mode = dropTestMode(env as Record<string, string | undefined>, hostname);
  if (!mode) return null;
  // The fake verifier is a local logic/visual seam only; it can never arm a
  // hosted Preview or giveaway-host run.
  const fakeVerifier = mode === "local" && trim(env, "DROP_TEST_FAKE_TURNSTILE") === "1";
  const siteKey = trim(env, "DROP_TEST_TURNSTILE_SITE_KEY") || (fakeVerifier ? "fake-site-key" : "");
  const secretKey = trim(env, "DROP_TEST_TURNSTILE_SECRET_KEY") || (fakeVerifier ? "fake-secret-key" : "");
  const seedToken = trim(env, "DROP_TEST_SEED_TOKEN");
  if (!siteKey || !secretKey || seedToken.length < 24) return null;
  return {
    siteKey,
    secretKey,
    seedToken,
    fakeVerifier,
    mode,
    linkOrigin: mode === "giveaway" ? GIVEAWAY_ORIGIN : DROP_TEST_PREVIEW_ALIAS_ORIGIN,
  };
}

function requestHostname(request: Request): string | null {
  try {
    return new URL(request.url).hostname;
  } catch {
    return null;
  }
}

function keys(id: string) {
  const prefix = `drop-test:${id}`;
  return {
    state: `${prefix}:state`,
    cookie: `${prefix}:cookie`,
    ipCount: `${prefix}:ip-count`,
    ipAttempts: `${prefix}:ip-attempts`,
    idem: `${prefix}:idem`,
    audit: `${prefix}:audit`,
    budget: `${prefix}:budget`,
  };
}

export const DROP_TEST_SEED_LUA = `
if redis.call("EXISTS", KEYS[1]) == 1 then return 0 end
redis.call("HSET", KEYS[1],
  "id", ARGV[1], "state", ARGV[2], "count", ARGV[3],
  "winningEntry", ARGV[4], "salt", ARGV[5], "commitment", ARGV[6],
  "rulesHash", ARGV[7], "createdAt", ARGV[8], "expiresAt", ARGV[9],
  "claimDeadline", ARGV[10], "winnerHash", ARGV[11], "ipSalt", ARGV[14],
  "claimWindowMs", ARGV[15], "harness", ARGV[16], "rulesVersion", ARGV[17])
redis.call("PEXPIRE", KEYS[1], ARGV[12])
redis.call("SET", KEYS[2], "0", "PX", ARGV[12])
redis.call("LPUSH", KEYS[3], ARGV[13])
redis.call("LTRIM", KEYS[3], 0, 499)
redis.call("PEXPIRE", KEYS[3], ARGV[12])
return 1
`;

const TRANSITION_LUA = `
local function transition(now)
  local state = redis.call("HGET", KEYS[1], "state")
  if not state then return nil end
  local expiresAt = tonumber(redis.call("HGET", KEYS[1], "expiresAt") or "0")
  local claimDeadline = tonumber(redis.call("HGET", KEYS[1], "claimDeadline") or "0")
  local nextState = state
  if state == "open" and now >= expiresAt then nextState = "expired" end
  if state == "opened" and claimDeadline > 0 and now >= claimDeadline then nextState = "unclaimed-rollover" end
  if nextState ~= state then
    redis.call("HSET", KEYS[1], "state", nextState)
    redis.call("LPUSH", KEYS[6], "transition|" .. state .. "|" .. nextState .. "|" .. tostring(now))
    redis.call("LTRIM", KEYS[6], 0, 499)
    redis.call("PEXPIRE", KEYS[6], ${SIGNAL_TTL_MS})
  end
  return nextState
end
`;

export const DROP_TEST_SNAPSHOT_LUA = `
${TRANSITION_LUA}
local now = tonumber(ARGV[1])
local weight = tonumber(ARGV[2])
local budgetLimit = tonumber(ARGV[3])
if redis.call("EXISTS", KEYS[1]) == 0 then return {} end
-- Snapshot reads are budget-exempt: edge cache + rate buckets bound them,
-- and charging polling against the entry budget paused healthy drops.
local state = transition(now)
if not state then return {} end
return redis.call("HGETALL", KEYS[1])
`;

export const DROP_TEST_ENTRY_LUA = `
${TRANSITION_LUA}
local now = tonumber(ARGV[1])
local cookieHash = ARGV[2]
local ipHash = ARGV[3]
local idemKey = ARGV[4]
local claimWindowMs = tonumber(redis.call("HGET", KEYS[1], "claimWindowMs") or ARGV[5])
local entryCap = tonumber(ARGV[6])
local ipCountedLimit = tonumber(ARGV[7])
local ipAttemptLimit = tonumber(ARGV[8])
local budgetLimit = tonumber(ARGV[9])
local ttlMs = tonumber(ARGV[10])
if redis.call("EXISTS", KEYS[1]) == 0 then return {"not-found", "not-found", 0, 0, 0, 0} end
local budget = redis.call("INCRBY", KEYS[7], tonumber(ARGV[11]))
redis.call("PEXPIRE", KEYS[7], ttlMs)
local prior = redis.call("HGET", KEYS[5], idemKey)
if prior then
  local parts = {}
  for part in string.gmatch(prior, "[^|]+") do table.insert(parts, part) end
  if parts[1] ~= cookieHash then
    local count = tonumber(redis.call("HGET", KEYS[1], "count") or "0")
    local state = redis.call("HGET", KEYS[1], "state")
    return {"idempotency-conflict", state, count, 0, 0, 0}
  end
  return {parts[2], parts[3], tonumber(parts[4]), tonumber(parts[5]), tonumber(parts[6]), 1}
end
local state = transition(now)
local count = tonumber(redis.call("HGET", KEYS[1], "count") or "0")
local function remember(outcome, outState, outCount, ordinal, winner)
  redis.call("HSET", KEYS[5], idemKey, cookieHash .. "|" .. outcome .. "|" .. outState .. "|" .. tostring(outCount) .. "|" .. tostring(ordinal) .. "|" .. tostring(winner))
  redis.call("PEXPIRE", KEYS[5], ttlMs)
  return {outcome, outState, outCount, ordinal, winner, 0}
end
if state == "expired" then return remember("closed-expired", state, count, 0, 0) end
if state ~= "open" then return remember("closed-opened", state, count, 0, 0) end
if budget > budgetLimit then return {"paused-budget", state, count, 0, 0, 0} end
local attempts = redis.call("HINCRBY", KEYS[4], ipHash, 1)
redis.call("PEXPIRE", KEYS[4], ttlMs)
if attempts > ipAttemptLimit then return {"rate-limited-ip", state, count, 0, 0, 0} end
if redis.call("SISMEMBER", KEYS[2], cookieHash) == 1 then
  return remember("duplicate-cookie", state, count, 0, 0)
end
local ipCounted = tonumber(redis.call("HGET", KEYS[3], ipHash) or "0")
if ipCounted >= ipCountedLimit then return remember("duplicate-ip", state, count, 0, 0) end
if count >= entryCap then return remember("cap-reached", state, count, 0, 0) end
local ordinal = count + 1
local winningEntry = tonumber(redis.call("HGET", KEYS[1], "winningEntry") or "0")
local winner = 0
local nextState = "open"
if ordinal == winningEntry then winner = 1; nextState = "opened" end
redis.call("SADD", KEYS[2], cookieHash)
redis.call("PEXPIRE", KEYS[2], ttlMs)
redis.call("HINCRBY", KEYS[3], ipHash, 1)
redis.call("PEXPIRE", KEYS[3], ttlMs)
redis.call("HSET", KEYS[1], "count", ordinal, "state", nextState)
if winner == 1 then
  redis.call("HSET", KEYS[1], "claimDeadline", now + claimWindowMs, "winnerHash", cookieHash)
end
redis.call("LPUSH", KEYS[6], "entry|" .. tostring(ordinal) .. "|" .. cookieHash .. "|" .. ipHash .. "|" .. tostring(now) .. "|" .. tostring(winner))
redis.call("LTRIM", KEYS[6], 0, 499)
redis.call("PEXPIRE", KEYS[6], ttlMs)
return remember(winner == 1 and "winner" or "counted", nextState, ordinal, ordinal, winner)
`;

export const DROP_TEST_CLAIM_LUA = `
${TRANSITION_LUA}
local now = tonumber(ARGV[1])
local cookieHash = ARGV[2]
local ttlMs = tonumber(ARGV[3])
local weight = tonumber(ARGV[4])
local budgetLimit = tonumber(ARGV[5])
if redis.call("EXISTS", KEYS[1]) == 0 then return {"not-found", "not-found", 0} end
local budget = tonumber(redis.call("GET", KEYS[7]) or "0")
local count0 = tonumber(redis.call("HGET", KEYS[1], "count") or "0")
if budget + weight > budgetLimit then
  return {"paused-budget", redis.call("HGET", KEYS[1], "state"), count0}
end
redis.call("INCRBY", KEYS[7], weight)
redis.call("PEXPIRE", KEYS[7], ttlMs)
local state = transition(now)
local count = tonumber(redis.call("HGET", KEYS[1], "count") or "0")
local winnerHash = redis.call("HGET", KEYS[1], "winnerHash") or ""
if state == "claimed-sim" and winnerHash == cookieHash then return {"already-claimed-sim", state, count} end
if state ~= "opened" then return {"closed", state, count} end
if winnerHash ~= cookieHash then return {"not-winner", state, count} end
redis.call("HSET", KEYS[1], "state", "claimed-sim")
redis.call("LPUSH", KEYS[6], "claim-sim|" .. cookieHash .. "|" .. tostring(now))
redis.call("LTRIM", KEYS[6], 0, 499)
redis.call("PEXPIRE", KEYS[6], ttlMs)
return {"claimed-sim", "claimed-sim", count}
`;

type RedisEvalClient = {
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
  hget: (key: string, field: string) => Promise<unknown>;
};

async function withTimeout<T>(work: Promise<T>, ms = REDIS_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("drop-test redis timeout")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

function parseInternal(raw: unknown): DropTestInternalState | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const fields = new Map<string, string>();
  for (let i = 0; i + 1 < raw.length; i += 2) fields.set(String(raw[i]), String(raw[i + 1]));
  const id = fields.get("id") ?? "";
  const state = fields.get("state") as DropTestState;
  const count = Number(fields.get("count"));
  const winningEntry = Number(fields.get("winningEntry"));
  const createdAt = Number(fields.get("createdAt"));
  const expiresAt = Number(fields.get("expiresAt"));
  const claimDeadlineRaw = Number(fields.get("claimDeadline") ?? 0);
  if (!isDropTestId(id) || !["open", "opened", "expired", "claimed-sim", "unclaimed-rollover"].includes(state)) return null;
  if (![count, winningEntry, createdAt, expiresAt].every(Number.isFinite)) return null;
  // Envelopes seeded before weighted odds have no field: legacy v1.
  const storedVersion = fields.get("rulesVersion");
  if (storedVersion !== undefined && storedVersion !== "" && storedVersion !== "1" && storedVersion !== "2") return null;
  const rulesVersion = giveawayRulesVersionOrLegacy(Number(storedVersion));
  // Harness drops may hold any 1-50 spot by operator design; ordinary
  // envelopes must hold a spot inside their version's range.
  const harness = fields.get("harness") === "1";
  if (!harness && !isGiveawaySpot(rulesVersion, winningEntry)) return null;
  return {
    id,
    state,
    count,
    preset: 50,
    rangeMin: giveawaySpotRange(rulesVersion).min,
    rangeMax: giveawaySpotRange(rulesVersion).max,
    rulesVersion,
    entryCap: DROP_TEST_ENTRY_CAP,
    createdAt,
    expiresAt,
    claimDeadline: claimDeadlineRaw > 0 ? claimDeadlineRaw : null,
    claimWindowMs: Number(fields.get("claimWindowMs")) > 0 ? Number(fields.get("claimWindowMs")) : DROP_TEST_CLAIM_WINDOW_MS,
    harness,
    commitment: fields.get("commitment") ?? "",
    rulesHash: fields.get("rulesHash") ?? "",
    winningEntry,
    salt: fields.get("salt") ?? "",
    ipSalt: fields.get("ipSalt") ?? "",
    winnerHash: fields.get("winnerHash") || null,
  };
}

function parseEntryResult(raw: unknown): DropTestEntryResult {
  const row = Array.isArray(raw) ? raw : [];
  const ordinal = Number(row[3] ?? 0);
  return {
    outcome: String(row[0] ?? "not-found") as DropTestEntryResult["outcome"],
    state: String(row[1] ?? "not-found") as DropTestEntryResult["state"],
    count: Number(row[2] ?? 0),
    ordinal: ordinal > 0 ? ordinal : null,
    winner: Number(row[4] ?? 0) === 1,
    replay: Number(row[5] ?? 0) === 1,
  };
}

export class RedisDropTestStore implements DropTestStore {
  private readonly redis: RedisEvalClient;

  constructor(redis: RedisEvalClient) {
    this.redis = redis;
  }

  async seed(record: DropTestInternalState): Promise<boolean> {
    const k = keys(record.id);
    const raw = await withTimeout(this.redis.eval(DROP_TEST_SEED_LUA, [k.state, k.budget, k.audit], [
      record.id,
      record.state,
      record.count,
      record.winningEntry,
      record.salt,
      record.commitment,
      record.rulesHash,
      record.createdAt,
      record.expiresAt,
      record.claimDeadline ?? 0,
      record.winnerHash ?? "",
      SIGNAL_TTL_MS,
      `seed|${record.createdAt}`,
      record.ipSalt,
      record.claimWindowMs,
      record.harness ? 1 : 0,
      record.rulesVersion,
    ]));
    return Number(raw) === 1;
  }

  async snapshot(id: string, now: number): Promise<DropTestInternalState | null | "paused-budget"> {
    const k = keys(id);
    const raw = await withTimeout(this.redis.eval(
      DROP_TEST_SNAPSHOT_LUA,
      [k.state, k.cookie, k.ipCount, k.ipAttempts, k.idem, k.audit, k.budget],
      [now, DROP_TEST_SNAPSHOT_WEIGHT, DROP_TEST_COMMAND_BUDGET],
    ));
    if (Array.isArray(raw) && raw[0] === "paused-budget") return "paused-budget";
    return parseInternal(raw);
  }

  async ipSalt(id: string): Promise<string | null> {
    const raw = await withTimeout(this.redis.hget(keys(id).state, "ipSalt"));
    return typeof raw === "string" && raw ? raw : null;
  }

  async idempotent(id: string, key: string, cookieHash: string): Promise<DropTestEntryResult | null> {
    const raw = await withTimeout(this.redis.hget(keys(id).idem, key));
    if (typeof raw !== "string" || !raw) return null;
    const [storedCookie, outcome, state, count, ordinal, winner] = raw.split("|");
    if (storedCookie !== cookieHash) {
      return { outcome: "idempotency-conflict", state: "open", count: Number(count ?? 0), ordinal: null, winner: false, replay: false };
    }
    const ordinalNumber = Number(ordinal ?? 0);
    return {
      outcome: outcome as DropTestEntryResult["outcome"],
      state: state as DropTestState,
      count: Number(count ?? 0),
      ordinal: ordinalNumber > 0 ? ordinalNumber : null,
      winner: winner === "1",
      replay: true,
    };
  }

  async enter(args: { id: string; now: number; cookieHash: string; ipHash: string; idempotencyKey: string }): Promise<DropTestEntryResult> {
    const k = keys(args.id);
    const raw = await withTimeout(this.redis.eval(
      DROP_TEST_ENTRY_LUA,
      [k.state, k.cookie, k.ipCount, k.ipAttempts, k.idem, k.audit, k.budget],
      [
        args.now,
        args.cookieHash,
        args.ipHash,
        args.idempotencyKey,
        DROP_TEST_CLAIM_WINDOW_MS,
        DROP_TEST_ENTRY_CAP,
        DROP_TEST_IP_COUNTED_LIMIT,
        DROP_TEST_IP_ATTEMPT_LIMIT,
        DROP_TEST_COMMAND_BUDGET,
        SIGNAL_TTL_MS,
        DROP_TEST_ENTRY_WEIGHT,
      ],
    ));
    return parseEntryResult(raw);
  }

  async claim(args: { id: string; now: number; cookieHash: string }): Promise<DropTestClaimResult> {
    const k = keys(args.id);
    const raw = await withTimeout(this.redis.eval(
      DROP_TEST_CLAIM_LUA,
      [k.state, k.cookie, k.ipCount, k.ipAttempts, k.idem, k.audit, k.budget],
      [args.now, args.cookieHash, SIGNAL_TTL_MS, DROP_TEST_CLAIM_WEIGHT, DROP_TEST_COMMAND_BUDGET],
    ));
    const row = Array.isArray(raw) ? raw : [];
    return {
      outcome: String(row[0] ?? "not-found") as DropTestClaimResult["outcome"],
      state: String(row[1] ?? "not-found") as DropTestClaimResult["state"],
      count: Number(row[2] ?? 0),
    };
  }
}

/**
 * Isolated drop Redis pair. When either name is set, both must be present
 * and valid; a partial pair fails closed instead of silently falling back
 * to the wallet's shared store. Unset pair keeps the shared store for the
 * closed Preview test until Joe provisions the second database.
 */
export function dropRedisCredentials(
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
): { url: string; token: string } | null | "partial" {
  const url = trim(env, "DROP_TEST_REDIS_REST_API_URL");
  const token = trim(env, "DROP_TEST_REDIS_REST_API_TOKEN");
  if (!url && !token) return null;
  if (!url || !token) return "partial";
  return { url, token };
}

function storeFor(deps: DropTestDeps): DropTestStore | null {
  if (deps.store !== undefined) return deps.store;
  const isolated = dropRedisCredentials(deps.env ?? process.env);
  if (isolated === "partial") return null;
  const creds = isolated ?? redisCredentials(deps.env ?? process.env);
  if (!creds) return null;
  try {
    return new RedisDropTestStore(new Redis({ url: creds.url, token: creds.token }) as RedisEvalClient);
  } catch {
    return null;
  }
}

const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extraHeaders } });
}

function notFound(): Response {
  return json({ error: "not-found" }, 404);
}

function unavailable(): Response {
  return json({ error: "drop-test-unavailable" }, 503);
}

function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function firstParty(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  return site === "same-origin" || site === "none";
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const read = await readBoundedBody(request, BODY_MAX_BYTES);
  if (!read.ok) return null;
  try {
    const parsed = JSON.parse(read.text || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function cookieValue(request: Request): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === DROP_TEST_COOKIE) {
      const value = rest.join("=");
      return /^[A-Za-z0-9_-]{32,64}$/.test(value) ? value : null;
    }
  }
  return null;
}

function setCookie(request: Request, value: string): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  // Path=/ is deliberate: the page (/drop-test/<id>) issues the cookie and
  // must receive it back on reload, while entry/claim POSTs live under
  // /api/drop-test. A narrower Path silently rotated identity every reload.
  // Dual-path same-name cookies would make send order ambiguous, so one
  // root-path cookie is the deterministic choice. It is only ever set when
  // the flag-on non-production config exists, is HttpOnly, random, hashed
  // server-side, and expires with the 24h signal TTL.
  return `${DROP_TEST_COOKIE}=${value}; Path=/; Max-Age=${DROP_TEST_SIGNAL_TTL_SEC}; HttpOnly; SameSite=Lax${secure}`;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Separate drop-test rate buckets (per-IP hashed + per-drop global), consumed
 * BEFORE any drop Redis read, so counter query-busting, page floods, and
 * invalid-token entry floods are bounded before they can burn shared quota.
 * Returns a denial response, or null when the request may proceed.
 */
export function dropRateStore(deps: DropTestDeps): RateStore {
  if (deps.rateStore) return deps.rateStore;
  const env = deps.env ?? process.env;
  const isolated = dropRedisCredentials(env);
  // Partial isolated pair fails closed: never fall back to the wallet's
  // shared rate store, or guard/seed rate burn hits shared quota exactly
  // when isolation was intended (review #409 M1).
  if (isolated === "partial") return new UnavailableRateStore();
  if (isolated) {
    return createRateStore(
      { ...env, KV_REST_API_URL: isolated.url, KV_REST_API_TOKEN: isolated.token },
      REDIS_TIMEOUT_MS,
    );
  }
  return getRateStore(REDIS_TIMEOUT_MS);
}

async function guardDropRate(
  deps: DropTestDeps,
  now: number,
  surface: DropTestRateSurface,
  id: string,
  ip: string,
): Promise<Response | null> {
  const limits = DROP_TEST_RATE_LIMITS[surface];
  const rate = await dropRateStore(deps).consume(now, [
    { key: `drop-test:rate:${surface}:ip:${hash(ip)}`, limit: limits.ip, windowMs: 60_000 },
    { key: `drop-test:rate:${surface}:global:${id}`, limit: limits.global, windowMs: 60_000 },
    // Hourly flood ceiling across all drops: entry/claim pause first,
    // reads keep a higher ceiling so the counter stays honest.
    {
      key: `drop-test:rate:hourly:${surface === "entry" || surface === "claim" ? "write" : "read"}`,
      limit: surface === "entry" || surface === "claim" ? 1_000 : 10_000,
      windowMs: 60 * 60_000,
    },
  ]);
  if (rate.ok) return null;
  return rate.failedKey === "redis-unavailable"
    ? unavailable()
    : json({ error: "rate-limited" }, 429, { "retry-after": String(rate.retryAfterSec) });
}

export async function verifyDropTestTurnstile(
  args: Parameters<DropTestVerifier>[0],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (args.config.fakeVerifier) return args.token === "fake-pass";
  if (!args.token || args.token.length > 2_048) return false;
  const body = new URLSearchParams({
    secret: args.config.secretKey,
    response: args.token,
    remoteip: args.ip,
    idempotency_key: args.idempotencyKey,
  });
  try {
    const response = await withTimeout(fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    }));
    if (!response.ok) return false;
    const out = (await response.json().catch(() => null)) as { success?: unknown; action?: unknown; hostname?: unknown } | null;
    return out?.success === true && out.action === args.action && out.hostname === args.hostname;
  } catch {
    return false;
  }
}

export async function handleDropTestSeed(request: Request, deps: DropTestDeps = {}): Promise<Response> {
  const config = dropTestConfig(deps.env ?? process.env, requestHostname(request));
  if (!config) return notFound();
  const now = deps.now ?? Date.now();
  // Operator token first: unauthenticated requests must not burn the seed quota.
  if (!sameSecret(request.headers.get("x-drop-test-seed-token"), config.seedToken)) return notFound();
  const rate = await dropRateStore(deps).consume(now, [
    { key: `drop-test:seed:${hash(clientIp(request))}`, limit: 5, windowMs: 10 * 60_000 },
    { key: "drop-test:seed:global", limit: 20, windowMs: 10 * 60_000 },
  ]);
  if (!rate.ok) {
    return rate.failedKey === "redis-unavailable"
      ? unavailable()
      : json({ error: "rate-limited" }, 429, { "retry-after": String(rate.retryAfterSec) });
  }
  const body = await readJson(request);
  if (!body) return json({ error: "invalid-request" }, 400);
  // Stage A harness params are seed-token-only (checked above) and TEST
  // ONLY. Unknown keys, out-of-bound values, or a harness winner without
  // the operator token can never seed. Defaults draw weighted 1-50 / 2 min.
  const seedKeys = Object.keys(body);
  if (seedKeys.some((key) => key !== "winningEntry" && key !== "claimWindowMs")) {
    return json({ error: "invalid-request" }, 400);
  }
  const harnessWinningEntry = body.winningEntry;
  const harnessClaimWindowMs = body.claimWindowMs;
  if (harnessWinningEntry !== undefined && !isDropTestHarnessWinningEntry(harnessWinningEntry)) {
    return json({ error: "invalid-request" }, 400);
  }
  if (harnessClaimWindowMs !== undefined && !isDropTestHarnessClaimWindowMs(harnessClaimWindowMs)) {
    return json({ error: "invalid-request" }, 400);
  }
  const harness = harnessWinningEntry !== undefined || harnessClaimWindowMs !== undefined;
  const claimWindowMs = harnessClaimWindowMs ?? DROP_TEST_CLAIM_WINDOW_MS;
  const store = storeFor(deps);
  if (!store) return unavailable();
  const bytes = deps.randomBytes ?? randomBytes;
  const id = Buffer.from(bytes(24)).toString("base64url");
  const salt = Buffer.from(bytes(24)).toString("base64url");
  const ipSalt = Buffer.from(bytes(24)).toString("base64url");
  // New Practice seeds mirror weighted v2; harness winners stay exact.
  let winningEntry: number;
  if (harnessWinningEntry !== undefined) {
    winningEntry = harnessWinningEntry;
  } else if (deps.randomWinningEntry) {
    winningEntry = deps.randomWinningEntry();
    if (!isGiveawaySpot(GIVEAWAY_RULES_VERSION_WEIGHTED, winningEntry)) return unavailable();
  } else {
    try {
      winningEntry = drawWeightedSpot(() => Buffer.from(bytes(4)).readUInt32BE(0));
    } catch {
      return unavailable();
    }
  }
  const rulesHash = dropTestRulesHash(claimWindowMs, harness, GIVEAWAY_RULES_VERSION_WEIGHTED);
  const record: DropTestInternalState = {
    id,
    state: "open",
    count: 0,
    preset: 50,
    rangeMin: giveawaySpotRange(GIVEAWAY_RULES_VERSION_WEIGHTED).min,
    rangeMax: giveawaySpotRange(GIVEAWAY_RULES_VERSION_WEIGHTED).max,
    rulesVersion: GIVEAWAY_RULES_VERSION_WEIGHTED,
    entryCap: DROP_TEST_ENTRY_CAP,
    createdAt: now,
    expiresAt: now + DROP_TEST_EXPIRY_MS,
    claimDeadline: null,
    claimWindowMs,
    harness,
    commitment: dropTestCommitment(id, winningEntry, salt, rulesHash),
    rulesHash,
    winningEntry,
    salt,
    ipSalt,
    winnerHash: null,
  };
  try {
    if (!(await store.seed(record))) return json({ error: "seed-collision" }, 409);
  } catch {
    return unavailable();
  }
  const path = `/drop-test/${id}`;
  return json({ ok: true, id, path, url: config.linkOrigin + path, snapshot: publicDropTestSnapshot(record, now) }, 201);
}

export async function handleDropTestCounter(request: Request, id: string, deps: DropTestDeps = {}): Promise<Response> {
  const config = dropTestConfig(deps.env ?? process.env, requestHostname(request));
  if (!config || !isDropTestId(id)) return notFound();
  const now = deps.now ?? Date.now();
  // Bucket before the snapshot read: a query-busted counter URL cannot
  // bypass the edge cache into unbounded Redis reads.
  const denied = await guardDropRate(deps, now, "counter", id, clientIp(request));
  if (denied) return denied;
  const store = storeFor(deps);
  if (!store) return unavailable();
  try {
    const internal = await store.snapshot(id, now);
    if (internal === "paused-budget") return json({ error: "paused-budget" }, 503);
    if (!internal) return notFound();
    return Response.json(
      { ok: true, snapshot: publicDropTestSnapshot(internal, now) },
      {
        headers: {
          // Generic counter only: no cookie, winner identity, salt, or secret
          // before a terminal reveal. Edge cache absorbs polling.
          "cache-control": "public, max-age=0, s-maxage=5, stale-while-revalidate=10",
          "referrer-policy": "no-referrer",
          "x-robots-tag": "noindex, nofollow",
        },
      },
    );
  } catch {
    return unavailable();
  }
}

export async function handleDropTestEntry(request: Request, id: string, deps: DropTestDeps = {}): Promise<Response> {
  const config = dropTestConfig(deps.env ?? process.env, requestHostname(request));
  if (!config || !isDropTestId(id)) return notFound();
  if (!firstParty(request)) return json({ error: "forbidden" }, 403);
  const body = await readJson(request);
  const action = body?.action;
  const idempotencyKey = body?.idempotencyKey;
  if ((action !== "enter" && action !== "claim") || !isDropTestIdempotencyKey(idempotencyKey)) {
    return json({ error: "invalid-request" }, 400);
  }
  const now = deps.now ?? Date.now();
  // Bucket before idempotency/salt reads and Siteverify, so an invalid-token
  // flood is bounded before it can burn Redis commands uncounted.
  const denied = await guardDropRate(deps, now, action === "enter" ? "entry" : "claim", id, clientIp(request));
  if (denied) return denied;
  const store = storeFor(deps);
  if (!store) return unavailable();
  const existingCookie = cookieValue(request);
  const bytes = deps.randomBytes ?? randomBytes;
  const cookie = existingCookie ?? Buffer.from(bytes(32)).toString("base64url");
  const cookieHash = hash(cookie);
  const cookieHeader: Record<string, string> = existingCookie ? {} : { "set-cookie": setCookie(request, cookie) };

  try {
    if (action === "claim") {
      if (!existingCookie) return json({ ok: true, outcome: "not-winner", state: "opened", count: 0 });
      // Claim gets the same action-bound Turnstile gate as entry, so a
      // copied winner cookie alone cannot script-race the fake claim.
      const claimToken = typeof body?.turnstileToken === "string" ? body.turnstileToken : "";
      const claimVerifier = deps.verifier ?? ((args) => verifyDropTestTurnstile(args, deps.fetch ?? fetch));
      const claimVerified = await claimVerifier({
        token: claimToken,
        ip: clientIp(request),
        hostname: new URL(request.url).hostname,
        idempotencyKey,
        action: "drop-test-claim",
        config,
      });
      if (!claimVerified) return json({ ok: false, outcome: "turnstile-failed" }, 403);
      const result = await store.claim({ id, now, cookieHash });
      if (result.outcome === "not-found") return notFound();
      if (result.outcome === "paused-budget") return json({ ok: false, ...result }, 503);
      return json({ ok: true, ...result });
    }

    const replay = await store.idempotent(id, idempotencyKey, cookieHash);
    if (replay) {
      return json({ ok: replay.outcome !== "idempotency-conflict", ...replay }, replay.outcome === "idempotency-conflict" ? 409 : 200);
    }
    const ipSalt = await store.ipSalt(id);
    if (!ipSalt) return notFound();
    const ip = clientIp(request);
    const token = typeof body?.turnstileToken === "string" ? body.turnstileToken : "";
    const verifier = deps.verifier ?? ((args) => verifyDropTestTurnstile(args, deps.fetch ?? fetch));
    const verified = await verifier({
      token,
      ip,
      hostname: new URL(request.url).hostname,
      idempotencyKey,
      action: "drop-test-entry",
      config,
    });
    if (!verified) return json({ ok: false, outcome: "turnstile-failed" }, 403);
    const ipHash = createHmac("sha256", ipSalt).update(`drop-test-ip-v1|${ip}`).digest("hex");
    const result = await store.enter({ id, now, cookieHash, ipHash, idempotencyKey });
    if (result.outcome === "not-found") return notFound();
    const status =
      result.outcome === "rate-limited-ip" ? 429
      : result.outcome === "paused-budget" ? 503
      : result.outcome === "idempotency-conflict" || result.outcome.startsWith("closed-") || result.outcome === "cap-reached" ? 409
      : 200;
    const shouldSetCookie = !["rate-limited-ip", "paused-budget", "idempotency-conflict"].includes(result.outcome);
    return json({ ok: status === 200, ...result }, status, shouldSetCookie ? cookieHeader : {});
  } catch {
    return unavailable();
  }
}

export async function getDropTestPageData(
  id: string,
  deps: DropTestDeps = {},
): Promise<{ enabled: boolean; siteKey: string | null; fakeVerifier: boolean; snapshot: DropTestSnapshot | null; error: string | null }> {
  const config = dropTestConfig(
    deps.env ?? process.env,
    deps.request ? requestHostname(deps.request) : null,
  );
  if (!config || !isDropTestId(id)) {
    return { enabled: false, siteKey: null, fakeVerifier: false, snapshot: null, error: null };
  }
  const now = deps.now ?? Date.now();
  const request = deps.request ?? null;
  const denied = await guardDropRate(deps, now, "page", id, request ? clientIp(request) : "unknown");
  if (denied) {
    return { enabled: true, siteKey: config.siteKey, fakeVerifier: config.fakeVerifier, snapshot: null, error: "rate-limited" };
  }
  // Issue the dedupe cookie on page load (counts nothing), so the first tap
  // already carries a stable identity and a lost winner response cannot
  // strand the claim cookie.
  if (request && deps.setCookieHeader && !cookieValue(request)) {
    const bytes = deps.randomBytes ?? randomBytes;
    deps.setCookieHeader(setCookie(request, Buffer.from(bytes(32)).toString("base64url")));
  }
  const store = storeFor(deps);
  if (!store) return { enabled: true, siteKey: config.siteKey, fakeVerifier: config.fakeVerifier, snapshot: null, error: "store-unavailable" };
  try {
    const internal = await store.snapshot(id, now);
    if (internal === "paused-budget") {
      return { enabled: true, siteKey: config.siteKey, fakeVerifier: config.fakeVerifier, snapshot: null, error: "paused-budget" };
    }
    return {
      enabled: true,
      siteKey: config.siteKey,
      fakeVerifier: config.fakeVerifier,
      snapshot: internal ? publicDropTestSnapshot(internal, now) : null,
      error: internal ? null : "not-found",
    };
  } catch {
    return { enabled: true, siteKey: config.siteKey, fakeVerifier: config.fakeVerifier, snapshot: null, error: "store-unavailable" };
  }
}
