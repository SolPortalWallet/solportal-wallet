// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet test, server side. Default-off and fail-closed:
 * custody flag + valid master key + Joe's exact held-pending unclaimed
 * outcome + Turnstile keys + Redis, or every route refuses. The envelope
 * seed exists in plaintext only inside seal/payout calls; Redis holds
 * AES-256-GCM ciphertext, hashes, counts and public signatures — never
 * a seed, claim token, or winner cookie value. Redis Lua is the atomic
 * authority for entry crowning and the winner claim lock; there is no
 * per-instance fallback in production because memory could crown or pay
 * twice. Internal review is not an independent audit; caps stay.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { clientIp, getRateStore, redisCredentials, trustedClientIp, trustedIpOnly, type RateStore } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { dropTestCommitment, isDropTestIdempotencyKey } from "@/lib/vela/drop-test";
import {
  GIVEAWAY_CLAIM_WINDOW_MS,
  GIVEAWAY_ENTRY_WINDOW_MS,
  decideGiveawaySeal,
} from "@/lib/vela/giveaway-custody";
import {
  GIVEAWAY_DROPS_KEY,
  giveawayCustodyEnabled,
  isGiveawayDropId,
  releaseGiveawayCustody,
  reserveGiveawayCustody,
  revealGiveawaySecret,
  sealGiveawaySecret,
  type GiveawayEnvelope,
} from "@/lib/vela/giveaway-custody.server";
import {
  GIVEAWAY_INTENT_TTL_MS,
  GIVEAWAY_IP_ATTEMPT_LIMIT,
  GIVEAWAY_IP_COUNTED_LIMIT,
  GIVEAWAY_MAINNET_CONCURRENT,
  GIVEAWAY_MAINNET_ENTRY_CAP,
  GIVEAWAY_PAYOUT_CU_LIMIT,
  GIVEAWAY_PAYOUT_CU_PRICE_MICRO,
  GIVEAWAY_PAYOUT_FEE_LAMPORTS,
  decideGiveawayEntry,
  giveawayKillSwitch,
  giveawayMainnetEnabled,
  giveawaySenderTotals,
  isSolanaAddress,
  publicGiveawaySnapshot,
  verifyGiveawayFundingTx,
  verifyGiveawayPayoutTx,
  type GiveawayEntryOutcome,
  type GiveawayMainnetInternal,
  type GiveawayMainnetSnapshot,
  type GiveawayMainnetState,
} from "@/lib/vela/giveaway-mainnet";
import { mainnetRulesHash } from "@/lib/vela/giveaway-verify";
import { parseGiveawayPrizeSol } from "@/lib/vela/giveaway-practice";
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  drawGiveawaySpot,
  drawWeightedSpot,
  giveawayRulesVersionOrLegacy,
  giveawaySpotRange,
  isGiveawaySpot,
  type GiveawayRulesVersion,
} from "@/lib/vela/giveaway-odds";
import { fetchJupiterPricesStrict, heliusRpc } from "@/lib/vela/helius.server";

export const GIVEAWAY_COOKIE = "sp_giveaway";
const COOKIE_TTL_SEC = 7 * 24 * 60 * 60;
const RECORD_TTL_MS = 400 * 24 * 60 * 60_000;
const BODY_MAX_BYTES = 4_096;
const REDIS_TIMEOUT_MS = 3_000;
const MAX_CLAIM_ROTATIONS = 3;
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const APP_HOST = "app.solportalwallet.com";
const GIVEAWAY_HOST = "giveaway.solportalwallet.com";

export type GiveawayMainnetConfig = {
  siteKey: string;
  secretKey: string;
  paused: boolean;
  linkOrigin: string;
};

function trim(env: NodeJS.Dict<string> | NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Full arming predicate. Production arms only on the app or giveaway
 * host; preview/local arm for closed testing. Anything missing refuses.
 */
export function giveawayMainnetConfig(
  env: NodeJS.Dict<string> | NodeJS.ProcessEnv = process.env,
  hostname?: string | null,
): GiveawayMainnetConfig | null {
  if (!giveawayMainnetEnabled(env as Record<string, string | undefined>)) return null;
  if (!giveawayCustodyEnabled(env)) return null;
  if (trim(env, "RATE_STORE_FAIL_OPEN") === "1") return null;
  const siteKey = trim(env, "DROP_TEST_TURNSTILE_SITE_KEY");
  const secretKey = trim(env, "DROP_TEST_TURNSTILE_SECRET_KEY");
  if (!siteKey || !secretKey) return null;
  const vercel = trim(env, "VERCEL_ENV");
  if (vercel === "production") {
    if (hostname !== APP_HOST && hostname !== GIVEAWAY_HOST) return null;
  } else if (vercel) {
    // Enablement env is Production-only: a preview deployment with copied
    // custody env must never arm real prizes.
    return null;
  } else if (!vercel && trim(env, "NODE_ENV") === "production") {
    return null;
  }
  const linkOrigin = trim(env, "GIVEAWAY_LINK_ORIGIN") || `https://${APP_HOST}`;
  if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(linkOrigin)) return null;
  return {
    siteKey,
    secretKey,
    paused: giveawayKillSwitch(env as Record<string, string | undefined>),
    linkOrigin,
  };
}

export type GiveawayRpc = {
  getTransaction: (signature: string) => Promise<unknown>;
  /** Confirmed (not yet finalized) exact-tx read, used only to remember a verified pending funding sig (L28). */
  getTransactionConfirmed?: (signature: string) => Promise<unknown>;
  getBalance: (address: string) => Promise<number>;
  getLatestBlockhash: () => Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  sendRawTransaction: (rawBase64: string) => Promise<string>;
  signatureStatus: (signature: string) => Promise<{ err: unknown; confirmationStatus: string | null } | null>;
  getBlockHeight: () => Promise<number>;
};

function defaultRpc(): GiveawayRpc {
  const getTx = async (signature: string, commitment: "finalized" | "confirmed") => {
    const rpc = (await heliusRpc("getTransaction", [
      signature,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment },
    ])) as { result?: unknown } | null;
    return rpc?.result ?? null;
  };
  return {
    getTransaction: (signature) => getTx(signature, "finalized"),
    getTransactionConfirmed: (signature) => getTx(signature, "confirmed"),
    getBalance: async (address) => {
      const rpc = (await heliusRpc("getBalance", [address, { commitment: "confirmed" }])) as {
        result?: { value?: number };
      } | null;
      if (typeof rpc?.result?.value !== "number") throw new Error("balance unavailable");
      return rpc.result.value;
    },
    getLatestBlockhash: async () => {
      const rpc = (await heliusRpc("getLatestBlockhash", [{ commitment: "confirmed" }])) as {
        result?: { value?: { blockhash?: string; lastValidBlockHeight?: number } };
      } | null;
      const value = rpc?.result?.value;
      if (!value?.blockhash || typeof value.lastValidBlockHeight !== "number") throw new Error("blockhash unavailable");
      return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
    },
    sendRawTransaction: async (rawBase64) => {
      const rpc = (await heliusRpc("sendTransaction", [
        rawBase64,
        { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 },
      ])) as { result?: unknown } | null;
      if (typeof rpc?.result !== "string" || !rpc.result) throw new Error("send unavailable");
      return rpc.result;
    },
    signatureStatus: async (signature) => {
      const rpc = (await heliusRpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }])) as {
        result?: { value?: Array<{ err: unknown; confirmationStatus?: string | null } | null> };
      } | null;
      const row = rpc?.result?.value?.[0];
      return row ? { err: row.err ?? null, confirmationStatus: row.confirmationStatus ?? null } : null;
    },
    getBlockHeight: async () => {
      const rpc = (await heliusRpc("getBlockHeight", [{ commitment: "confirmed" }])) as { result?: unknown } | null;
      if (typeof rpc?.result !== "number") throw new Error("block height unavailable");
      return rpc.result;
    },
  };
}

async function defaultPriceCents(): Promise<bigint | null> {
  try {
    const quotes = await fetchJupiterPricesStrict([WSOL_MINT]);
    const price = quotes.find((q) => q.mint === WSOL_MINT)?.priceUsd;
    if (!price || !Number.isFinite(price) || price <= 0) return null;
    // Round up: a higher SOL price values the prize higher, so the $25
    // cap check can only refuse a borderline seal, never wave it through.
    return BigInt(Math.ceil(price * 100));
  } catch {
    return null;
  }
}

export type GiveawayTurnstileAction = "giveaway-entry" | "giveaway-claim";
export type GiveawayVerifier = (args: {
  token: string;
  ip: string;
  hostname: string;
  idempotencyKey: string;
  action: GiveawayTurnstileAction;
  config: GiveawayMainnetConfig;
}) => Promise<boolean>;

export async function verifyGiveawayTurnstile(
  args: Parameters<GiveawayVerifier>[0],
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (!args.token || args.token.length > 2_048) return false;
  const body = new URLSearchParams({
    secret: args.config.secretKey,
    response: args.token,
    remoteip: args.ip,
    idempotency_key: args.idempotencyKey,
  });
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);
    const response = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!response.ok) return false;
    const out = (await response.json().catch(() => null)) as {
      success?: unknown;
      action?: unknown;
      hostname?: unknown;
    } | null;
    return out?.success === true && out.action === args.action && out.hostname === args.hostname;
  } catch {
    return false;
  }
}

/* ---------------- store ---------------- */

export type GiveawayEnterResult = {
  outcome: GiveawayEntryOutcome | "not-found" | "idempotency-conflict";
  state: GiveawayMainnetState | "not-found";
  count: number;
  ordinal: number | null;
  winner: boolean;
  replay: boolean;
};

export type GiveawayClaimLockResult = {
  outcome: "locked" | "paying" | "already-claimed" | "not-winner" | "closed" | "not-found";
  record: GiveawayMainnetInternal | null;
};

