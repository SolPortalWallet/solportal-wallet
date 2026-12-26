// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Solomon Pass Bronze badge record — server store (gated off, unwired).
 *
 * Bronze is a server badge record for the earning address, not an NFT
 * (Joe 2026-12-25; see solomon-pass-bronze.ts). Three Redis keys:
 *   sp:bronze:v1:<wallet>                 badge record (permanent)
 *   sp:bronze-earn:v1:<earn signature>    consumed earn tx (permanent)
 *   sp:bronze-allow:v1:<wallet>:<month>   monthly allowance state
 *
 * Claim runs one Lua script over the badge + earn keys: the record is
 * created and the earn signature consumed atomically, so concurrent or
 * replayed claims cannot enable two badges from one fee-paying
 * transaction, and the same transaction can never badge a second address.
 * Allowance runs one Lua script over the badge + allowance keys: badge
 * existence is checked inside the same atomic step as the reserve /
 * commit / release transition, never trusted from the client.
 *
 * Every request carries the wallet's ed25519 signature over the canonical
 * message rebuilt here from parsed fields. A public badge address alone
 * can therefore never claim, reserve, commit, or release (grief) another
 * address's badge or free reclaim.
 *
 * What this store does NOT prove: that the earn transaction really paid
 * the SolPortal fee. VerifiedEarnProof must be constructed by the wiring
 * route only after the earn verifier (draft PR #481) accepts the
 * finalized mainnet transaction server-side. No route calls this store
 * yet, and the gate below keeps it inert until that wiring is proved.
 *
 * Fail closed: gated off, missing Redis in production, Redis
 * error/timeout, malformed reply or stored state, and bad signatures all
 * refuse the badge/waiver and never block a reclaim (normal fee).
 *
 * Gate: inert unless SOLOMON_PASS_BRONZE_BADGE=1. Merging this module
 * changes no fee, cap, signer, or user-visible behaviour. No env change
 * is part of this PR; turning the flag on is a separate Joe decision
 * after the earn route + badge read + Incinerator wiring are proved.
 */

import { createPublicKey, verify as cryptoVerify } from "node:crypto";

import { Redis } from "@upstash/redis";

import { isProductionEnv, redisCredentials } from "@/lib/rate-store";

import {
  allowanceKeyTtlSec,
  base58Decode,
  bronzeAllowanceDecision,
  bronzeAllowanceKey,
  bronzeAllowanceMessage,
  bronzeAllowanceTransition,
  bronzeBadgeKey,
  bronzeClaimMessage,
  bronzeEarnKey,
  bronzePendingClaimKey,
  bronzePendingCommitTransition,
  BRONZE_CLOCK_SKEW_MS,
  CLAIM_INTENT_TTL_MS,
  isCanonicalPubkey,
  isCanonicalSignature,
  MAX_FEE_WAIVED_LAMPORTS,
  parseAllowanceState,
  parseBadgeRecord,
  parsePendingClaim,
  PENDING_CLAIM_TTL_MS,
  serializeAllowanceState,
  serializeBadgeRecord,
  serializePendingClaim,
  validateAllowanceRequest,
  validateClaimRequest,
  type BronzeAllowanceCode,
  type BronzeAllowanceDecision,
  type BronzeAllowanceRequest,
  type BronzeAllowanceState,
  type BronzeBadgeRecord,
  type BronzeClaimCode,
  type BronzeClaimDecision,
  type BronzeClaimRequest,
  type BronzeEarnKind,
  type BronzePendingClaim,
  type BronzeVerifiedCommit,
} from "@/lib/vela/solomon-pass-bronze";

export const BRONZE_BADGE_ENV_FLAG = "SOLOMON_PASS_BRONZE_BADGE";

export const BRONZE_STORE_TIMEOUT_MS = 1000;

/** Wallet-signed earn intent persisted before finalized-fetch settle. */
export type BronzePendingClaimRequest = {
  wallet: string;
  txSignature: string;
  kind: BronzeEarnKind;
  expiresAtMs: number;
  signature: string;
};

export type BronzePendingClaimDecision = {
  code: "pending_claim" | "already_earned_same" | "invalid" | "unavailable" | "gated_off";
  badge: boolean;
};

export interface BronzeBadgeStore {
  readonly backend: "memory" | "redis" | "unavailable";
  /** Never throws; every failure refuses the badge, nothing is minted. */
  claim(req: BronzeClaimRequest, nowMs: number): Promise<BronzeClaimDecision>;
  /** Badge record for an address, or null when absent/unavailable/gated. */
  readBadge(wallet: string): Promise<BronzeBadgeRecord | null>;
  /**
   * Never throws; every failure is a normal-fee decision. Commit also
   * requires the server-measured waived fee from the landed tx; without
   * it commit mismatches and the reservation is left untouched.
   */
  applyAllowance(
    req: BronzeAllowanceRequest,
    nowMs: number,
    verified?: BronzeVerifiedCommit,
  ): Promise<BronzeAllowanceDecision>;
  /** Persist a signed earn intent before finalized-fetch settle retry. */
  recordPendingClaim(req: BronzePendingClaimRequest, nowMs: number): Promise<BronzePendingClaimDecision>;
  readPendingClaim(wallet: string, txSignature: string): Promise<BronzePendingClaim | null>;
  /** Server-only cleanup after a definitive earn refusal. */
  clearPendingClaim(wallet: string, txSignature: string): Promise<void>;
  /** Hold the month as pending-commit until landed-tx settle verifies. */
  markPendingCommit(req: BronzeAllowanceRequest, nowMs: number): Promise<BronzeAllowanceDecision>;
}

const CLAIM_CODES: ReadonlySet<string> = new Set([
  "earned",
  "already_earned_same",
  "earn_signature_replayed",
  "invalid",
  "unavailable",
  "gated_off",
]);

const ALLOWANCE_CODES: ReadonlySet<string> = new Set([
  "reserved",
  "already_reserved_same",
  "reserved_replaced_expired",
  "committed",
  "already_committed_same",
  "pending_commit",
  "released",
  "active_other",
  "used",
  "mismatch",
  "not_found",
  "no_badge",
  "invalid",
  "unavailable",
  "gated_off",
]);

/**
 * Verify a wallet's ed25519 signature over a server-rebuilt canonical
 * message. Node stdlib only: raw 32-byte public key wrapped in the fixed
 * SPKI DER prefix for Ed25519 (OID 1.3.101.112). Malformed key/signature
 * is a plain false, never an exception to the caller.
 */
export function verifyBronzeSignature(wallet: string, message: string, signature: string): boolean {
  try {
    const pubkey = base58Decode(wallet);
    const sig = base58Decode(signature);
    if (!pubkey || pubkey.length !== 32 || !sig || sig.length !== 64) return false;
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pubkey)]);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return cryptoVerify(null, Buffer.from(message, "utf8"), key, Buffer.from(sig));
  } catch {
    return false;
  }
}

