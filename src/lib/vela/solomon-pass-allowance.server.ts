// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Tier 1 allowance ledger — server store (Phase 2, gated off).
 *
 * One Redis key per mint + UTC month (`sp:allow:v1:<mint>:<YYYY-MM>`), one
 * Lua script per action. The script mirrors allowanceTransition() in
 * solomon-pass-allowance.ts exactly and runs atomically on that single
 * key, so concurrent reserves cannot both take the month's one free slot:
 * Redis serialises the scripts and only the first sees the key absent.
 *
 * Every request must carry the holding wallet's ed25519 signature over the
 * canonical message rebuilt here from parsed fields. A public mint address
 * alone can therefore never reserve, commit, or release (grief) another
 * holder's allowance. Signature alone does not prove holding: the future
 * wiring route must verify on-chain that `wallet` holds `mint` before
 * calling apply(), and must commit only after the fee-free reclaim lands.
 *
 * Fail closed = normal fee, never a blocked reclaim. apply() never throws:
 * gated off, missing Redis in production, Redis error/timeout, malformed
 * reply, bad signature, and every refusal all return a decision with
 * waiveFee:false and blockReclaim:false.
 *
 * Gate: this store is inert unless SOLOMON_PASS_ALLOWANCE_LEDGER=1, and no
 * route or Incinerator code calls it yet. Merging this module changes no
 * fee, cap, signer, or user-visible behaviour. No env change is part of
 * this PR; turning the flag on is a separate Joe decision after holder
 * verification and the wiring PR are proved.
 */

import { createPublicKey, verify as cryptoVerify } from "node:crypto";

import { Redis } from "@upstash/redis";

import { isProductionEnv, redisCredentials } from "@/lib/rate-store";

import {
  allowanceDecision,
  allowanceKey,
  allowanceKeyTtlSec,
  allowanceMessage,
  allowanceTransition,
  base58Decode,
  parseAllowanceState,
  serializeAllowanceState,
  validateAllowanceRequest,
  type AllowanceCode,
  type AllowanceDecision,
  type AllowanceRequest,
  type AllowanceState,
} from "@/lib/vela/solomon-pass-allowance";

export const ALLOWANCE_LEDGER_ENV_FLAG = "SOLOMON_PASS_ALLOWANCE_LEDGER";

export const ALLOWANCE_STORE_TIMEOUT_MS = 1000;

export interface AllowanceStore {
  readonly backend: "memory" | "redis" | "unavailable";
  /** Never throws; every failure is a normal-fee decision. */
  apply(req: AllowanceRequest, nowMs: number): Promise<AllowanceDecision>;
}

const KNOWN_CODES: ReadonlySet<string> = new Set([
  "reserved",
  "already_reserved_same",
  "reserved_replaced_expired",
  "committed",
  "already_committed_same",
  "released",
  "active_other",
  "used",
  "mismatch",
  "not_found",
  "invalid",
  "unavailable",
  "gated_off",
]);

/**
 * Verify the wallet's ed25519 signature over the server-rebuilt canonical
 * message. Node stdlib only: raw 32-byte public key wrapped in the fixed
 * SPKI DER prefix for Ed25519 (OID 1.3.101.112). Any malformed key or
 * signature is a plain false, never an exception to the caller.
 */
