// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway custody server primitives, flag-off. Envelope encryption:
 * per-drop AES-256-GCM data key wrapped by a server master key from env.
 * Ciphertext may live in Redis; keys never do. Master key in env is the
 * disclosed beta residual (no KMS/card). Nothing here is wired to a route,
 * sender UI, or mainnet transaction.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  GIVEAWAY_AGGREGATE_CAP_LAMPORTS,
  GIVEAWAY_MAX_CONCURRENT_DROPS,
  GIVEAWAY_MAX_PRIZE_LAMPORTS,
  GIVEAWAY_MIN_PRIZE_LAMPORTS,
  canDecryptGiveaway,
  type GiveawayCustodyState,
} from "@/lib/vela/giveaway-custody";

export type GiveawayEnvelope = {
  /** base64url AES-256-GCM ciphertext of the bearer secret. */
  ciphertext: string;
  iv: string;
  tag: string;
  /** Per-drop data key wrapped with the master key, base64url. */
  wrappedKey: string;
  wrapIv: string;
  wrapTag: string;
};

function masterKey(env: NodeJS.Dict<string> | NodeJS.ProcessEnv): Buffer | null {
  const raw = typeof env.GIVEAWAY_CUSTODY_MASTER_KEY === "string" ? env.GIVEAWAY_CUSTODY_MASTER_KEY.trim() : "";
  if (!raw) return null;
  try {
    const key = Buffer.from(raw, "base64url");
    return key.length === 32 ? key : null;
  } catch {
    return null;
  }
}

export function giveawayCustodyEnabled(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): boolean {
  // Separate explicit flag plus a valid master key; default off. No fee
  // is collected; real prizes require attorney clearance outside this code.
  return env.GIVEAWAY_CUSTODY_ENABLED?.trim() === "1" && masterKey(env) !== null;
}

function encryptWith(key: Buffer, plaintext: Buffer, aad: string): { ciphertext: Buffer; iv: Buffer; tag: Buffer } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