function claimDecision(code: BronzeClaimCode, record: BronzeBadgeRecord | null): BronzeClaimDecision {
  return { code, badge: code === "earned" || code === "already_earned_same", record };
}

/** Shared claim pre-flight: proof/intent validation, then signature. */
function claimPreflight(req: BronzeClaimRequest, nowMs: number): BronzeClaimDecision | null {
  const invalid = validateClaimRequest(req, nowMs);
  if (invalid) return claimDecision(invalid, null);
  if (!verifyBronzeSignature(req.proof.wallet, bronzeClaimMessage(req), req.signature)) {
    return claimDecision("invalid", null);
  }
  return null;
}

/** Shared allowance pre-flight: validation, then signature. */
function allowancePreflight(req: BronzeAllowanceRequest, nowMs: number): BronzeAllowanceDecision | null {
  const invalid = validateAllowanceRequest(req, nowMs);
  if (invalid) return bronzeAllowanceDecision(invalid, typeof req?.month === "string" ? req.month : "");
  if (!verifyBronzeSignature(req.wallet, bronzeAllowanceMessage(req), req.signature)) {
    return bronzeAllowanceDecision("invalid", req.month);
  }
  return null;
}

function pendingClaimPreflight(req: BronzePendingClaimRequest, nowMs: number): BronzePendingClaimDecision | null {
  if (!Number.isFinite(nowMs) || !req || typeof req !== "object") return { code: "invalid", badge: false };
  if (!isCanonicalPubkey(req.wallet) || !isCanonicalSignature(req.txSignature)) return { code: "invalid", badge: false };
  if (req.kind !== "reclaim" && req.kind !== "swap") return { code: "invalid", badge: false };
  if (!isCanonicalSignature(req.signature) || !Number.isFinite(req.expiresAtMs)) return { code: "invalid", badge: false };
  if (req.expiresAtMs < nowMs - BRONZE_CLOCK_SKEW_MS) return { code: "invalid", badge: false };
  if (req.expiresAtMs > nowMs + CLAIM_INTENT_TTL_MS + BRONZE_CLOCK_SKEW_MS) return { code: "invalid", badge: false };
  const message = bronzeClaimMessage({
    proof: { wallet: req.wallet, signature: req.txSignature, kind: req.kind, network: "mainnet", feeLamports: 1, verifiedAtMs: nowMs },
    expiresAtMs: req.expiresAtMs,
  });
  if (!verifyBronzeSignature(req.wallet, message, req.signature)) return { code: "invalid", badge: false };
  return null;
}