export function verifyAllowanceSignature(req: AllowanceRequest): boolean {
  try {
    const pubkey = base58Decode(req.wallet);
    const signature = base58Decode(req.signature);
    if (!pubkey || pubkey.length !== 32 || !signature || signature.length !== 64) return false;
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pubkey)]);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return cryptoVerify(null, Buffer.from(allowanceMessage(req), "utf8"), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

/** Shared pre-flight: structural/timing validation, then signature. Null = proceed. */
function preflight(req: AllowanceRequest, nowMs: number): AllowanceDecision | null {
  const invalid = validateAllowanceRequest(req, nowMs);
  if (invalid) return allowanceDecision(invalid, typeof req?.month === "string" ? req.month : "");
  if (!verifyAllowanceSignature(req)) return allowanceDecision("invalid", req.month);
  return null;
}

/**
 * In-memory store for local/devnet design work and tests. The transition
 * runs synchronously inside apply(), so concurrent callers in one process
 * serialise exactly like Redis scripts do. Never used in production: a
 * per-instance memory ledger would hand every instance its own free slot.
 */
export class MemoryAllowanceStore implements AllowanceStore {
  readonly backend = "memory" as const;
  private readonly states = new Map<string, AllowanceState>();

  async apply(req: AllowanceRequest, nowMs: number): Promise<AllowanceDecision> {
    const refused = preflight(req, nowMs);
    if (refused) return refused;
    const key = allowanceKey(req.mint, req.month);
    const { code, next } = allowanceTransition(this.states.get(key) ?? null, req, nowMs);
    if (next) this.states.set(key, next);
    else this.states.delete(key);
    return allowanceDecision(code, req.month);
  }

  /** Test/inspection hook: current stored state for a mint+month. */
  peek(mint: string, month: string): AllowanceState | null {
    return this.states.get(allowanceKey(mint, month)) ?? null;
  }
}

/** Gated off or Redis unavailable in production: normal fee, reclaim proceeds. */
export class UnavailableAllowanceStore implements AllowanceStore {
  readonly backend = "unavailable" as const;
  private readonly code: AllowanceCode;

  constructor(code: AllowanceCode = "unavailable") {
    this.code = code;
  }

  async apply(req: AllowanceRequest, _nowMs: number): Promise<AllowanceDecision> {
    return allowanceDecision(this.code, typeof req?.month === "string" ? req.month : "");
  }
}

/**
 * The atomic transition. Mirrors allowanceTransition() branch for branch;
 * the pure module's tests pin the semantics and this script's shape is
 * source-guarded in solomon-pass-allowance.server.test.ts. Real-Upstash
 * execution is unproven until the gated wiring PR runs it against Redis.
 *
 * KEYS[1] = sp:allow:v1:<mint>:<YYYY-MM>
 * ARGV = action, reservationId, wallet, nowMs, expiresAtMs, feeLamports,
 *        accounts, txSignature, ttlMs
 * Returns { code, storedStateOrEmpty }.
 */
export const ALLOWANCE_LUA = `
local action = ARGV[1]
local rid = ARGV[2]
local wallet = ARGV[3]
local now = tonumber(ARGV[4])
local nowStr = ARGV[4]
local expiresStr = ARGV[5]
local fee = ARGV[6]
local accounts = ARGV[7]
local txsig = ARGV[8]
local ttl = tonumber(ARGV[9])
local raw = redis.call("GET", KEYS[1])
local kind, srid, swallet, sexpires = nil, nil, nil, nil
if raw then
  local parts = {}
  for part in string.gmatch(raw, "[^|]+") do parts[#parts + 1] = part end
  -- Committed states may carry an empty txsig field, which gmatch drops;
  -- kind/id/wallet are always the first three fields either way.
  kind, srid, swallet = parts[1], parts[2], parts[3]
  if kind == "r" then sexpires = tonumber(parts[4]) end
  -- Malformed stored state fails closed (normal fee), never reads as absent:
  -- treating garbage as an empty slot could hand out a second free reclaim.
  if (kind ~= "r" and kind ~= "c") or not srid or not swallet or (kind == "r" and not sexpires) then
    return {"unavailable", raw}
  end
end
local same = kind ~= nil and srid == rid and swallet == wallet
local code, next = nil, nil
if action == "reserve" then
  local reserved = "r|" .. rid .. "|" .. wallet .. "|" .. expiresStr .. "|" .. fee .. "|" .. accounts
  if not kind then code, next = "reserved", reserved
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif same then
    if sexpires > now then code, next = "already_reserved_same", reserved
    else code, next = "reserved", reserved end
  elseif sexpires <= now then code, next = "reserved_replaced_expired", reserved
  else code, next = "active_other", raw end
elseif action == "commit" then
  local committed = "c|" .. rid .. "|" .. wallet .. "|" .. txsig .. "|" .. nowStr
  if not kind then code, next = "committed", committed
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif same then code, next = "committed", committed
  elseif sexpires <= now then code, next = "committed", committed
  else code, next = "mismatch", raw end
else
  if not kind then code, next = "not_found", nil
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif same then code, next = "released", nil
  else code, next = "mismatch", raw end
end
if next then redis.call("SET", KEYS[1], next, "PX", ttl)
else redis.call("DEL", KEYS[1]) end
return {code, next or ""}
`;

type RedisEvalClient = {
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
};

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("allowance-store timeout")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

export class RedisAllowanceStore implements AllowanceStore {
  readonly backend = "redis" as const;
  private readonly redis: RedisEvalClient;
  private readonly timeoutMs: number;

  constructor(redis: RedisEvalClient, timeoutMs: number = ALLOWANCE_STORE_TIMEOUT_MS) {
    this.redis = redis;
    this.timeoutMs = timeoutMs;
  }

  async apply(req: AllowanceRequest, nowMs: number): Promise<AllowanceDecision> {
    const refused = preflight(req, nowMs);
    if (refused) return refused;
    try {
      const raw = await withTimeout(
        this.redis.eval(
          ALLOWANCE_LUA,
          [allowanceKey(req.mint, req.month)],
          [
            req.action,
            req.reservationId,
            req.wallet,
            nowMs,
            req.expiresAtMs ?? 0,
            req.feeLamports ?? 0,
            req.accounts ?? 0,
            req.txSignature ?? "",
            allowanceKeyTtlSec(req.month, nowMs) * 1000,
          ],
        ),
        this.timeoutMs,
      );
      const row = Array.isArray(raw) ? raw : [];
      const code = typeof row[0] === "string" && KNOWN_CODES.has(row[0]) ? (row[0] as AllowanceCode) : null;
      if (!code) return allowanceDecision("unavailable", req.month);
      // A waiver is only honoured when the stored state the script reports
      // is exactly this reservation; anything else charges the normal fee.
      const decision = allowanceDecision(code, req.month);
      if (decision.waiveFee) {
        const stored = parseAllowanceState(row[1]);
        if (
          !stored ||
          stored.kind !== "reserved" ||
          stored.reservationId !== req.reservationId ||
          stored.wallet !== req.wallet ||
          stored.feeLamports !== req.feeLamports ||
          stored.accounts !== req.accounts
        ) {
          return allowanceDecision("unavailable", req.month);
        }
      }
      return decision;
    } catch {
      return allowanceDecision("unavailable", req.month);
    }
  }
}

let override: AllowanceStore | null = null;
let cached: AllowanceStore | null = null;

/**
 * The gated factory. Flag off (the default, and the state this PR ships
 * in) means gated_off for every request. Flag on with Redis credentials
 * uses the shared Upstash Redis; flag on in production without credentials
 * is unavailable, never memory; flag on outside production without
 * credentials uses memory for devnet/design work only.
 */
export function createAllowanceStore(env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env): AllowanceStore {
  if (env[ALLOWANCE_LEDGER_ENV_FLAG] !== "1") return new UnavailableAllowanceStore("gated_off");
  const creds = redisCredentials(env);
  if (creds) {
    try {
      return new RedisAllowanceStore(new Redis({ url: creds.url, token: creds.token }));
    } catch {
      return new UnavailableAllowanceStore("unavailable");
    }
  }
  return isProductionEnv(env) ? new UnavailableAllowanceStore("unavailable") : new MemoryAllowanceStore();
}

export function getAllowanceStore(): AllowanceStore {
  if (override) return override;
  cached ??= createAllowanceStore(process.env);
  return cached;
}

/** Test hook: inject a store (pass null to clear and re-read env next time). */
export function setAllowanceStore(store: AllowanceStore | null): void {
  override = store;
  cached = null;
}

// Re-exported so wiring code has one import surface for state inspection.
export { parseAllowanceState, serializeAllowanceState };