function decryptWith(key: Buffer, ciphertext: Buffer, iv: Buffer, tag: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const b64 = (buf: Buffer) => buf.toString("base64url");
const unb64 = (value: string) => Buffer.from(value, "base64url");

export function sealGiveawaySecret(
  dropId: string,
  secret: string,
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
): GiveawayEnvelope | null {
  // Enabled flag gates the primitive itself, not just caller discipline:
  // flag-off seals nothing even with a valid master key present (#410 M1).
  if (!giveawayCustodyEnabled(env)) return null;
  const master = masterKey(env);
  if (!master || !dropId || !secret) return null;
  const dataKey = randomBytes(32);
  const body = encryptWith(dataKey, Buffer.from(secret), `solportal.giveaway.v1:${dropId}`);
  const wrapped = encryptWith(master, dataKey, `solportal.giveaway.wrap.v1:${dropId}`);
  return {
    ciphertext: b64(body.ciphertext),
    iv: b64(body.iv),
    tag: b64(body.tag),
    wrappedKey: b64(wrapped.ciphertext),
    wrapIv: b64(wrapped.iv),
    wrapTag: b64(wrapped.tag),
  };
}

/**
 * Reveal exactly once from the opened state. Any other state, missing key,
 * or tampered envelope returns null and reveals nothing. Callers must move
 * state opened -> revealed atomically before calling, and audit the decrypt
 * (drop id, time, state) without ever logging the secret.
 */
export function revealGiveawaySecret(
  dropId: string,
  envelope: GiveawayEnvelope,
  state: GiveawayCustodyState,
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
): string | null {
  if (!canDecryptGiveaway(state)) return null;
  if (!giveawayCustodyEnabled(env)) return null;
  const master = masterKey(env);
  if (!master) return null;
  try {
    const dataKey = decryptWith(
      master,
      unb64(envelope.wrappedKey),
      unb64(envelope.wrapIv),
      unb64(envelope.wrapTag),
      `solportal.giveaway.wrap.v1:${dropId}`,
    );
    if (dataKey.length !== 32) return null;
    return decryptWith(
      dataKey,
      unb64(envelope.ciphertext),
      unb64(envelope.iv),
      unb64(envelope.tag),
      `solportal.giveaway.v1:${dropId}`,
    ).toString();
  } catch {
    return null;
  }
}

/**
 * Atomic aggregate reservation. Separate giveaway: prefix, never claim or
 * send buckets. Reserve fails closed above the 0.5 SOL aggregate cap or
 * the concurrent-drop cap; release is idempotent per drop id.
 */
export const GIVEAWAY_RESERVE_LUA = `
local dropId = ARGV[1]
local prize = tonumber(ARGV[2])
local aggregateCap = tonumber(ARGV[3])
local maxDrops = tonumber(ARGV[4])
local minPrize = tonumber(ARGV[5])
local maxPrize = tonumber(ARGV[6])
if type(dropId) ~= "string" or #dropId ~= 32 or string.match(dropId, "^[A-Za-z0-9_%-]+$") == nil then return {"invalid", 0, 0} end
if prize == nil or prize < minPrize or prize > maxPrize then return {"invalid", 0, 0} end
if redis.call("HEXISTS", KEYS[2], dropId) == 1 then return {"duplicate", 0, 0} end
-- M10 per-IP intent reserve + expired sweep: KEYS[3] maps ipHash ->
-- "dropId|intentExpiresAt". Expired mappings and mappings whose drop
-- left awaiting-funding (funded/terminal) are swept here atomically;
-- a live unfunded intent from this IP refuses a second reserve.
local ipHash = ARGV[7]
local nowMs = tonumber(ARGV[8]) or 0
local intentExpiresAt = tonumber(ARGV[9]) or 0
if ipHash ~= nil and ipHash ~= "" then
  local entries = redis.call("HGETALL", KEYS[3])
  for i = 1, #entries, 2 do
    local mappedIp = entries[i]
    local value = entries[i + 1]
    local bar = string.find(value, "|", 1, true)
    local mappedDrop = bar and string.sub(value, 1, bar - 1) or value
    local mappedExpiry = bar and tonumber(string.sub(value, bar + 1)) or 0
    local state = redis.call("HGET", ARGV[10] .. mappedDrop .. ":state", "state")
    if mappedExpiry <= nowMs or state ~= "awaiting-funding" then
      redis.call("HDEL", KEYS[3], mappedIp)
    elseif mappedIp == ipHash and mappedDrop ~= dropId then
      return {"intent-ip-limit", tonumber(redis.call("GET", KEYS[1]) or "0"), redis.call("HLEN", KEYS[2])}
    end
  end
end
local drops = redis.call("HLEN", KEYS[2])
local aggregate = tonumber(redis.call("GET", KEYS[1]) or "0")
if drops >= maxDrops then return {"too-many-drops", aggregate, drops} end
if aggregate + prize > aggregateCap then return {"aggregate-cap", aggregate, drops} end
redis.call("INCRBY", KEYS[1], prize)
redis.call("HSET", KEYS[2], dropId, prize)
if ipHash ~= nil and ipHash ~= "" then
  redis.call("HSET", KEYS[3], ipHash, dropId .. "|" .. tostring(intentExpiresAt))
end
return {"reserved", aggregate + prize, drops + 1}
`;

export const GIVEAWAY_RELEASE_LUA = `
local dropId = ARGV[1]
local prize = tonumber(redis.call("HGET", KEYS[2], dropId) or "0")
if prize == 0 then return {"not-reserved", tonumber(redis.call("GET", KEYS[1]) or "0")} end
redis.call("HDEL", KEYS[2], dropId)
local entries = redis.call("HGETALL", KEYS[3])
for i = 1, #entries, 2 do
  local bar = string.find(entries[i + 1], "|", 1, true)
  local mappedDrop = bar and string.sub(entries[i + 1], 1, bar - 1) or entries[i + 1]
  if mappedDrop == dropId then redis.call("HDEL", KEYS[3], entries[i]) end
end
local aggregate = redis.call("DECRBY", KEYS[1], prize)
if aggregate < 0 then redis.call("SET", KEYS[1], 0); aggregate = 0 end
return {"released", aggregate}
`;

export const GIVEAWAY_AGGREGATE_KEY = "giveaway:custody:aggregate-lamports";
export const GIVEAWAY_DROPS_KEY = "giveaway:custody:drops";
export const GIVEAWAY_INTENT_IPS_KEY = "giveaway:custody:intent-ips";

export type GiveawayReserveResult = {
  outcome: "reserved" | "duplicate" | "aggregate-cap" | "too-many-drops" | "intent-ip-limit" | "invalid";
  aggregateLamports: number;
  drops: number;
};

/** Real drop ids are 24 random bytes base64url: exactly 32 chars. */
export function isGiveawayDropId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{32}$/.test(value);
}