/**
 * In-memory store for tests and non-production design work. Transitions
 * run synchronously inside each call, so concurrent callers in one
 * process serialise exactly like Redis scripts do. Never used in
 * production: a per-instance badge/allowance ledger would hand every
 * instance its own badge and free slot.
 */
export class MemoryBronzeBadgeStore implements BronzeBadgeStore {
  readonly backend = "memory" as const;
  private readonly badges = new Map<string, BronzeBadgeRecord>();
  private readonly consumedEarn = new Map<string, string>();
  private readonly allowances = new Map<string, BronzeAllowanceState>();
  private readonly pendingClaims = new Map<string, BronzePendingClaim>();

  async claim(req: BronzeClaimRequest, nowMs: number): Promise<BronzeClaimDecision> {
    const refused = claimPreflight(req, nowMs);
    if (refused) return refused;
    const existing = this.badges.get(req.proof.wallet);
    if (existing) {
      this.pendingClaims.delete(bronzePendingClaimKey(req.proof.wallet, req.proof.signature));
      return claimDecision("already_earned_same", existing);
    }
    const consumedBy = this.consumedEarn.get(req.proof.signature);
    if (consumedBy && consumedBy !== req.proof.wallet) {
      return claimDecision("earn_signature_replayed", null);
    }
    const record: BronzeBadgeRecord = {
      wallet: req.proof.wallet,
      earnSignature: req.proof.signature,
      earnKind: req.proof.kind,
      feeLamports: req.proof.feeLamports,
      earnedAtMs: nowMs,
    };
    this.badges.set(record.wallet, record);
    this.consumedEarn.set(record.earnSignature, record.wallet);
    this.pendingClaims.delete(bronzePendingClaimKey(record.wallet, record.earnSignature));
    return claimDecision("earned", record);
  }

  async readBadge(wallet: string): Promise<BronzeBadgeRecord | null> {
    return this.badges.get(wallet) ?? null;
  }

  async applyAllowance(
    req: BronzeAllowanceRequest,
    nowMs: number,
    verified?: BronzeVerifiedCommit,
  ): Promise<BronzeAllowanceDecision> {
    const refused = allowancePreflight(req, nowMs);
    if (refused) return refused;
    if (!this.badges.has(req.wallet)) return bronzeAllowanceDecision("no_badge", req.month);
    const key = bronzeAllowanceKey(req.wallet, req.month);
    const { code, next } = bronzeAllowanceTransition(this.allowances.get(key) ?? null, req, nowMs, verified);
    if (next) this.allowances.set(key, next);
    else this.allowances.delete(key);
    return bronzeAllowanceDecision(code, req.month);
  }

  async recordPendingClaim(req: BronzePendingClaimRequest, nowMs: number): Promise<BronzePendingClaimDecision> {
    const refused = pendingClaimPreflight(req, nowMs);
    if (refused) return refused;
    if (this.badges.has(req.wallet)) return { code: "already_earned_same", badge: true };
    const key = bronzePendingClaimKey(req.wallet, req.txSignature);
    const existing = this.pendingClaims.get(key);
    if (existing && existing.kind !== req.kind) return { code: "invalid", badge: false };
    if (!existing) {
      this.pendingClaims.set(key, {
        wallet: req.wallet,
        txSignature: req.txSignature,
        kind: req.kind,
        recordedAtMs: nowMs,
      });
    }
    return { code: "pending_claim", badge: false };
  }

  async readPendingClaim(wallet: string, txSignature: string): Promise<BronzePendingClaim | null> {
    return this.pendingClaims.get(bronzePendingClaimKey(wallet, txSignature)) ?? null;
  }

  async clearPendingClaim(wallet: string, txSignature: string): Promise<void> {
    this.pendingClaims.delete(bronzePendingClaimKey(wallet, txSignature));
  }

  async markPendingCommit(req: BronzeAllowanceRequest, nowMs: number): Promise<BronzeAllowanceDecision> {
    const refused = allowancePreflight(req, nowMs);
    if (refused) return refused;
    if (req.action !== "commit") return bronzeAllowanceDecision("invalid", req.month);
    if (!this.badges.has(req.wallet)) return bronzeAllowanceDecision("no_badge", req.month);
    const key = bronzeAllowanceKey(req.wallet, req.month);
    const { code, next } = bronzePendingCommitTransition(this.allowances.get(key) ?? null, req, nowMs);
    if (next) this.allowances.set(key, next);
    else this.allowances.delete(key);
    return bronzeAllowanceDecision(code, req.month);
  }
}

/** Gated off or Redis unavailable in production: no badge, normal fee. */
export class UnavailableBronzeBadgeStore implements BronzeBadgeStore {
  readonly backend = "unavailable" as const;
  private readonly claimCode: BronzeClaimCode;
  private readonly allowanceCode: BronzeAllowanceCode;