export interface GiveawayStore {
  reserve(id: string, prizeLamports: number, intent?: { ipHash: string; now: number; intentExpiresAt: number }): Promise<string>;
  release(id: string): Promise<void>;
  /** Drop ids currently holding a custody reserve (squat sweep). */
  reservedIds(): Promise<string[]>;
  create(record: GiveawayMainnetInternal): Promise<boolean>;
  /** Delete a never-disclosed intent record (refused/ambiguous reserve). */
  deleteRecord(id: string): Promise<void>;
  get(id: string): Promise<GiveawayMainnetInternal | null>;
  replay(id: string, key: string, cookieHash: string): Promise<GiveawayEnterResult | null>;
  enter(args: {
    id: string;
    now: number;
    cookieHash: string;
    ipHash: string;
    idempotencyKey: string;
    claimTokenHash: string | null;
  }): Promise<GiveawayEnterResult>;
  transition(
    id: string,
    from: GiveawayMainnetState[],
    to: GiveawayMainnetState,
    patch: Partial<GiveawayMainnetInternal>,
  ): Promise<GiveawayMainnetInternal | null>;
  claimFundingSig(signature: string, id: string): Promise<boolean>;
  claimLock(args: {
    id: string;
    now: number;
    cookieHash: string;
    claimTokenHash: string;
    address: string;
  }): Promise<GiveawayClaimLockResult>;
  rotateClaimToken(id: string, now: number, cookieHash: string, newHash: string, newCookieHash?: string): Promise<boolean>;
  /** Atomic: record payout signature only while none is recorded. */
  recordPayoutSig(id: string, signature: string, lastValidBlockHeight: number, payoutLamports: number): Promise<boolean>;
  /** Atomic compare-and-clear: clears only if payoutSig still equals expected. */
  clearPayoutSig(id: string, expectedSig: string): Promise<boolean>;
  audit(id: string, event: string): Promise<void>;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function sameHash(a: string | null, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** In-memory store for tests/local only; production uses Redis Lua. */
export class MemoryGiveawayStore implements GiveawayStore {
  private records = new Map<string, GiveawayMainnetInternal>();
  private cookies = new Map<string, Set<string>>();
  private ipCounts = new Map<string, Map<string, number>>();
  private ipAttempts = new Map<string, Map<string, number>>();
  private idem = new Map<string, Map<string, string>>();
  private reserved = new Map<string, { prize: number; ipHash?: string; intentExpiresAt?: number }>();
  private fundingSigs = new Map<string, string>();
  readonly auditLog: string[] = [];

  async reserve(id: string, prizeLamports: number, intent?: { ipHash: string; now: number; intentExpiresAt: number }): Promise<string> {
    if (this.reserved.has(id)) return "duplicate";
    if (intent) {
      for (const [otherId, entry] of this.reserved) {
        if (entry.ipHash !== intent.ipHash) continue;
        const other = this.records.get(otherId);
        if ((entry.intentExpiresAt ?? 0) <= intent.now || other?.state !== "awaiting-funding") {
          entry.ipHash = undefined;
        } else if (otherId !== id) {
          return "intent-ip-limit";
        }
      }
    }
    if (this.reserved.size >= GIVEAWAY_MAINNET_CONCURRENT) return "too-many-drops";
    const aggregate = [...this.reserved.values()].reduce((a, b) => a + b.prize, 0);
    if (aggregate + prizeLamports > 500_000_000) return "aggregate-cap";
    this.reserved.set(id, { prize: prizeLamports, ipHash: intent?.ipHash, intentExpiresAt: intent?.intentExpiresAt });
    return "reserved";
  }
  async release(id: string): Promise<void> {
    this.reserved.delete(id);
  }
  async reservedIds(): Promise<string[]> {
    return [...this.reserved.keys()];
  }
  async create(record: GiveawayMainnetInternal): Promise<boolean> {
    if (this.records.has(record.id)) return false;
    this.records.set(record.id, { ...record });
    return true;
  }
  async deleteRecord(id: string): Promise<void> {
    this.records.delete(id);
  }
  async get(id: string): Promise<GiveawayMainnetInternal | null> {
    const record = this.records.get(id);
    return record ? { ...record } : null;
  }
  async replay(id: string, key: string, cookieHash: string): Promise<GiveawayEnterResult | null> {
    const prior = this.idem.get(id)?.get(key);
    if (!prior) return null;
    const [storedCookie, outcome, state, count, ordinal, winner] = prior.split("|");
    if (storedCookie !== cookieHash) {
      return { outcome: "idempotency-conflict", state: "open", count: Number(count ?? 0), ordinal: null, winner: false, replay: false };
    }
    const ordinalNumber = Number(ordinal ?? 0);
    return {
      outcome: outcome as GiveawayEnterResult["outcome"],
      state: state as GiveawayMainnetState,
      count: Number(count ?? 0),
      ordinal: ordinalNumber > 0 ? ordinalNumber : null,
      winner: winner === "1",
      replay: true,
    };
  }
  async enter(args: Parameters<GiveawayStore["enter"]>[0]): Promise<GiveawayEnterResult> {
    const record = this.records.get(args.id);
    if (!record) return { outcome: "not-found", state: "not-found", count: 0, ordinal: null, winner: false, replay: false };
    const prior = await this.replay(args.id, args.idempotencyKey, args.cookieHash);
    if (prior) return prior;
    const attempts = this.ipAttempts.get(args.id) ?? new Map<string, number>();
    this.ipAttempts.set(args.id, attempts);
    const attemptCount = (attempts.get(args.ipHash) ?? 0) + 1;
    attempts.set(args.ipHash, attemptCount);
    const decision = decideGiveawayEntry({
      state: record.state,
      count: record.count,
      winningEntry: record.winningEntry,
      now: args.now,
      entryExpiresAt: record.entryExpiresAt,
      cookieSeen: this.cookies.get(args.id)?.has(args.cookieHash) ?? false,
      ipCounted: this.ipCounts.get(args.id)?.get(args.ipHash) ?? 0,
      ipAttempts: attemptCount - 1,
    });
    const remember = (outcome: string, state: string, count: number, ordinal: number, winner: boolean) => {
      const map = this.idem.get(args.id) ?? new Map<string, string>();
      this.idem.set(args.id, map);
      map.set(args.idempotencyKey, `${args.cookieHash}|${outcome}|${state}|${count}|${ordinal}|${winner ? 1 : 0}`);
    };
    if (decision.outcome !== "counted" && decision.outcome !== "winner") {
      if (decision.outcome !== "rate-limited-ip") remember(decision.outcome, decision.state, decision.count, 0, false);
      if (decision.state !== record.state) record.state = decision.state;
      return { outcome: decision.outcome, state: decision.state, count: decision.count, ordinal: null, winner: false, replay: false };
    }
    const cookieSet = this.cookies.get(args.id) ?? new Set<string>();
    this.cookies.set(args.id, cookieSet);
    cookieSet.add(args.cookieHash);
    const ipMap = this.ipCounts.get(args.id) ?? new Map<string, number>();
    this.ipCounts.set(args.id, ipMap);
    ipMap.set(args.ipHash, (ipMap.get(args.ipHash) ?? 0) + 1);
    record.count = decision.count;
    record.state = decision.state;
    if (decision.outcome === "winner") {
      record.winnerCookieHash = args.cookieHash;
      record.claimTokenHash = args.claimTokenHash;
      record.claimDeadline = args.now + GIVEAWAY_CLAIM_WINDOW_MS;
    }
    remember(decision.outcome, decision.state, decision.count, decision.ordinal ?? 0, decision.outcome === "winner");
    return {
      outcome: decision.outcome,
      state: decision.state,
      count: decision.count,
      ordinal: decision.ordinal,
      winner: decision.outcome === "winner",
      replay: false,
    };
  }
  async transition(
    id: string,
    from: GiveawayMainnetState[],
    to: GiveawayMainnetState,
    patch: Partial<GiveawayMainnetInternal>,
  ): Promise<GiveawayMainnetInternal | null> {
    const record = this.records.get(id);
    if (!record || !from.includes(record.state)) return null;
    Object.assign(record, patch, { state: to });
    return { ...record };
  }
  async claimFundingSig(signature: string, id: string): Promise<boolean> {
    const existing = this.fundingSigs.get(signature);
    if (existing) return existing === id;
    this.fundingSigs.set(signature, id);
    return true;
  }
  async claimLock(args: Parameters<GiveawayStore["claimLock"]>[0]): Promise<GiveawayClaimLockResult> {
    const record = this.records.get(args.id);
    if (!record) return { outcome: "not-found", record: null };
    if (record.state === "opened" && record.claimDeadline !== null && args.now >= record.claimDeadline) {
      record.state = "unclaimed";
      return { outcome: "closed", record: { ...record } };
    }
    const winnerMatches = sameHash(record.winnerCookieHash, args.cookieHash) && sameHash(record.claimTokenHash, args.claimTokenHash);
    if (record.state === "claimed") {
      return { outcome: winnerMatches ? "already-claimed" : "not-winner", record: { ...record } };
    }
    if (record.state === "revealed") {
      if (!winnerMatches) return { outcome: "not-winner", record: null };
      if (!record.payoutSig) record.payoutAddress = args.address;
      else if (record.payoutAddress !== args.address) return { outcome: "closed", record: { ...record } };
      return { outcome: "paying", record: { ...record } };
    }
    if (record.state !== "opened") return { outcome: "closed", record: { ...record } };
    if (!winnerMatches) return { outcome: "not-winner", record: null };
    record.state = "revealed";
    record.payoutAddress = args.address;
    return { outcome: "locked", record: { ...record } };
  }
  async rotateClaimToken(id: string, now: number, cookieHash: string, newHash: string, newCookieHash?: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record || (record.state !== "opened" && record.state !== "revealed")) return false;
    if (record.state === "opened" && record.claimDeadline !== null && now >= record.claimDeadline) return false;
    if (!sameHash(record.winnerCookieHash, cookieHash)) return false;
    if (record.claimRotations >= MAX_CLAIM_ROTATIONS) return false;
    record.claimTokenHash = newHash;
    if (newCookieHash) record.winnerCookieHash = newCookieHash;
    record.claimRotations++;
    return true;
  }
  async recordPayoutSig(id: string, signature: string, lastValidBlockHeight: number, payoutLamports: number): Promise<boolean> {
    const record = this.records.get(id);
    if (!record || record.state !== "revealed" || record.payoutSig) return false;
    record.payoutSig = signature;
    record.payoutLastValidBlockHeight = lastValidBlockHeight;
    record.payoutLamports = payoutLamports;
    return true;
  }
  async clearPayoutSig(id: string, expectedSig: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record || record.state !== "revealed" || record.payoutSig !== expectedSig) return false;
    record.payoutSig = null;
    record.payoutLastValidBlockHeight = null;
    record.payoutLamports = null;
    return true;
  }
  async audit(id: string, event: string): Promise<void> {
    this.auditLog.push(`${id}|${event}`);
  }
}