export async function reserveGiveawayCustody(
  evalRedis: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>,
  dropId: string,
  prizeLamports: bigint,
  maxDrops: number = GIVEAWAY_MAX_CONCURRENT_DROPS,
  intent?: { ipHash: string; now: number; intentExpiresAt: number },
): Promise<GiveawayReserveResult> {
  // Validate bounds/id in TS before Redis and again in Lua (#410 M2): a
  // negative or oversize prize must never create aggregate headroom.
  if (
    !isGiveawayDropId(dropId) ||
    prizeLamports < GIVEAWAY_MIN_PRIZE_LAMPORTS ||
    prizeLamports > GIVEAWAY_MAX_PRIZE_LAMPORTS ||
    !Number.isInteger(maxDrops) ||
    maxDrops < 1 ||
    maxDrops > GIVEAWAY_MAX_CONCURRENT_DROPS
  ) {
    return { outcome: "invalid", aggregateLamports: 0, drops: 0 };
  }
  const raw = await evalRedis(
    GIVEAWAY_RESERVE_LUA,
    [GIVEAWAY_AGGREGATE_KEY, GIVEAWAY_DROPS_KEY, GIVEAWAY_INTENT_IPS_KEY],
    [
      dropId,
      Number(prizeLamports),
      Number(GIVEAWAY_AGGREGATE_CAP_LAMPORTS),
      maxDrops,
      Number(GIVEAWAY_MIN_PRIZE_LAMPORTS),
      Number(GIVEAWAY_MAX_PRIZE_LAMPORTS),
      intent?.ipHash ?? "",
      intent?.now ?? 0,
      intent?.intentExpiresAt ?? 0,
      "giveaway:mainnet:",
    ],
  );
  const row = Array.isArray(raw) ? raw : [];
  return {
    outcome: String(row[0] ?? "aggregate-cap") as GiveawayReserveResult["outcome"],
    aggregateLamports: Number(row[1] ?? 0),
    drops: Number(row[2] ?? 0),
  };
}

/**
 * Idempotent reserve release per drop id. Callers release only on a
 * proven terminal (paid out, or unpaid intent expired with the envelope
 * proven empty on-chain) — never on a timer alone, so a funded prize
 * cannot lose its aggregate accounting silently.
 */
export async function releaseGiveawayCustody(
  evalRedis: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>,
  dropId: string,
): Promise<{ outcome: "released" | "not-reserved" | "invalid"; aggregateLamports: number }> {
  if (!isGiveawayDropId(dropId)) return { outcome: "invalid", aggregateLamports: 0 };
  const raw = await evalRedis(GIVEAWAY_RELEASE_LUA, [GIVEAWAY_AGGREGATE_KEY, GIVEAWAY_DROPS_KEY, GIVEAWAY_INTENT_IPS_KEY], [dropId]);
  const row = Array.isArray(raw) ? raw : [];
  return {
    outcome: String(row[0] ?? "not-reserved") as "released" | "not-reserved",
    aggregateLamports: Number(row[1] ?? 0),
  };
}