  constructor(code: "gated_off" | "unavailable" = "unavailable") {
    this.claimCode = code;
    this.allowanceCode = code;
  }

  async claim(_req: BronzeClaimRequest, _nowMs: number): Promise<BronzeClaimDecision> {
    return claimDecision(this.claimCode, null);
  }

  async readBadge(_wallet: string): Promise<BronzeBadgeRecord | null> {
    return null;
  }

  async applyAllowance(req: BronzeAllowanceRequest, _nowMs: number): Promise<BronzeAllowanceDecision> {
    return bronzeAllowanceDecision(this.allowanceCode, typeof req?.month === "string" ? req.month : "");
  }

  async recordPendingClaim(_req: BronzePendingClaimRequest, _nowMs: number): Promise<BronzePendingClaimDecision> {
    return { code: this.claimCode === "gated_off" ? "gated_off" : "unavailable", badge: false };
  }

  async readPendingClaim(_wallet: string, _txSignature: string): Promise<BronzePendingClaim | null> {
    return null;
  }

  async clearPendingClaim(_wallet: string, _txSignature: string): Promise<void> {}

  async markPendingCommit(req: BronzeAllowanceRequest, _nowMs: number): Promise<BronzeAllowanceDecision> {
    return bronzeAllowanceDecision(this.allowanceCode, typeof req?.month === "string" ? req.month : "");
  }
}

/**
 * Atomic claim. KEYS[1] = badge key, KEYS[2] = earn-consumption key,
 * KEYS[3] = pending-claim key for this wallet+tx (cleared on settle).
 * ARGV = wallet, serialised record. Returns { code, storedRecordOrEmpty }.
 * Malformed stored state fails closed (unavailable), never reads as
 * absent: treating garbage as no-badge could double-enable or replay.
 */
export const BRONZE_CLAIM_LUA = `
local wallet = ARGV[1]
local record = ARGV[2]
local badge = redis.call("GET", KEYS[1])
if badge then
  local parts = {}
  for part in string.gmatch(badge, "[^|]+") do parts[#parts + 1] = part end
  if #parts ~= 6 or parts[1] ~= "b" or parts[2] ~= wallet or not parts[3]
     or (parts[4] ~= "reclaim" and parts[4] ~= "swap")
     or not tonumber(parts[5]) or tonumber(parts[5]) < 1 or not tonumber(parts[6]) then
    return {"unavailable", badge}
  end
  redis.call("DEL", KEYS[3])
  return {"already_earned_same", badge}
end
local consumed = redis.call("GET", KEYS[2])
if consumed then
  if consumed ~= wallet then return {"earn_signature_replayed", ""} end
  -- Same wallet consumed this earn tx but the badge key is absent: state
  -- is inconsistent (keys are written together), so fail closed rather
  -- than guess which half survived.
  return {"unavailable", ""}
end
redis.call("SET", KEYS[1], record)
redis.call("SET", KEYS[2], wallet)
redis.call("DEL", KEYS[3])
return {"earned", record}
`;


/**
 * Atomic pending earn-claim record. KEYS[1] = badge key, KEYS[2] =
 * pending-claim key. ARGV = wallet, serialised pending, kind, ttlMs.
 * Idempotent for the same wallet+tx+kind; a kind mismatch refuses.
 * Returns { code, storedPendingOrEmpty }.
 */
export const BRONZE_PENDING_CLAIM_LUA = `
local wallet = ARGV[1]
local pending = ARGV[2]
local kind = ARGV[3]
local ttl = tonumber(ARGV[4])
local badge = redis.call("GET", KEYS[1])
if badge then
  local parts = {}
  for part in string.gmatch(badge, "[^|]+") do parts[#parts + 1] = part end
  if #parts ~= 6 or parts[1] ~= "b" or parts[2] ~= wallet
     or (parts[4] ~= "reclaim" and parts[4] ~= "swap")
     or not tonumber(parts[5]) or tonumber(parts[5]) < 1 or not tonumber(parts[6]) then
    return {"unavailable", ""}
  end
  redis.call("DEL", KEYS[2])
  return {"already_earned_same", ""}
end
local raw = redis.call("GET", KEYS[2])
if raw then
  local parts = {}
  for part in string.gmatch(raw, "[^|]+") do parts[#parts + 1] = part end
  if #parts ~= 5 or parts[1] ~= "pc" or parts[2] ~= wallet
     or (parts[4] ~= "reclaim" and parts[4] ~= "swap") or not tonumber(parts[5]) then
    return {"unavailable", raw}
  end
  if parts[4] ~= kind then return {"invalid", raw} end
  return {"pending_claim", raw}
end
redis.call("SET", KEYS[2], pending, "PX", ttl)
return {"pending_claim", pending}
`;