/* ---------------- Redis store (Lua atomic authority) ---------------- */

function gkeys(id: string) {
  const prefix = `giveaway:mainnet:${id}`;
  return {
    state: `${prefix}:state`,
    cookie: `${prefix}:cookie`,
    ipCount: `${prefix}:ip-count`,
    ipAttempts: `${prefix}:ip-attempts`,
    idem: `${prefix}:idem`,
    audit: `${prefix}:audit`,
  };
}

const RECORD_FIELDS = [
  "id", "state", "sender", "envelope", "prizeLamports", "count", "winningEntry", "salt", "ipSalt",
  "commitment", "rulesHash", "rulesVersion", "createdAt", "intentExpiresAt", "entryExpiresAt", "claimDeadline",
  "fundingSig", "pendingFundingSig", "payoutSig", "payoutAddress", "payoutLamports", "payoutLastValidBlockHeight", "winnerCookieHash",
  "claimTokenHash", "claimRotations", "envelopeCipher",
] as const;

function recordToFields(record: GiveawayMainnetInternal): (string | number)[] {
  const out: (string | number)[] = [];
  for (const field of RECORD_FIELDS) {
    const value = record[field];
    out.push(field, value === null || value === undefined ? "" : (value as string | number));
  }
  return out;
}

function parseRecord(raw: unknown): GiveawayMainnetInternal | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const fields = new Map<string, string>();
  for (let i = 0; i + 1 < raw.length; i += 2) fields.set(String(raw[i]), String(raw[i + 1]));
  const id = fields.get("id") ?? "";
  const state = fields.get("state") as GiveawayMainnetState;
  if (!isGiveawayDropId(id)) return null;
  if (!["awaiting-funding", "funding-expired", "open", "opened", "revealed", "claimed", "expired-unopened", "unclaimed"].includes(state)) return null;
  const num = (key: string) => Number(fields.get(key) ?? 0);
  const nullable = (key: string) => fields.get(key) || null;
  const record: GiveawayMainnetInternal = {
    id,
    state,
    sender: fields.get("sender") ?? "",
    envelope: fields.get("envelope") ?? "",
    prizeLamports: num("prizeLamports"),
    count: num("count"),
    winningEntry: num("winningEntry"),
    salt: fields.get("salt") ?? "",
    ipSalt: fields.get("ipSalt") ?? "",
    commitment: fields.get("commitment") ?? "",
    rulesHash: fields.get("rulesHash") ?? "",
    // Envelopes sealed before weighted odds have no field: legacy v1.
    // A present-but-unknown version fails closed below.
    rulesVersion: giveawayRulesVersionOrLegacy(Number(fields.get("rulesVersion"))),
    createdAt: num("createdAt"),
    intentExpiresAt: num("intentExpiresAt"),
    entryExpiresAt: num("entryExpiresAt"),
    claimDeadline: num("claimDeadline") > 0 ? num("claimDeadline") : null,
    fundingSig: nullable("fundingSig"),
    pendingFundingSig: nullable("pendingFundingSig"),
    payoutSig: nullable("payoutSig"),
    payoutAddress: nullable("payoutAddress"),
    payoutLamports: num("payoutLamports") > 0 ? num("payoutLamports") : null,
    payoutLastValidBlockHeight: num("payoutLastValidBlockHeight") > 0 ? num("payoutLastValidBlockHeight") : null,
    winnerCookieHash: nullable("winnerCookieHash"),
    claimTokenHash: nullable("claimTokenHash"),
    claimRotations: num("claimRotations"),
    envelopeCipher: fields.get("envelopeCipher") ?? "",
  };
  if (![record.prizeLamports, record.count, record.winningEntry, record.createdAt].every(Number.isFinite)) return null;
  const storedVersion = fields.get("rulesVersion");
  if (storedVersion !== undefined && storedVersion !== "" && storedVersion !== "1" && storedVersion !== "2") return null;
  if (!isGiveawaySpot(record.rulesVersion, record.winningEntry)) return null;
  return record;
}

export const GIVEAWAY_CREATE_LUA = `
if redis.call("EXISTS", KEYS[1]) == 1 then return 0 end
redis.call("HSET", KEYS[1], unpack(ARGV, 2))
redis.call("PEXPIRE", KEYS[1], ARGV[1])
return 1
`;

export const GIVEAWAY_ENTER_LUA = `
local now = tonumber(ARGV[1])
local cookieHash = ARGV[2]
local ipHash = ARGV[3]
local idemKey = ARGV[4]
local claimWindowMs = tonumber(ARGV[5])
local entryCap = tonumber(ARGV[6])
local ipCountedLimit = tonumber(ARGV[7])
local ipAttemptLimit = tonumber(ARGV[8])
local ttlMs = tonumber(ARGV[9])
local claimTokenHash = ARGV[10]
if redis.call("EXISTS", KEYS[1]) == 0 then return {"not-found", "not-found", 0, 0, 0, 0} end
local prior = redis.call("HGET", KEYS[5], idemKey)
if prior then
  local parts = {}
  for part in string.gmatch(prior, "[^|]+") do table.insert(parts, part) end
  if parts[1] ~= cookieHash then
    return {"idempotency-conflict", redis.call("HGET", KEYS[1], "state"), tonumber(redis.call("HGET", KEYS[1], "count") or "0"), 0, 0, 0}
  end
  return {parts[2], parts[3], tonumber(parts[4]), tonumber(parts[5]), tonumber(parts[6]), 1}
end
local state = redis.call("HGET", KEYS[1], "state")
local count = tonumber(redis.call("HGET", KEYS[1], "count") or "0")
local entryExpiresAt = tonumber(redis.call("HGET", KEYS[1], "entryExpiresAt") or "0")
if state == "open" and now >= entryExpiresAt then
  state = "expired-unopened"
  redis.call("HSET", KEYS[1], "state", state)
  redis.call("LPUSH", KEYS[6], "transition|open|expired-unopened|" .. tostring(now))
  redis.call("LTRIM", KEYS[6], 0, 499)
  redis.call("PEXPIRE", KEYS[6], ttlMs)
end
local function remember(outcome, outState, outCount, ordinal, winner)
  redis.call("HSET", KEYS[5], idemKey, cookieHash .. "|" .. outcome .. "|" .. outState .. "|" .. tostring(outCount) .. "|" .. tostring(ordinal) .. "|" .. tostring(winner))
  redis.call("PEXPIRE", KEYS[5], ttlMs)
  return {outcome, outState, outCount, ordinal, winner, 0}
end
if state == "expired-unopened" then return remember("closed-expired", state, count, 0, 0) end
if state ~= "open" then return remember("closed-opened", state, count, 0, 0) end
local attempts = redis.call("HINCRBY", KEYS[4], ipHash, 1)
redis.call("PEXPIRE", KEYS[4], ttlMs)
if attempts > ipAttemptLimit then return {"rate-limited-ip", state, count, 0, 0, 0} end
if redis.call("SISMEMBER", KEYS[2], cookieHash) == 1 then return remember("duplicate-cookie", state, count, 0, 0) end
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
  redis.call("HSET", KEYS[1], "claimDeadline", now + claimWindowMs, "winnerCookieHash", cookieHash, "claimTokenHash", claimTokenHash)
end
redis.call("LPUSH", KEYS[6], "entry|" .. tostring(ordinal) .. "|" .. cookieHash .. "|" .. ipHash .. "|" .. tostring(now) .. "|" .. tostring(winner))
redis.call("LTRIM", KEYS[6], 0, 499)
redis.call("PEXPIRE", KEYS[6], ttlMs)
return remember(winner == 1 and "winner" or "counted", nextState, ordinal, ordinal, winner)
`;

export const GIVEAWAY_TRANSITION_LUA = `
local state = redis.call("HGET", KEYS[1], "state")
if not state then return {} end
local allowed = false
for from in string.gmatch(ARGV[1], "[^,]+") do if from == state then allowed = true end end
if not allowed then return {} end
redis.call("HSET", KEYS[1], "state", ARGV[2])
if #ARGV > 2 then redis.call("HSET", KEYS[1], unpack(ARGV, 3)) end
return redis.call("HGETALL", KEYS[1])
`;

export const GIVEAWAY_CLAIM_LOCK_LUA = `
local now = tonumber(ARGV[1])
local cookieHash = ARGV[2]
local claimTokenHash = ARGV[3]
local address = ARGV[4]
local ttlMs = tonumber(ARGV[5])
local state = redis.call("HGET", KEYS[1], "state")
if not state then return {"not-found"} end
local claimDeadline = tonumber(redis.call("HGET", KEYS[1], "claimDeadline") or "0")
if state == "opened" and claimDeadline > 0 and now >= claimDeadline then
  redis.call("HSET", KEYS[1], "state", "unclaimed")
  redis.call("LPUSH", KEYS[2], "transition|opened|unclaimed|" .. tostring(now))
  redis.call("LTRIM", KEYS[2], 0, 499)
  redis.call("PEXPIRE", KEYS[2], ttlMs)
  return {"closed", unpack(redis.call("HGETALL", KEYS[1]))}
end
local winnerCookie = redis.call("HGET", KEYS[1], "winnerCookieHash") or ""
local winnerToken = redis.call("HGET", KEYS[1], "claimTokenHash") or ""
local matches = winnerCookie == cookieHash and winnerToken == claimTokenHash and winnerCookie ~= ""
if state == "claimed" then
  if matches then return {"already-claimed", unpack(redis.call("HGETALL", KEYS[1]))} end
  return {"not-winner"}
end
if state == "revealed" then
  if not matches then return {"not-winner"} end
  local payoutSig = redis.call("HGET", KEYS[1], "payoutSig") or ""
  local payoutAddress = redis.call("HGET", KEYS[1], "payoutAddress") or ""
  if payoutSig == "" then
    redis.call("HSET", KEYS[1], "payoutAddress", address)
  elseif payoutAddress ~= address then
    return {"closed", unpack(redis.call("HGETALL", KEYS[1]))}
  end
  return {"paying", unpack(redis.call("HGETALL", KEYS[1]))}
end
if state ~= "opened" then return {"closed", unpack(redis.call("HGETALL", KEYS[1]))} end
if not matches then return {"not-winner"} end
redis.call("HSET", KEYS[1], "state", "revealed", "payoutAddress", address)
redis.call("LPUSH", KEYS[2], "claim-lock|" .. cookieHash .. "|" .. tostring(now))
redis.call("LTRIM", KEYS[2], 0, 499)
redis.call("PEXPIRE", KEYS[2], ttlMs)
return {"locked", unpack(redis.call("HGETALL", KEYS[1]))}
`;