/**
 * Atomic allowance transition with badge check. KEYS[1] = badge key,
 * KEYS[2] = allowance key. ARGV = action, reservationId, wallet, nowMs,
 * expiresAtMs, feeLamports, accounts, txSignature, ttlMs,
 * server-measured waivedFeeLamports. Action pending_commit is the
 * internal settle-hold transition (signed commit terms, no waiver yet).
 * Mirrors bronzeAllowanceTransition() branch for branch.
 * Returns { code, storedStateOrEmpty }.
 */
export const BRONZE_ALLOWANCE_LUA = `
local action = ARGV[1]
local rid = ARGV[2]
local wallet = ARGV[3]
local now = tonumber(ARGV[4])
local nowStr = ARGV[4]
local expiresStr = ARGV[5]
local fee = tonumber(ARGV[6])
local feeStr = ARGV[6]
local accounts = tonumber(ARGV[7])
local accountsStr = ARGV[7]
local txsig = ARGV[8]
local ttl = tonumber(ARGV[9])
local waived = tonumber(ARGV[10])
local waivedStr = ARGV[10]
local landedAccts = tonumber(ARGV[11])
local landedAcctsStr = ARGV[11]
local function isInt(v) return v ~= nil and v == math.floor(v) end
local badge = redis.call("GET", KEYS[1])
if not badge then return {"no_badge", ""} end
local bparts = {}
for part in string.gmatch(badge, "[^|]+") do bparts[#bparts + 1] = part end
if #bparts ~= 6 or bparts[1] ~= "b" or bparts[2] ~= wallet
   or (bparts[4] ~= "reclaim" and bparts[4] ~= "swap")
   or not tonumber(bparts[5]) or tonumber(bparts[5]) < 1 or not tonumber(bparts[6]) then
  return {"unavailable", ""}
end
local raw = redis.call("GET", KEYS[2])
local kind, srid, swallet, sexpires, sfee, saccts, stx = nil, nil, nil, nil, nil, nil, nil
if raw then
  local parts = {}
  for part in string.gmatch(raw, "[^|]+") do parts[#parts + 1] = part end
  kind, srid, swallet = parts[1], parts[2], parts[3]
  local shapeOk = false
  if kind == "r" and #parts == 6 then
    sexpires, sfee, saccts = tonumber(parts[4]), tonumber(parts[5]), tonumber(parts[6])
    shapeOk = sexpires ~= nil and isInt(sfee) and sfee >= 1 and sfee <= 500000
      and isInt(saccts) and saccts >= 1 and saccts <= 10
  elseif kind == "p" and #parts == 7 then
    stx, saccts, sfee = parts[4], tonumber(parts[5]), tonumber(parts[6])
    shapeOk = stx ~= nil and stx ~= "" and isInt(saccts) and saccts >= 1 and saccts <= 10
      and isInt(sfee) and sfee >= 1 and sfee <= 500000 and tonumber(parts[7]) ~= nil
  elseif kind == "h" and #parts == 6 then
    saccts, sfee = tonumber(parts[4]), tonumber(parts[5])
    shapeOk = isInt(saccts) and saccts >= 1 and saccts <= 10
      and isInt(sfee) and sfee >= 1 and sfee <= 500000 and tonumber(parts[6]) ~= nil
  elseif kind == "c" and #parts == 8 then
    stx, saccts, sfee = parts[4], tonumber(parts[6]), tonumber(parts[7])
    local swaived = tonumber(parts[8])
    shapeOk = stx ~= nil and stx ~= "" and tonumber(parts[5]) ~= nil
      and isInt(saccts) and saccts >= 1 and saccts <= 10
      and isInt(sfee) and sfee >= 1 and sfee <= 500000
      and isInt(swaived) and swaived >= 1 and swaived <= sfee
  end
  if not shapeOk or not srid or not swallet then
    return {"unavailable", raw}
  end
end
local same = kind ~= nil and srid == rid and swallet == wallet
local termsOk = isInt(accounts) and accounts >= 1 and accounts <= 10
  and isInt(fee) and fee >= 1 and fee <= 500000
local landedShape = isInt(landedAccts) and landedAccts >= 1 and landedAccts <= 10
  and isInt(waived) and waived >= 1
local landedOk = landedShape and waived <= 500000
local code, next = nil, nil
if action == "reserve" then
  local reserved = "r|" .. rid .. "|" .. wallet .. "|" .. expiresStr .. "|" .. feeStr .. "|" .. accountsStr
  if not kind then code, next = "reserved", reserved
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif kind == "p" or kind == "h" then code, next = "pending_commit", raw
  elseif same then
    -- One-shot terms: active hold keeps original fee/accounts/expiry.
    if sexpires > now then code, next = "already_reserved_same", raw
    else code, next = "reserved", reserved end
  elseif sexpires <= now then code, next = "reserved_replaced_expired", reserved
  else code, next = "active_other", raw end
elseif action == "hold" then
  if not termsOk then code, next = "mismatch", raw
  elseif not kind then code, next = "not_found", nil
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif kind == "p" then code, next = "pending_commit", raw
  elseif not same then code, next = "mismatch", raw
  elseif saccts ~= accounts or sfee ~= fee then code, next = "mismatch", raw
  elseif kind == "h" then code, next = "pending_commit", raw
  else
    code, next = "pending_commit",
      "h|" .. rid .. "|" .. wallet .. "|" .. accountsStr .. "|" .. feeStr .. "|" .. nowStr
  end
elseif action == "commit" then
  if not termsOk or txsig == "" or not isInt(waived) or waived < 1
     or (waived > fee and not landedShape) then
    code, next = "mismatch", raw
  elseif not kind then code, next = "not_found", nil
  elseif waived > 500000 then
    if kind == "c" then
      code, next = (same and stx == txsig) and "already_committed_same" or "used", raw
    elseif swallet == wallet and landedShape then
      code, next = "pending_commit",
        "p|" .. srid .. "|" .. wallet .. "|" .. txsig .. "|" .. landedAcctsStr .. "|500000|" .. nowStr
    else code, next = "mismatch", raw end
  elseif kind == "c" then
    code, next = (same and stx == txsig) and "already_committed_same" or "used", raw
  elseif not same or saccts ~= accounts or sfee ~= fee or waived > sfee
     or (kind == "p" and stx ~= txsig) then
    -- Server-verified landed fee-free close by this wallet consumed the
    -- waiver even on terms drift: settle used with landed terms.
    if swallet == wallet and landedOk then
      code, next = "committed",
        "c|" .. srid .. "|" .. wallet .. "|" .. txsig .. "|" .. nowStr .. "|" .. landedAcctsStr .. "|" .. waivedStr .. "|" .. waivedStr
    else
      code, next = (kind == "p" and not same) and "pending_commit" or "mismatch", raw
    end
  else
    code, next = "committed",
      "c|" .. rid .. "|" .. wallet .. "|" .. txsig .. "|" .. nowStr .. "|" .. accountsStr .. "|" .. feeStr .. "|" .. waivedStr
  end
elseif action == "pending_commit" then
  if not termsOk or txsig == "" then
    code, next = "mismatch", raw
  elseif not kind then code, next = "not_found", nil
  elseif kind == "c" then
    code, next = (same and stx == txsig) and "already_committed_same" or "used", raw
  elseif not same then
    code, next = kind == "p" and "pending_commit" or "mismatch", raw
  elseif saccts ~= accounts or sfee ~= fee then
    code, next = "mismatch", raw
  elseif kind == "p" then
    code, next = stx == txsig and "pending_commit" or "mismatch", raw
  else
    code, next = "pending_commit",
      "p|" .. rid .. "|" .. wallet .. "|" .. txsig .. "|" .. accountsStr .. "|" .. feeStr .. "|" .. nowStr
  end
else
  if not kind then code, next = "not_found", nil
  elseif kind == "c" then code, next = same and "already_committed_same" or "used", raw
  elseif kind == "p" then code, next = "pending_commit", raw
  elseif same then code, next = "released", nil
  else code, next = "mismatch", raw end
end
if next then redis.call("SET", KEYS[2], next, "PX", ttl)
else redis.call("DEL", KEYS[2]) end
return {code, next or ""}
`;