export const GIVEAWAY_ROTATE_LUA = `
local now = tonumber(ARGV[1])
local cookieHash = ARGV[2]
local newHash = ARGV[3]
local maxRotations = tonumber(ARGV[4])
local newCookieHash = ARGV[5]
local rotateState = redis.call("HGET", KEYS[1], "state")
if rotateState ~= "opened" and rotateState ~= "revealed" then return 0 end
local claimDeadline = tonumber(redis.call("HGET", KEYS[1], "claimDeadline") or "0")
if rotateState == "opened" and claimDeadline > 0 and now >= claimDeadline then return 0 end
if (redis.call("HGET", KEYS[1], "winnerCookieHash") or "") ~= cookieHash then return 0 end
local rotations = tonumber(redis.call("HGET", KEYS[1], "claimRotations") or "0")
if rotations >= maxRotations then return 0 end
if newCookieHash ~= nil and newCookieHash ~= "" then
  redis.call("HSET", KEYS[1], "claimTokenHash", newHash, "winnerCookieHash", newCookieHash, "claimRotations", rotations + 1)
else
  redis.call("HSET", KEYS[1], "claimTokenHash", newHash, "claimRotations", rotations + 1)
end
return 1
`;

export const GIVEAWAY_RECORD_SIG_LUA = `
if redis.call("HGET", KEYS[1], "state") ~= "revealed" then return 0 end
local existing = redis.call("HGET", KEYS[1], "payoutSig") or ""
if existing ~= "" then return 0 end
redis.call("HSET", KEYS[1], "payoutSig", ARGV[1], "payoutLastValidBlockHeight", ARGV[2], "payoutLamports", ARGV[3])
return 1
`;

export const GIVEAWAY_CLEAR_SIG_LUA = `
if redis.call("HGET", KEYS[1], "state") ~= "revealed" then return 0 end
if (redis.call("HGET", KEYS[1], "payoutSig") or "") ~= ARGV[1] then return 0 end
redis.call("HSET", KEYS[1], "payoutSig", "", "payoutLastValidBlockHeight", "", "payoutLamports", "")
return 1
`;

type RedisEvalClient = {
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
  hget: (key: string, field: string) => Promise<unknown>;
  hgetall: (key: string) => Promise<unknown>;
  set: (key: string, value: string, opts: { nx: boolean; ex: number }) => Promise<unknown>;
  get: (key: string) => Promise<unknown>;
  lpush: (key: string, value: string) => Promise<unknown>;
  ltrim: (key: string, start: number, stop: number) => Promise<unknown>;
  pexpire: (key: string, ms: number) => Promise<unknown>;
};

async function withTimeout<T>(work: Promise<T>, ms = REDIS_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("giveaway redis timeout")), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void work.catch(() => {});
  }
}

export class RedisGiveawayStore implements GiveawayStore {
  private readonly redis: RedisEvalClient;
  constructor(redis: RedisEvalClient) {
    this.redis = redis;
  }
  private eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown> {
    return withTimeout(this.redis.eval(script, keys, args));
  }
  async reserve(id: string, prizeLamports: number, intent?: { ipHash: string; now: number; intentExpiresAt: number }): Promise<string> {
    const result = await reserveGiveawayCustody(
      (script, keys, args) => this.eval(script, keys, args),
      id,
      BigInt(prizeLamports),
      GIVEAWAY_MAINNET_CONCURRENT,
      intent,
    );
    return result.outcome;
  }
  async release(id: string): Promise<void> {
    await releaseGiveawayCustody((script, keys, args) => this.eval(script, keys, args), id);
  }
  async reservedIds(): Promise<string[]> {
    const raw = await this.eval("return redis.call('HKEYS', KEYS[1])", [GIVEAWAY_DROPS_KEY], []);
    return Array.isArray(raw) ? raw.map(String).filter(isGiveawayDropId) : [];
  }
  async create(record: GiveawayMainnetInternal): Promise<boolean> {
    const raw = await this.eval(GIVEAWAY_CREATE_LUA, [gkeys(record.id).state], [RECORD_TTL_MS, ...recordToFields(record)]);
    return Number(raw) === 1;
  }
  async deleteRecord(id: string): Promise<void> {
    await this.eval("return redis.call('DEL', KEYS[1])", [gkeys(id).state], []);
  }
  async get(id: string): Promise<GiveawayMainnetInternal | null> {
    const raw = await this.eval("return redis.call('HGETALL', KEYS[1])", [gkeys(id).state], []);
    return parseRecord(raw);
  }
  async replay(id: string, key: string, cookieHash: string): Promise<GiveawayEnterResult | null> {
    const raw = await withTimeout(this.redis.hget(gkeys(id).idem, key));
    if (typeof raw !== "string" || !raw) return null;
    const [storedCookie, outcome, state, count, ordinal, winner] = raw.split("|");
    if (storedCookie !== cookieHash) {
      return { outcome: "idempotency-conflict", state: "open", count: Number(count ?? 0), ordinal: null, winner: false, replay: false };
    }
    const ordinalNumber = Number(ordinal ?? 0);
    return {
      outcome: outcome as GiveawayEnterResult["outcome"],
      state: state as GiveawayMainnetState,
      count: Number(count ?? 0),
      ordinal: ordinalNumber > 0 ? ordinalNumber : null,
      winner: winner === "1",
      replay: true,
    };
  }
  async enter(args: Parameters<GiveawayStore["enter"]>[0]): Promise<GiveawayEnterResult> {
    const k = gkeys(args.id);
    const raw = await this.eval(
      GIVEAWAY_ENTER_LUA,
      [k.state, k.cookie, k.ipCount, k.ipAttempts, k.idem, k.audit],
      [
        args.now, args.cookieHash, args.ipHash, args.idempotencyKey, GIVEAWAY_CLAIM_WINDOW_MS,
        GIVEAWAY_MAINNET_ENTRY_CAP, GIVEAWAY_IP_COUNTED_LIMIT, GIVEAWAY_IP_ATTEMPT_LIMIT,
        RECORD_TTL_MS, args.claimTokenHash ?? "",
      ],
    );
    const row = Array.isArray(raw) ? raw : [];
    const ordinal = Number(row[3] ?? 0);
    return {
      outcome: String(row[0] ?? "not-found") as GiveawayEnterResult["outcome"],
      state: String(row[1] ?? "not-found") as GiveawayEnterResult["state"],
      count: Number(row[2] ?? 0),
      ordinal: ordinal > 0 ? ordinal : null,
      winner: Number(row[4] ?? 0) === 1,
      replay: Number(row[5] ?? 0) === 1,
    };
  }
  async transition(
    id: string,
    from: GiveawayMainnetState[],
    to: GiveawayMainnetState,
    patch: Partial<GiveawayMainnetInternal>,
  ): Promise<GiveawayMainnetInternal | null> {
    const fields: (string | number)[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (!(RECORD_FIELDS as readonly string[]).includes(key) || key === "id" || key === "state") continue;
      fields.push(key, value === null || value === undefined ? "" : (value as string | number));
    }
    const raw = await this.eval(GIVEAWAY_TRANSITION_LUA, [gkeys(id).state], [from.join(","), to, ...fields]);
    return parseRecord(raw);
  }
  async claimFundingSig(signature: string, id: string): Promise<boolean> {
    const key = `giveaway:mainnet:funding-sig:${hash(signature)}`;
    const set = await withTimeout(this.redis.set(key, id, { nx: true, ex: Math.floor(RECORD_TTL_MS / 1000) }));
    if (set) return true;
    const existing = await withTimeout(this.redis.get(key));
    return existing === id;
  }
  async claimLock(args: Parameters<GiveawayStore["claimLock"]>[0]): Promise<GiveawayClaimLockResult> {
    const k = gkeys(args.id);
    const raw = await this.eval(GIVEAWAY_CLAIM_LOCK_LUA, [k.state, k.audit], [
      args.now, args.cookieHash, args.claimTokenHash, args.address, RECORD_TTL_MS,
    ]);
    const row = Array.isArray(raw) ? raw : [];
    return {
      outcome: String(row[0] ?? "not-found") as GiveawayClaimLockResult["outcome"],
      record: parseRecord(row.slice(1)),
    };
  }
  async rotateClaimToken(id: string, now: number, cookieHash: string, newHash: string, newCookieHash?: string): Promise<boolean> {
    const raw = await this.eval(GIVEAWAY_ROTATE_LUA, [gkeys(id).state], [now, cookieHash, newHash, MAX_CLAIM_ROTATIONS, newCookieHash ?? ""]);
    return Number(raw) === 1;
  }
  async recordPayoutSig(id: string, signature: string, lastValidBlockHeight: number, payoutLamports: number): Promise<boolean> {
    const raw = await this.eval(GIVEAWAY_RECORD_SIG_LUA, [gkeys(id).state], [signature, lastValidBlockHeight, payoutLamports]);
    return Number(raw) === 1;
  }
  async clearPayoutSig(id: string, expectedSig: string): Promise<boolean> {
    const raw = await this.eval(GIVEAWAY_CLEAR_SIG_LUA, [gkeys(id).state], [expectedSig]);
    return Number(raw) === 1;
  }
  async audit(id: string, event: string): Promise<void> {
    const k = gkeys(id);
    await withTimeout(this.redis.lpush(k.audit, event));
    await withTimeout(this.redis.ltrim(k.audit, 0, 499));
    await withTimeout(this.redis.pexpire(k.audit, RECORD_TTL_MS));
  }
}