type RedisEvalClient = {
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
  get: (key: string) => Promise<unknown>;
  del?: (key: string) => Promise<unknown>;
};

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("bronze-store timeout")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

export class RedisBronzeBadgeStore implements BronzeBadgeStore {
  readonly backend = "redis" as const;
  private readonly redis: RedisEvalClient;
  private readonly timeoutMs: number;

  constructor(redis: RedisEvalClient, timeoutMs: number = BRONZE_STORE_TIMEOUT_MS) {
    this.redis = redis;
    this.timeoutMs = timeoutMs;
  }

  async claim(req: BronzeClaimRequest, nowMs: number): Promise<BronzeClaimDecision> {
    const refused = claimPreflight(req, nowMs);
    if (refused) return refused;
    const record: BronzeBadgeRecord = {
      wallet: req.proof.wallet,
      earnSignature: req.proof.signature,
      earnKind: req.proof.kind,
      feeLamports: req.proof.feeLamports,
      earnedAtMs: nowMs,
    };
    try {
      const raw = await withTimeout(
        this.redis.eval(
          BRONZE_CLAIM_LUA,
          [
            bronzeBadgeKey(record.wallet),
            bronzeEarnKey(record.earnSignature),
            bronzePendingClaimKey(record.wallet, record.earnSignature),
          ],
          [record.wallet, serializeBadgeRecord(record)],
        ),
        this.timeoutMs,
      );
      const row = Array.isArray(raw) ? raw : [];
      const code = typeof row[0] === "string" && CLAIM_CODES.has(row[0]) ? (row[0] as BronzeClaimCode) : null;
      if (!code) return claimDecision("unavailable", null);
      if (code === "earned" || code === "already_earned_same") {
        // The badge is only honoured when the stored record parses and
        // belongs to this wallet; anything else fails closed.
        const stored = parseBadgeRecord(row[1]);
        if (!stored || stored.wallet !== record.wallet) return claimDecision("unavailable", null);
        return claimDecision(code, stored);
      }
      return claimDecision(code, null);
    } catch {
      return claimDecision("unavailable", null);
    }
  }