function storeFor(deps: GiveawayMainnetDeps): GiveawayStore | null {
  if (deps.store !== undefined) return deps.store;
  const creds = redisCredentials(deps.env ?? process.env);
  if (!creds) return null;
  try {
    return new RedisGiveawayStore(new Redis({ url: creds.url, token: creds.token }) as unknown as RedisEvalClient);
  } catch {
    return null;
  }
}

export type GiveawayMainnetDeps = {
  env?: NodeJS.Dict<string> | NodeJS.ProcessEnv;
  now?: number;
  store?: GiveawayStore | null;
  verifier?: GiveawayVerifier;
  rateStore?: RateStore;
  rpc?: GiveawayRpc;
  priceCents?: () => Promise<bigint | null>;
  randomBytes?: (n: number) => Uint8Array;
  randomWinningEntry?: () => number;
  sleep?: (ms: number) => Promise<void>;
  request?: Request | null;
  setCookieHeader?: (value: string) => void;
};

const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };
function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
}
const notFound = () => json({ error: "not-found" }, 404);
const unavailable = () => json({ error: "giveaway-unavailable" }, 503);

function hostnameOf(request: Request): string | null {
  try {
    return new URL(request.url).hostname;
  } catch {
    return null;
  }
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

async function guardRate(deps: GiveawayMainnetDeps, now: number, surface: string, id: string, ip: string): Promise<Response | null> {
  const limits: Record<string, { ip: number; global: number }> = {
    status: { ip: 60, global: 600 },
    intent: { ip: 5, global: 30 },
    fund: { ip: 20, global: 120 },
    counter: { ip: 60, global: 600 },
    entry: { ip: 30, global: 300 },
    claim: { ip: 20, global: 120 },
  };
  const limit = limits[surface] ?? limits.counter;
  const rate = await (deps.rateStore ?? getRateStore()).consume(now, [
    { key: `giveaway:rate:${surface}:ip:${hash(ip)}`, limit: limit.ip, windowMs: 60_000 },
    { key: `giveaway:rate:${surface}:global:${id}`, limit: limit.global, windowMs: 60_000 },
  ]);
  if (rate.ok) return null;
  return rate.failedKey === "redis-unavailable" ? unavailable() : json({ error: "rate-limited" }, 429);
}

function cookieValue(request: Request): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === GIVEAWAY_COOKIE) {
      const value = rest.join("=");
      return /^[A-Za-z0-9_-]{32,64}$/.test(value) ? value : null;
    }
  }
  return null;
}

function setCookie(request: Request, value: string): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${GIVEAWAY_COOKIE}=${value}; Path=/; Max-Age=${COOKIE_TTL_SEC}; HttpOnly; SameSite=Lax${secure}`;
}


/** Clock-skew allowance for a funding blockTime vs the intent deadline. */
const FUNDING_BLOCKTIME_SKEW_MS = 30_000;

function fundingBlockTimeMs(txResult: unknown): number | null {
  const blockTime = (txResult as { blockTime?: unknown } | null)?.blockTime;
  return typeof blockTime === "number" && Number.isFinite(blockTime) && blockTime > 0
    ? blockTime * 1000
    : null;
}

/** CSPRNG uint32 source for spot draws (deps override is test-only). */
function spotDrawSource(deps: GiveawayMainnetDeps): () => number {
  const bytes = deps.randomBytes ?? randomBytes;
  return () => Buffer.from(bytes(4)).readUInt32BE(0);
}

/**
 * Draw a sealed spot under one rules version. The injected override
 * (tests) must land inside that version's range or sealing fails
 * closed — a spot is never guessed or clamped.
 */
function drawSpot(deps: GiveawayMainnetDeps, version: GiveawayRulesVersion): number | null {
  if (deps.randomWinningEntry) {
    const spot = deps.randomWinningEntry();
    return isGiveawaySpot(version, spot) ? spot : null;
  }
  try {
    return version === GIVEAWAY_RULES_VERSION_WEIGHTED
      ? drawWeightedSpot(spotDrawSource(deps))
      : drawGiveawaySpot(version, spotDrawSource(deps));
  } catch {
    return null;
  }
}

function txSignature(result: unknown): string | null {
  const tx = (result as { transaction?: { signatures?: unknown } } | null)?.transaction;
  const sigs = tx?.signatures;
  return Array.isArray(sigs) && typeof sigs[0] === "string" ? sigs[0] : null;
}

/**
 * L28: remember a pending funding signature only after the confirmed
 * transaction is verified exact (sender, envelope, lamports, signature,
 * in-window block time). An unverified/publicly submitted signature is
 * never stored, so it cannot poison recovery. A previously verified
 * pending sig is first-write and is not replaced by another exact tx.
 */
async function noteVerifiedPendingFunding(
  deps: GiveawayMainnetDeps,
  store: GiveawayStore,
  record: GiveawayMainnetInternal,
  signature: string,
): Promise<boolean> {
  if (record.pendingFundingSig === signature) return true;
  const rpc = deps.rpc ?? defaultRpc();
  if (!rpc.getTransactionConfirmed) return false;
  const totals = giveawaySenderTotals(BigInt(record.prizeLamports));
  const exactConfirmed = async (sig: string): Promise<boolean> => {
    let txResult: unknown;
    try {
      txResult = await rpc.getTransactionConfirmed!(sig);
    } catch {
      return false;
    }
    if (!txResult || txSignature(txResult) !== sig) return false;
    if (!verifyGiveawayFundingTx(txResult, {
      sender: record.sender,
      envelope: record.envelope,
      lamports: Number(totals.transferLamports),
    })) return false;
    const landedAt = fundingBlockTimeMs(txResult);
    return landedAt !== null && landedAt <= record.intentExpiresAt + FUNDING_BLOCKTIME_SKEW_MS;
  };
  if (record.pendingFundingSig && await exactConfirmed(record.pendingFundingSig)) return false;
  if (!(await exactConfirmed(signature))) return false;
  const moved = await store.transition(record.id, [record.state], record.state, {
    pendingFundingSig: signature,
  }).catch(() => null);
  return Boolean(moved);
}

/**
 * Funded-but-unopened rescue: the exact transfer landed inside the intent
 * window but finalized verification outran the client poll (or the page
 * closed), so entries never opened. Opens the same drop after exact
 * verification. If the drop already settled to expired-unopened its spot
 * and salt were revealed in the public snapshot, so the secret spot is
 * rotated and re-committed before entry 1. A transfer that landed after
 * the intent deadline is never rescued here — held-loud stands.
 * Returns "opened" | "not-finalized" | "refused".
 */
async function rescueOpenFunded(
  deps: GiveawayMainnetDeps,
  store: GiveawayStore,
  record: GiveawayMainnetInternal,
  signature: string,
  now: number,
): Promise<"opened" | "not-finalized" | "refused"> {
  if (record.count !== 0 || record.fundingSig) return "refused";
  if (record.state !== "awaiting-funding" && record.state !== "expired-unopened") return "refused";
  const rpc = deps.rpc ?? defaultRpc();
  let txResult: unknown;
  try {
    txResult = await rpc.getTransaction(signature);
  } catch {
    return "not-finalized";
  }
  if (!txResult) {
    await noteVerifiedPendingFunding(deps, store, record, signature).catch(() => false);
    return "not-finalized";
  }
  const totals = giveawaySenderTotals(BigInt(record.prizeLamports));
  const verified = verifyGiveawayFundingTx(txResult, {
    sender: record.sender,
    envelope: record.envelope,
    lamports: Number(totals.transferLamports),
  });
  if (!verified || txSignature(txResult) !== signature) return "refused";
  const landedAt = fundingBlockTimeMs(txResult);
  if (landedAt === null || landedAt > record.intentExpiresAt + FUNDING_BLOCKTIME_SKEW_MS) return "refused";
  if (!(await store.claimFundingSig(signature, record.id))) return "refused";
  const patch: Partial<GiveawayMainnetInternal> = {
    fundingSig: signature,
    pendingFundingSig: signature,
    entryExpiresAt: now + GIVEAWAY_ENTRY_WINDOW_MS,
  };
  if (record.state === "expired-unopened") {
    const bytes = deps.randomBytes ?? randomBytes;
    const salt = Buffer.from(bytes(24)).toString("base64url");
    // Redraw under the envelope's own rules version: a legacy drop stays
    // legacy 30-50, a weighted drop stays weighted. Never an upgrade,
    // and never the exact spot the public snapshot already revealed.
    const version = giveawayRulesVersionOrLegacy(record.rulesVersion);
    let winningEntry = drawSpot(deps, version);
    for (let attempt = 0; winningEntry === record.winningEntry && attempt < 64; attempt++) {
      winningEntry = drawGiveawaySpot(version, spotDrawSource(deps));
    }
    if (winningEntry === null) return "refused";
    if (winningEntry === record.winningEntry) {
      const range = giveawaySpotRange(version);
      const span = range.max - range.min + 1;
      winningEntry = range.min + ((winningEntry - range.min + 1) % span);
    }
    patch.salt = salt;
    patch.winningEntry = winningEntry;
    patch.rulesVersion = version;
    patch.commitment = dropTestCommitment(record.id, winningEntry, salt, record.rulesHash);
  }
  const moved = await store.transition(record.id, [record.state], "open", patch);
  if (!moved) {
    const current = await store.get(record.id);
    return current?.fundingSig === signature ? "opened" : "refused";
  }
  await store.audit(record.id, `rescue-opened|${signature}|${now}`).catch(() => {});
  return "opened";
}

/**
 * Lazy time transitions with money honesty: an unpaid intent releases
 * its reserve only after the envelope is proven empty on-chain; a
 * funded-but-late envelope becomes held-loud and keeps its reserve.
 * Entry/claim expiry transitions to held states, never releasing.
 */
async function settleTimeTransitions(
  deps: GiveawayMainnetDeps,
  store: GiveawayStore,
  record: GiveawayMainnetInternal,
  now: number,
): Promise<GiveawayMainnetInternal> {
  const rpc = deps.rpc ?? defaultRpc();
  if (record.state === "funding-expired") {
    // Only reached via empty-envelope proof or undisclosed-intent
    // cleanup, so any reserve still held is stranded: release it.
    // (Ambiguous cleanup transitions land here and heal on sweep.)
    await store.release(record.id).catch(() => {});
    return record;
  }
  if (record.state === "awaiting-funding" && now >= record.intentExpiresAt) {
    if (record.pendingFundingSig) {
      const rescue = await rescueOpenFunded(deps, store, record, record.pendingFundingSig, now);
      if (rescue === "opened") return (await store.get(record.id)) ?? record;
      // Bounded retry: a poisoned/dropped pending signature must not squat
      // the concurrent reserve forever. Past the grace window, fall
      // through to the balance settle; a genuinely funded drop still
      // rescues via fund with rotation.
      if (rescue === "not-finalized" && now < record.intentExpiresAt + 30 * 60_000) return record;
    }
    let balance: number;
    try {
      balance = await rpc.getBalance(record.envelope);
    } catch {
      return record; // fail closed: retry on next read, reserve kept
    }
    if (balance === 0) {
      const moved = await store.transition(record.id, ["awaiting-funding"], "funding-expired", {});
      if (moved) {
        await store.release(record.id);
        await store.audit(record.id, `funding-expired|${now}`).catch(() => {});
        return moved;
      }
    } else {
      const moved = await store.transition(record.id, ["awaiting-funding"], "expired-unopened", {});
      if (moved) {
        await store.audit(record.id, `held-funded-late|${balance}|${now}`).catch(() => {});
        return moved;
      }
    }
    return (await store.get(record.id)) ?? record;
  }
  if (record.state === "open" && now >= record.entryExpiresAt) {
    const moved = await store.transition(record.id, ["open"], "expired-unopened", {});
    if (moved) await store.audit(record.id, `held-expired-unopened|${now}`).catch(() => {});
    return moved ?? record;
  }
  if (record.state === "opened" && record.claimDeadline !== null && now >= record.claimDeadline) {
    const moved = await store.transition(record.id, ["opened"], "unclaimed", {});
    if (moved) await store.audit(record.id, `held-unclaimed|${now}`).catch(() => {});
    return moved ?? record;
  }
  return record;
}

export async function handleGiveawayStatus(request: Request, deps: GiveawayMainnetDeps = {}): Promise<Response> {
  const config = giveawayMainnetConfig(deps.env ?? process.env, hostnameOf(request));
  const store = config ? storeFor(deps) : null;
  return json({ enabled: Boolean(config && store), paused: Boolean(config?.paused && store), siteKey: config && store ? config.siteKey : null });
}

/**
 * Refused/ambiguous intent cleanup: only if the record is still
 * awaiting-funding (never disclosed, never fundable) expire it, release
 * any reserve it may hold, and delete the record so refused intents do
 * not accumulate. If the transition fails, leave it awaiting-funding:
 * the settle path heals it after expiry with an empty-envelope proof.
 */
async function expireUndisclosedIntent(store: GiveawayStore, id: string): Promise<void> {
  const moved = await store.transition(id, ["awaiting-funding"], "funding-expired", {}).catch(() => null);
  if (!moved) {
    // Ambiguous transition: it may have landed while the response timed
    // out. Re-read; only a still-awaiting-funding record is left for the
    // settle heal, anything else releases/deletes now.
    const current = await store.get(id).catch(() => undefined);
    if (current === undefined) return;
    if (current !== null && current.state !== "funding-expired") return;
  }
  await store.release(id).catch(() => {});
  await store.deleteRecord(id).catch(() => {});
}

export async function handleGiveawayIntent(request: Request, deps: GiveawayMainnetDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const config = giveawayMainnetConfig(env, hostnameOf(request));
  if (!config) return notFound();
  if (!firstParty(request)) return json({ error: "forbidden" }, 403);
  const now = deps.now ?? Date.now();
  // M10/M11: on a deployed platform the per-IP reserve is only as real
  // as the trusted edge header; without it, fail closed.
  if (trustedIpOnly(deps.env ?? process.env) && !trustedClientIp(request)) {
    return json({ error: "ip-untrusted" }, 403);
  }
  const denied = await guardRate(deps, now, "intent", "intent", clientIp(request));
  if (denied) return denied;
  if (config.paused) return json({ error: "paused" }, 503);
  const store = storeFor(deps);
  if (!store) return unavailable();
  const body = await readJson(request);
  const sender = body?.sender;
  const prizeSol = body?.prizeSol;
  if (!isSolanaAddress(sender) || typeof prizeSol !== "string") return json({ error: "invalid-request" }, 400);
  const prizeLamports = parseGiveawayPrizeSol(prizeSol);
  if (prizeLamports === null) return json({ error: "invalid-prize" }, 400);
  // No seal Turnstile: the challenge script cannot load inside the wallet
  // document CSP, and widening wallet-origin CSP for a third-party script
  // beside keys is worse (M10 narrowed on this point). Intent alone moves
  // no money — only the sender's exact signed transfer opens entries.
  // Spam bound: first-party + trusted-IP fail-closed + rate limits +
  // one live unfunded reserve per IP + 10m TTL + Lua expired sweep.
  const priceCents = await (deps.priceCents ?? defaultPriceCents)();
  if (priceCents === null) return unavailable();
  const decision = decideGiveawaySeal({
    prizeLamports,
    solUsdCents: priceCents,
    aggregateLiveLamports: 0n,
    concurrentDrops: 0,
  });
  if (!decision.ok) return json({ error: decision.reason }, 400);

  const bytes = deps.randomBytes ?? randomBytes;
  const id = Buffer.from(bytes(24)).toString("base64url");
  const salt = Buffer.from(bytes(24)).toString("base64url");
  const ipSalt = Buffer.from(bytes(24)).toString("base64url");
  const seed = Buffer.from(bytes(32));
  const envelopeKeypair = Keypair.fromSeed(new Uint8Array(seed));
  const envelopeCipher = sealGiveawaySecret(id, seed.toString("base64url"), env);
  seed.fill(0);
  if (!envelopeCipher) return unavailable();
  // New seals are weighted v2 (Joe Option 2); existing envelopes keep
  // their sealed version. Commitment binds version+odds via rulesHash.
  const winningEntry = drawSpot(deps, GIVEAWAY_RULES_VERSION_WEIGHTED);
  if (winningEntry === null) return unavailable();
  const rulesHash = mainnetRulesHash(GIVEAWAY_RULES_VERSION_WEIGHTED);
  const record: GiveawayMainnetInternal = {
    id,
    state: "awaiting-funding",
    sender,
    envelope: envelopeKeypair.publicKey.toBase58(),
    prizeLamports: Number(prizeLamports),
    count: 0,
    winningEntry,
    salt,
    ipSalt,
    commitment: dropTestCommitment(id, winningEntry, salt, rulesHash),
    rulesHash,
    rulesVersion: GIVEAWAY_RULES_VERSION_WEIGHTED,
    createdAt: now,
    intentExpiresAt: now + GIVEAWAY_INTENT_TTL_MS,
    entryExpiresAt: now + GIVEAWAY_INTENT_TTL_MS + GIVEAWAY_ENTRY_WINDOW_MS,
    claimDeadline: null,
    fundingSig: null,
    pendingFundingSig: null,
    payoutSig: null,
    payoutAddress: null,
    payoutLamports: null,
    payoutLastValidBlockHeight: null,
    winnerCookieHash: null,
    claimTokenHash: null,
    claimRotations: 0,
    envelopeCipher: JSON.stringify(envelopeCipher),
  };
  // Create the record BEFORE reserving: a concurrent intent's squat
  // sweep must never see this drop as an orphan reserve and release it
  // (that let 3 records hold 2 reserves, aggregate undercounted). The
  // id/envelope are disclosed only after the reserve is held; a refused
  // reserve expires the undisclosed record.
  try {
    if (!(await store.create(record))) {
      return json({ error: "duplicate" }, 409);
    }
    const intentReserve = { ipHash: hash(`giveaway-intent-ip-v1|${clientIp(request)}`), now, intentExpiresAt: record.intentExpiresAt };
    let reserved = await store.reserve(id, record.prizeLamports, intentReserve);
    if (reserved === "too-many-drops" || reserved === "aggregate-cap") {
      // Squat sweep: settle every reserved drop (expired unpaid releases
      // only after envelope proven empty; a true orphan reserve with no
      // record was never returned to a sender, so it cannot have been
      // funded), then retry once. A read ERROR is not an orphan: never
      // release on a failed get. A live/held drop keeps its reserve.
      for (const reservedId of await store.reservedIds().catch(() => [] as string[])) {
        if (reservedId === id) continue;
        let existing: GiveawayMainnetInternal | null;
        try {
          existing = await store.get(reservedId);
        } catch {
          continue;
        }
        if (!existing) {
          await store.release(reservedId).catch(() => {});
        } else {
          await settleTimeTransitions(deps, store, existing, now).catch(() => existing);
        }
      }
      reserved = await store.reserve(id, record.prizeLamports, intentReserve);
    }
    if (reserved !== "reserved") {
      await expireUndisclosedIntent(store, id);
      return json({ error: reserved }, reserved === "invalid" ? 400 : 409);
    }
    await store.audit(id, `intent|${record.prizeLamports}|${now}`).catch(() => {});
  } catch {
    // Ambiguous reserve: the Lua may have landed while the client timed
    // out. The id/envelope were never disclosed, so the envelope cannot
    // have been sender-funded: expire, release (idempotent) and delete,
    // or one transient timeout strands a cap slot forever.
    await expireUndisclosedIntent(store, id);
    return unavailable();
  }
  const totals = giveawaySenderTotals(prizeLamports);
  return json(
    {
      ok: true,
      id,
      envelope: record.envelope,
      prizeLamports: Number(totals.prizeLamports),
      reserveLamports: Number(totals.reserveLamports),
      transferLamports: Number(totals.transferLamports),
      feeLamports: 0,
      commitment: record.commitment,
      rulesHash,
      rulesVersion: record.rulesVersion,
      intentExpiresAt: record.intentExpiresAt,
      entryUrl: `${config.linkOrigin}/giveaway/${id}`,
    },
    201,
  );
}

export async function handleGiveawayFund(request: Request, id: string, deps: GiveawayMainnetDeps = {}): Promise<Response> {
  const config = giveawayMainnetConfig(deps.env ?? process.env, hostnameOf(request));
  if (!config || !isGiveawayDropId(id)) return notFound();
  if (!firstParty(request)) return json({ error: "forbidden" }, 403);
  const now = deps.now ?? Date.now();
  const denied = await guardRate(deps, now, "fund", id, clientIp(request));
  if (denied) return denied;
  const store = storeFor(deps);
  if (!store) return unavailable();
  const body = await readJson(request);
  const signature = body?.signature;
  if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
    return json({ error: "invalid-request" }, 400);
  }
  try {
    let record = await store.get(id);
    if (!record) return notFound();
    if (record.fundingSig === signature && record.state !== "awaiting-funding") {
      return json({ ok: true, state: record.state, entryUrl: `${config.linkOrigin}/giveaway/${id}`, replay: true });
    }
    if (record.fundingSig && record.fundingSig !== signature) return json({ error: "already-funded" }, 409);
    // L28: pendingFundingSig is written only after exact confirmed
    // on-chain verification (noteVerifiedPendingFunding / open below).
    // A public drop-id holder can no longer poison it with junk.
    // Past the intent deadline, or already held expired-unopened: only the
    // exact in-window transfer rescues the drop open; anything else keeps
    // the held-loud state. Never settle first — settle would reveal the
    // spot and force rotation where a plain open was still safe.
    if (now >= record.intentExpiresAt || record.state === "expired-unopened") {
      const rescue = await rescueOpenFunded(deps, store, record, signature, now);
      if (rescue === "opened") {
        return json({ ok: true, state: "open", entryUrl: `${config.linkOrigin}/giveaway/${id}`, rescued: true });
      }
      if (rescue === "not-finalized") return json({ error: "tx-not-confirmed" }, 409);
      record = await settleTimeTransitions(deps, store, record, now);
      return json({ error: "intent-closed", state: record.state }, 409);
    }
    record = await settleTimeTransitions(deps, store, record, now);
    if (record.state !== "awaiting-funding") return json({ error: "intent-closed", state: record.state }, 409);
    const rpc = deps.rpc ?? defaultRpc();
    let txResult: unknown;
    try {
      txResult = await rpc.getTransaction(signature);
    } catch {
      return unavailable();
    }
    if (!txResult) {
      await noteVerifiedPendingFunding(deps, store, record, signature).catch(() => false);
      return json({ error: "tx-not-confirmed" }, 409);
    }
    const totals = giveawaySenderTotals(BigInt(record.prizeLamports));
    const verified = verifyGiveawayFundingTx(txResult, {
      sender: record.sender,
      envelope: record.envelope,
      lamports: Number(totals.transferLamports),
    });
    if (!verified || txSignature(txResult) !== signature) return json({ error: "tx-mismatch" }, 400);
    if (!(await store.claimFundingSig(signature, id))) return json({ error: "signature-reused" }, 409);
    const moved = await store.transition(id, ["awaiting-funding"], "open", {
      fundingSig: signature,
      pendingFundingSig: signature,
      entryExpiresAt: now + GIVEAWAY_ENTRY_WINDOW_MS,
    });
    if (!moved) {
      const current = await store.get(id);
      if (current?.fundingSig === signature) {
        return json({ ok: true, state: current.state, entryUrl: `${config.linkOrigin}/giveaway/${id}`, replay: true });
      }
      return json({ error: "intent-closed" }, 409);
    }
    await store.audit(id, `funded|${signature}|${now}`).catch(() => {});
    return json({ ok: true, state: "open", entryUrl: `${config.linkOrigin}/giveaway/${id}` });
  } catch {
    return unavailable();
  }
}

export async function handleGiveawayCounter(request: Request, id: string, deps: GiveawayMainnetDeps = {}): Promise<Response> {
  const config = giveawayMainnetConfig(deps.env ?? process.env, hostnameOf(request));
  if (!config || !isGiveawayDropId(id)) return notFound();
  const now = deps.now ?? Date.now();
  const denied = await guardRate(deps, now, "counter", id, clientIp(request));
  if (denied) return denied;
  const store = storeFor(deps);
  if (!store) return unavailable();
  try {
    const record = await store.get(id);
    if (!record) return notFound();
    const settled = await settleTimeTransitions(deps, store, record, now);
    return json({ ok: true, snapshot: publicGiveawaySnapshot(settled, now), paused: config.paused });
  } catch {
    return unavailable();
  }
}

export async function getGiveawayPageData(
  id: string,
  deps: GiveawayMainnetDeps = {},
): Promise<{ enabled: boolean; siteKey: string | null; paused: boolean; snapshot: GiveawayMainnetSnapshot | null; error: string | null }> {
  const request = deps.request ?? null;
  const config = giveawayMainnetConfig(deps.env ?? process.env, request ? hostnameOf(request) : null);
  if (!config || !isGiveawayDropId(id)) {
    return { enabled: false, siteKey: null, paused: false, snapshot: null, error: null };
  }
  const now = deps.now ?? Date.now();
  const denied = await guardRate(deps, now, "counter", id, request ? clientIp(request) : "unknown");
  if (denied) return { enabled: true, siteKey: config.siteKey, paused: config.paused, snapshot: null, error: "rate-limited" };
  if (request && deps.setCookieHeader && !cookieValue(request)) {
    const bytes = deps.randomBytes ?? randomBytes;
    deps.setCookieHeader(setCookie(request, Buffer.from(bytes(32)).toString("base64url")));
  }
  const store = storeFor(deps);
  if (!store) return { enabled: true, siteKey: config.siteKey, paused: config.paused, snapshot: null, error: "store-unavailable" };
  try {
    const record = await store.get(id);
    if (!record) return { enabled: true, siteKey: config.siteKey, paused: config.paused, snapshot: null, error: "not-found" };
    const settled = await settleTimeTransitions(deps, store, record, now);
    return { enabled: true, siteKey: config.siteKey, paused: config.paused, snapshot: publicGiveawaySnapshot(settled, now), error: null };
  } catch {
    return { enabled: true, siteKey: config.siteKey, paused: config.paused, snapshot: null, error: "store-unavailable" };
  }
}

/**
 * Share-card lookup (banner v3 odds): public prize + sealed rules
 * version only, read straight from the envelope record. No settle, no
 * rate bucket, no cookie — a crawler fetch must not move money state
 * or burn the entry page's counter budget. Unknown/invalid/disabled
 * returns null and the route renders the neutral generic card.
 */
export async function getGiveawayOgCard(
  id: string,
  deps: GiveawayMainnetDeps = {},
  hostname: string | null = null,
): Promise<{ prizeLamports: number; rulesVersion: GiveawayRulesVersion } | null> {
  const config = giveawayMainnetConfig(deps.env ?? process.env, hostname);
  if (!config || config.paused || !isGiveawayDropId(id)) return null;
  const store = storeFor(deps);
  if (!store) return null;
  try {
    const record = await store.get(id);
    if (!record || !Number.isSafeInteger(record.prizeLamports) || record.prizeLamports <= 0) return null;
    // Prize card only while entries are actually open: an unfunded
    // intent has nothing sealed yet, and a claimed/expired drop must
    // not keep advertising a live prize. Those get the generic card.
    const now = deps.now ?? Date.now();
    if (record.state !== "open" || !Number.isFinite(record.entryExpiresAt) || now >= record.entryExpiresAt) return null;
    return {
      prizeLamports: record.prizeLamports,
      rulesVersion: giveawayRulesVersionOrLegacy(record.rulesVersion),
    };
  } catch {
    return null;
  }
}

/** Payout exactly once: sig recorded before broadcast, resume verifies before rebuild. */
async function runPayout(
  deps: GiveawayMainnetDeps,
  store: GiveawayStore,
  record: GiveawayMainnetInternal,
  now: number,
  seedB64: string | null,
): Promise<{ outcome: "claimed" | "paying" | "held"; payoutSig: string | null }> {
  const rpc = deps.rpc ?? defaultRpc();
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let current = record;

  const finishClaimed = async (sig: string) => {
    const moved = await store.transition(current.id, ["revealed"], "claimed", { payoutSig: sig });
    if (moved) {
      await store.release(current.id).catch(() => {});
      await store.audit(current.id, `claimed|${sig}|${now}`).catch(() => {});
      current = moved;
    }
    return { outcome: "claimed" as const, payoutSig: sig };
  };

  if (current.payoutSig) {
    const status = await rpc.signatureStatus(current.payoutSig).catch(() => null);
    if (status && !status.err && status.confirmationStatus === "finalized") {
      const txResult = await rpc.getTransaction(current.payoutSig).catch(() => null);
      const verified = verifyGiveawayPayoutTx(txResult, {
        envelope: current.envelope,
        destination: current.payoutAddress ?? "",
        lamports: current.payoutLamports ?? current.prizeLamports,
      });
      if (!verified) return { outcome: "held", payoutSig: current.payoutSig };
      return finishClaimed(current.payoutSig);
    }
    if (status?.err) {
      const expected = current.payoutSig;
      if (!(await store.clearPayoutSig(current.id, expected))) {
        const fresh = await store.get(current.id).catch(() => null);
        return { outcome: "paying", payoutSig: fresh?.payoutSig ?? expected };
      }
      current = { ...current, payoutSig: null, payoutLastValidBlockHeight: null, payoutLamports: null };
    } else {
      const height = await rpc.getBlockHeight().catch(() => null);
      if (height === null || current.payoutLastValidBlockHeight === null || height <= current.payoutLastValidBlockHeight) {
        return { outcome: "paying", payoutSig: current.payoutSig };
      }
      const expected = current.payoutSig;
      if (!(await store.clearPayoutSig(current.id, expected))) {
        const fresh = await store.get(current.id).catch(() => null);
        return { outcome: "paying", payoutSig: fresh?.payoutSig ?? expected };
      }
      current = { ...current, payoutSig: null, payoutLastValidBlockHeight: null, payoutLamports: null };
    }
  }

  // No live payout signature: the envelope must still hold prize+reserve.
  const balance = await rpc.getBalance(current.envelope).catch(() => null);
  const needed = current.prizeLamports + Number(GIVEAWAY_PAYOUT_FEE_LAMPORTS);
  if (balance === null) return { outcome: "paying", payoutSig: null };
  if (balance < needed) {
    await store.audit(current.id, `held-payout-balance|${balance}|${now}`).catch(() => {});
    return { outcome: "held", payoutSig: null };
  }
  if (!seedB64) return { outcome: "held", payoutSig: null };
  const seed = Buffer.from(seedB64, "base64url");
  if (seed.length !== 32) return { outcome: "held", payoutSig: null };
  const keypair = Keypair.fromSeed(new Uint8Array(seed));
  seed.fill(0);
  if (keypair.publicKey.toBase58() !== current.envelope || !current.payoutAddress) {
    return { outcome: "held", payoutSig: null };
  }
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();
  // L27: pay the exact prize. Third-party top-ups above prize+fee
  // reserve are never swept to the winner past the caps; they stay in
  // the envelope. (With no top-up, prize + 8,000 fee drains to zero.)
  const payoutLamports = current.prizeLamports;
  const tx = new Transaction({ feePayer: keypair.publicKey, blockhash, lastValidBlockHeight });
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: GIVEAWAY_PAYOUT_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: GIVEAWAY_PAYOUT_CU_PRICE_MICRO }),
    SystemProgram.transfer({
      fromPubkey: keypair.publicKey,
      toPubkey: new PublicKey(current.payoutAddress),
      lamports: payoutLamports,
    }),
  );
  tx.sign(keypair);
  const raw = tx.serialize();
  // Record the exact base58 signature before broadcast, so a lost
  // response can resume by checking this signature, never by resending.
  const sigBase58 = base58Encode(tx.signature ?? new Uint8Array());
  if (!(await store.recordPayoutSig(current.id, sigBase58, lastValidBlockHeight, payoutLamports))) {
    const fresh = await store.get(current.id).catch(() => null);
    return { outcome: "paying", payoutSig: fresh?.payoutSig ?? sigBase58 };
  }
  current = { ...current, payoutSig: sigBase58, payoutLastValidBlockHeight: lastValidBlockHeight, payoutLamports };
  await store.audit(current.id, `payout-sig|${sigBase58}|${now}`).catch(() => {});
  try {
    await rpc.sendRawTransaction(Buffer.from(raw).toString("base64"));
  } catch {
    // Broadcast outcome unknown: the recorded sig decides on resume.
    return { outcome: "paying", payoutSig: sigBase58 };
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    const status = await rpc.signatureStatus(sigBase58).catch(() => null);
    if (status && !status.err && status.confirmationStatus === "finalized") {
      return finishClaimed(sigBase58);
    }
    if (status?.err) return { outcome: "paying", payoutSig: sigBase58 };
    if (attempt < 11) await sleep(1_500);
  }
  return { outcome: "paying", payoutSig: sigBase58 };
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] << 8;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return "1".repeat(zeros) + digits.reverse().map((d) => BASE58_ALPHABET[d]).join("");
}

export async function handleGiveawayEntry(request: Request, id: string, deps: GiveawayMainnetDeps = {}): Promise<Response> {
  const config = giveawayMainnetConfig(deps.env ?? process.env, hostnameOf(request));
  if (!config || !isGiveawayDropId(id)) return notFound();
  if (!firstParty(request)) return json({ error: "forbidden" }, 403);
  const body = await readJson(request);
  const action = body?.action;
  const idempotencyKey = body?.idempotencyKey;
  if ((action !== "enter" && action !== "claim" && action !== "reissue") || !isDropTestIdempotencyKey(idempotencyKey)) {
    return json({ error: "invalid-request" }, 400);
  }
  const now = deps.now ?? Date.now();
  const denied = await guardRate(deps, now, action === "enter" ? "entry" : "claim", id, clientIp(request));
  if (denied) return denied;
  const store = storeFor(deps);
  if (!store) return unavailable();
  const existingCookie = cookieValue(request);
  const bytes = deps.randomBytes ?? randomBytes;
  const cookie = existingCookie ?? Buffer.from(bytes(32)).toString("base64url");
  const cookieHeader: Record<string, string> = existingCookie ? {} : { "set-cookie": setCookie(request, cookie) };
  const verifier = deps.verifier ?? ((args) => verifyGiveawayTurnstile(args));
  const verify = (turnstileAction: GiveawayTurnstileAction) =>
    verifier({
      token: typeof body?.turnstileToken === "string" ? body.turnstileToken : "",
      ip: clientIp(request),
      hostname: hostnameOf(request) ?? "",
      idempotencyKey,
      action: turnstileAction,
      config,
    });

  try {
    const earlyRecord = await store.get(id);
    if (!earlyRecord) return notFound();
    // Per-drop salted cookie hash: audit/store rows cannot link the same
    // browser across drops. Cookie itself stays Path=/ (page + API paths).
    const cookieHash = createHmac("sha256", earlyRecord.ipSalt).update(`giveaway-cookie-v1|${cookie}`).digest("hex");
    if (action === "enter") {
      // M11 narrowed: entry fails closed without a trusted edge IP on a
      // deployed platform (Sybil beyond cookie+IP(3)+Turnstile is NOT
      // solved; caps must not rise on this).
      if (trustedIpOnly(deps.env ?? process.env) && !trustedClientIp(request)) {
        return json({ ok: false, outcome: "ip-untrusted" }, 403, cookieHeader);
      }
      const replay = await store.replay(id, idempotencyKey, cookieHash);
      if (replay) {
        return json(
          { ok: replay.outcome !== "idempotency-conflict", ...replay, claimToken: null },
          replay.outcome === "idempotency-conflict" ? 409 : 200,
          cookieHeader,
        );
      }
      if (config.paused) return json({ ok: false, outcome: "paused" }, 503);
      if (!(await verify("giveaway-entry"))) return json({ ok: false, outcome: "turnstile-failed" }, 403);
      const settled = await settleTimeTransitions(deps, store, earlyRecord, now);
      if (settled.state !== "open") {
        const outcome = settled.state === "expired-unopened" ? "closed-expired" : "closed-opened";
        return json({ ok: false, outcome, state: settled.state, count: settled.count }, 409, cookieHeader);
      }
      const claimToken = Buffer.from(bytes(32)).toString("base64url");
      const ipHash = createHmac("sha256", settled.ipSalt).update(`giveaway-ip-v1|${clientIp(request)}`).digest("hex");
      const result = await store.enter({
        id,
        now,
        cookieHash,
        ipHash,
        idempotencyKey,
        claimTokenHash: hash(claimToken),
      });
      if (result.outcome === "not-found") return notFound();
      const status =
        result.outcome === "rate-limited-ip" ? 429
        : result.outcome === "idempotency-conflict" || result.outcome.startsWith("closed-") || result.outcome === "cap-reached" ? 409
        : 200;
      return json(
        { ok: status === 200, ...result, claimToken: result.winner && !result.replay ? claimToken : null },
        status,
        cookieHeader,
      );
    }

    if (!existingCookie) return json({ ok: false, outcome: "not-winner" }, 403);
    if (!(await verify("giveaway-claim"))) return json({ ok: false, outcome: "turnstile-failed" }, 403);

    if (action === "reissue") {
      // L29: cookie proof rotates BOTH the claim token and the winner
      // cookie atomically; the old cookie is dead after one reissue.
      const claimToken = Buffer.from(bytes(32)).toString("base64url");
      const newCookie = Buffer.from(bytes(32)).toString("base64url");
      const newCookieHash = createHmac("sha256", earlyRecord.ipSalt).update(`giveaway-cookie-v1|${newCookie}`).digest("hex");
      const rotated = await store.rotateClaimToken(id, now, cookieHash, hash(claimToken), newCookieHash);
      if (!rotated) return json({ ok: false, outcome: "not-winner" }, 403);
      await store.audit(id, `claim-token-rotated|${now}`).catch(() => {});
      return json({ ok: true, outcome: "reissued", claimToken }, 200, { "set-cookie": setCookie(request, newCookie) });
    }

    const claimToken = body?.claimToken;
    const address = body?.address;
    if (typeof claimToken !== "string" || claimToken.length < 32 || claimToken.length > 128) {
      return json({ ok: false, outcome: "not-winner" }, 403);
    }
    if (!isSolanaAddress(address)) return json({ ok: false, outcome: "invalid-address" }, 400);
    const record = earlyRecord;
    if (address === record.envelope) return json({ ok: false, outcome: "invalid-address" }, 400);
    const lock = await store.claimLock({ id, now, cookieHash, claimTokenHash: hash(claimToken), address });
    if (lock.outcome === "not-found") return notFound();
    if (lock.outcome === "not-winner") return json({ ok: false, outcome: "not-winner" }, 403);
    if (lock.outcome === "closed") return json({ ok: false, outcome: "closed", state: lock.record?.state }, 409);
    if (lock.outcome === "already-claimed") {
      // Idempotent: covers a crash between claimed transition and release.
      await store.release(id).catch(() => {});
      return json({ ok: true, outcome: "already-claimed", payoutSig: lock.record?.payoutSig ?? null });
    }
    if (!lock.record) return unavailable();
    // Decrypt only after the atomic claim lock verified the winning
    // browser + token. The custody primitive decrypts from the opened
    // state exactly; the lock + atomic sig record make payout once.
    let seedB64: string | null = null;
    try {
      const envelope = JSON.parse(lock.record.envelopeCipher) as GiveawayEnvelope;
      seedB64 = revealGiveawaySecret(id, envelope, "opened", deps.env ?? process.env);
    } catch {
      seedB64 = null;
    }
    await store.audit(id, `decrypt|${now}`).catch(() => {});
    const payout = await runPayout(deps, store, lock.record, now, seedB64);
    if (payout.outcome === "claimed") {
      return json({ ok: true, outcome: "claimed", payoutSig: payout.payoutSig });
    }
    if (payout.outcome === "held") {
      return json({ ok: false, outcome: "held", payoutSig: payout.payoutSig }, 409);
    }
    return json({ ok: true, outcome: "paying", payoutSig: payout.payoutSig }, 202);
  } catch {
    return unavailable();
  }
}