  async readBadge(wallet: string): Promise<BronzeBadgeRecord | null> {
    try {
      const raw = await withTimeout(this.redis.get(bronzeBadgeKey(wallet)), this.timeoutMs);
      const record = parseBadgeRecord(raw);
      return record && record.wallet === wallet ? record : null;
    } catch {
      return null;
    }
  }

  async applyAllowance(
    req: BronzeAllowanceRequest,
    nowMs: number,
    verified?: BronzeVerifiedCommit,
  ): Promise<BronzeAllowanceDecision> {
    return this.runAllowance(req, nowMs, req.action, verified);
  }

  async markPendingCommit(req: BronzeAllowanceRequest, nowMs: number): Promise<BronzeAllowanceDecision> {
    if (req?.action !== "commit") {
      return bronzeAllowanceDecision("invalid", typeof req?.month === "string" ? req.month : "");
    }
    return this.runAllowance(req, nowMs, "pending_commit");
  }

  private async runAllowance(
    req: BronzeAllowanceRequest,
    nowMs: number,
    luaAction: string,
    verified?: BronzeVerifiedCommit,
  ): Promise<BronzeAllowanceDecision> {
    const refused = allowancePreflight(req, nowMs);
    if (refused) return refused;
    try {
      const raw = await withTimeout(
        this.redis.eval(
          BRONZE_ALLOWANCE_LUA,
          [bronzeBadgeKey(req.wallet), bronzeAllowanceKey(req.wallet, req.month)],
          [
            luaAction,
            req.reservationId,
            req.wallet,
            nowMs,
            req.expiresAtMs ?? 0,
            req.feeLamports ?? 0,
            req.accounts ?? 0,
            req.txSignature ?? "",
            allowanceKeyTtlSec(req.month, nowMs) * 1000,
            verified?.waivedFeeLamports ?? 0,
            verified?.landedAccounts ?? 0,
          ],
        ),
        this.timeoutMs,
      );
      const row = Array.isArray(raw) ? raw : [];
      const code =
        typeof row[0] === "string" && ALLOWANCE_CODES.has(row[0]) ? (row[0] as BronzeAllowanceCode) : null;
      if (!code) return bronzeAllowanceDecision("unavailable", req.month);
      const decision = bronzeAllowanceDecision(code, req.month);
      // A reported outcome is only honoured when the stored state the
      // script reports is exactly this reservation with these terms.
      const stored = parseAllowanceState(row[1]);
      if (decision.waiveFee) {
        if (
          !stored ||
          stored.kind !== "reserved" ||
          stored.reservationId !== req.reservationId ||
          stored.wallet !== req.wallet ||
          stored.feeLamports !== req.feeLamports ||
          stored.accounts !== req.accounts
        ) {
          return bronzeAllowanceDecision("unavailable", req.month);
        }
      }
      if (code === "committed" || code === "already_committed_same") {
        const exactTerms =
          stored?.kind === "committed" &&
          stored.reservationId === req.reservationId &&
          stored.accounts === req.accounts &&
          stored.feeLamports === req.feeLamports;
        const landedTerms =
          stored?.kind === "committed" &&
          verified?.landedAccounts !== undefined &&
          stored.accounts === verified.landedAccounts &&
          stored.feeLamports === verified.waivedFeeLamports;
        if (
          !stored ||
          stored.kind !== "committed" ||
          stored.wallet !== req.wallet ||
          stored.txSignature !== req.txSignature ||
          (!exactTerms && !landedTerms) ||
          (luaAction === "commit" && stored.waivedFeeLamports !== verified?.waivedFeeLamports)
        ) {
          return bronzeAllowanceDecision("unavailable", req.month);
        }
      }
      if (code === "pending_commit" && luaAction === "hold") {
        if (
          !stored ||
          stored.kind !== "held" ||
          stored.reservationId !== req.reservationId ||
          stored.wallet !== req.wallet ||
          stored.accounts !== req.accounts ||
          stored.feeLamports !== req.feeLamports
        ) {
          return bronzeAllowanceDecision("unavailable", req.month);
        }
      }
      if (code === "pending_commit" && luaAction === "commit") {
        if (
          !stored ||
          stored.kind !== "pending" ||
          stored.wallet !== req.wallet ||
          stored.txSignature !== req.txSignature ||
          stored.accounts !== verified?.landedAccounts ||
          stored.feeLamports !== MAX_FEE_WAIVED_LAMPORTS
        ) {
          return bronzeAllowanceDecision("unavailable", req.month);
        }
      }
      if (code === "pending_commit" && luaAction === "pending_commit") {
        if (
          !stored ||
          stored.kind !== "pending" ||
          stored.reservationId !== req.reservationId ||
          stored.wallet !== req.wallet ||
          stored.txSignature !== req.txSignature ||
          stored.accounts !== req.accounts ||
          stored.feeLamports !== req.feeLamports
        ) {
          return bronzeAllowanceDecision("unavailable", req.month);
        }
      }
      return decision;
    } catch {
      return bronzeAllowanceDecision("unavailable", req.month);
    }
  }

  async recordPendingClaim(req: BronzePendingClaimRequest, nowMs: number): Promise<BronzePendingClaimDecision> {
    const refused = pendingClaimPreflight(req, nowMs);
    if (refused) return refused;
    const pending: BronzePendingClaim = {
      wallet: req.wallet,
      txSignature: req.txSignature,
      kind: req.kind,
      recordedAtMs: nowMs,
    };
    try {
      const raw = await withTimeout(
        this.redis.eval(
          BRONZE_PENDING_CLAIM_LUA,
          [bronzeBadgeKey(req.wallet), bronzePendingClaimKey(req.wallet, req.txSignature)],
          [req.wallet, serializePendingClaim(pending), req.kind, PENDING_CLAIM_TTL_MS],
        ),
        this.timeoutMs,
      );
      const row = Array.isArray(raw) ? raw : [];
      if (row[0] === "already_earned_same") return { code: "already_earned_same", badge: true };
      if (row[0] === "invalid") return { code: "invalid", badge: false };
      if (row[0] !== "pending_claim") return { code: "unavailable", badge: false };
      const stored = parsePendingClaim(row[1]);
      if (!stored || stored.wallet !== req.wallet || stored.txSignature !== req.txSignature || stored.kind !== req.kind) {
        return { code: "unavailable", badge: false };
      }
      return { code: "pending_claim", badge: false };
    } catch {
      return { code: "unavailable", badge: false };
    }
  }

  async readPendingClaim(wallet: string, txSignature: string): Promise<BronzePendingClaim | null> {
    try {
      const raw = await withTimeout(this.redis.get(bronzePendingClaimKey(wallet, txSignature)), this.timeoutMs);
      const pending = parsePendingClaim(raw);
      return pending && pending.wallet === wallet && pending.txSignature === txSignature ? pending : null;
    } catch {
      return null;
    }
  }

  async clearPendingClaim(wallet: string, txSignature: string): Promise<void> {
    try {
      const client = this.redis;
      if (typeof client.del === "function") {
        await withTimeout(client.del(bronzePendingClaimKey(wallet, txSignature)), this.timeoutMs);
      }
    } catch {
      // Best-effort cleanup; a stale pending record never enables a badge.
    }
  }
}

let override: BronzeBadgeStore | null = null;
let cached: BronzeBadgeStore | null = null;

/**
 * The gated factory. Flag off (the default, and the state this PR ships
 * in) means gated_off for every request. Flag on with Redis credentials
 * uses the shared Upstash Redis; flag on in production without
 * credentials is unavailable, never memory; flag on outside production
 * without credentials uses memory for design work only.
 */
export function createBronzeBadgeStore(
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
): BronzeBadgeStore {
  if (env[BRONZE_BADGE_ENV_FLAG] !== "1") return new UnavailableBronzeBadgeStore("gated_off");
  const creds = redisCredentials(env);
  if (creds) {
    try {
      return new RedisBronzeBadgeStore(new Redis({ url: creds.url, token: creds.token }));
    } catch {
      return new UnavailableBronzeBadgeStore("unavailable");
    }
  }
  return isProductionEnv(env) ? new UnavailableBronzeBadgeStore("unavailable") : new MemoryBronzeBadgeStore();
}

export function getBronzeBadgeStore(): BronzeBadgeStore {
  if (override) return override;
  cached ??= createBronzeBadgeStore(process.env);
  return cached;
}

/** Test hook: inject a store (pass null to clear and re-read env next time). */
export function setBronzeBadgeStore(store: BronzeBadgeStore | null): void {
  override = store;
  cached = null;
}

// Re-exported so wiring code has one import surface for state inspection.
export { parseAllowanceState, parseBadgeRecord, serializeAllowanceState, serializeBadgeRecord };
