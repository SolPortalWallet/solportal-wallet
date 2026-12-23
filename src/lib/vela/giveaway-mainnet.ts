// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet test, pure rules. Disclosed encrypted
 * server-held envelope (never call this non-custodial, safe, or
 * audited), preset 50, secret spot hash-committed before entry 1
 * (legacy v1 envelopes: uniform 30-50; new v2 seals: weighted odds,
 * see giveaway-odds.ts — existing envelopes never change version),
 * fee 0 everywhere, winner receives the full prize. Default-off:
 * enablement needs the custody flag, a master key (server-checked),
 * Turnstile keys, Redis, and Joe's explicit unclaimed-outcome decision
 * recorded in GIVEAWAY_UNCLAIMED_OUTCOME. Until an outcome is
 * implemented and published, the only accepted value is the
 * held-pending one: an expired or unclaimed prize stays sealed in its
 * envelope, counted against the caps and shown on the public page,
 * never returned, rolled over, or donated automatically.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  GIVEAWAY_AGGREGATE_CAP_LAMPORTS,
  GIVEAWAY_CLAIM_WINDOW_MS,
  GIVEAWAY_ENTRY_WINDOW_MS,
  GIVEAWAY_FEE_BPS,
  GIVEAWAY_MAX_PRIZE_LAMPORTS,
  GIVEAWAY_MAX_PRIZE_USD_CENTS,
  GIVEAWAY_MIN_PRIZE_LAMPORTS,
  GIVEAWAY_PRESET,
} from "./giveaway-custody.ts";
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_HEADLINE,
  GIVEAWAY_WEIGHTED_ODDS_EXPLAINER,
  GIVEAWAY_WEIGHTED_ODDS_LINE,
  GIVEAWAY_WEIGHTED_ODDS_RULES,
  giveawayRulesVersionOrLegacy,
  giveawaySpotRange,
  isGiveawaySpot,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";
import { verifyDropTestCommitmentHex } from "./drop-test-commitment.ts";

export {
  GIVEAWAY_RULES_VERSION_LEGACY,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";

export const GIVEAWAY_MAINNET_RANGE_MIN = 30;
export const GIVEAWAY_MAINNET_RANGE_MAX = 50;
export const GIVEAWAY_MAINNET_ENTRY_CAP = 100;
/** First mainnet test: one live drop at a time until measured. */
export const GIVEAWAY_MAINNET_CONCURRENT = 1;
/**
 * Exact payout network fee, pinned like the claim-link sweep:
 * 5,000 base + 3,000 priority (60,000 CU at 50,000 micro-lamports).
 * The sender funds prize + this reserve; the winner receives the exact
 * full prize and the envelope drains to zero. No SolPortal fee, no
 * third leg, no rent-stranded dust (prize minimum 0.001 SOL is above
 * the 329,600-lamport rent-exempt minimum).
 */
export const GIVEAWAY_PAYOUT_FEE_LAMPORTS = 8_000n;
export const GIVEAWAY_PAYOUT_CU_LIMIT = 60_000;
export const GIVEAWAY_PAYOUT_CU_PRICE_MICRO = 50_000;
/** Unpaid seal intent lifetime; reserve releases only after expiry + empty-envelope proof. */
export const GIVEAWAY_INTENT_TTL_MS = 15 * 60_000;
export const GIVEAWAY_HELD_OUTCOME = "held-pending-published-outcome";
export const GIVEAWAY_MAINNET_OG_PATH = "/api/giveaway/og?v=3";
export const GIVEAWAY_MAINNET_TITLE = "SolPortal Giveaway Links — free entry, fee 0";
export const GIVEAWAY_MAINNET_DESCRIPTION =
  "Free entry, SolPortal fee 0, winner gets the full prize and pays $0. 50 entries, one sealed spot. Entry 1 can win. Odds rise as it fills. 18+ US invited.";

const GIVEAWAY_MAINNET_RULES_TAIL = [
  "Winner gets the full prize or $0. SolPortal fee: 0 — no fee.",
  "Winner claim window: 48 hours, same browser.",
  "After entry 1: no cancel, no take-back.",
  "If nobody opens it, or the winner does not claim in 48 hours, the prize stays sealed in its envelope and shown here until SolPortal publishes the outcome. It is not returned, rolled over, or donated automatically.",
  "18+ US invited. Void where barred.",
  "Never enter a recovery phrase or private key to enter or claim.",
] as const;

/** New seals (weighted v2). No guaranteed-lose entry. */
export const GIVEAWAY_MAINNET_RULES = [
  "Free entry. No purchase, follow, or connect helps.",
  "One entry per person. Bots void.",
  `One sealed entry spot opens it, locked before entry 1. ${GIVEAWAY_WEIGHTED_HEADLINE}`,
  GIVEAWAY_WEIGHTED_ODDS_LINE,
  GIVEAWAY_WEIGHTED_ODDS_EXPLAINER,
  ...GIVEAWAY_MAINNET_RULES_TAIL,
] as const;

/** Legacy v1 envelopes (incl. the live drop) keep their sealed wording. */
export const GIVEAWAY_MAINNET_RULES_LEGACY = [
  "Free entry. No purchase, follow, or connect helps.",
  "One entry per person. Bots void.",
  "One sealed entry spot 30-50 opens it, locked before entry 1.",
  "Entries 1-29 cannot win.",
  ...GIVEAWAY_MAINNET_RULES_TAIL,
] as const;

export function giveawayMainnetRules(
  version: GiveawayRulesVersion,
): readonly string[] {
  return version === GIVEAWAY_RULES_VERSION_WEIGHTED
    ? GIVEAWAY_MAINNET_RULES
    : GIVEAWAY_MAINNET_RULES_LEGACY;
}

export function giveawaySenderTotals(prizeLamports: bigint): {
  prizeLamports: bigint;
  reserveLamports: bigint;
  transferLamports: bigint;
  feeLamports: bigint;
} {
  return {
    prizeLamports,
    reserveLamports: GIVEAWAY_PAYOUT_FEE_LAMPORTS,
    transferLamports: prizeLamports + GIVEAWAY_PAYOUT_FEE_LAMPORTS,
    feeLamports: 0n,
  };
}

/**
 * Hashed rules text bound into every commitment. The v1 text is
 * byte-identical to the live drop's; v2 binds the weighted odds table,
 * so a reveal verifies only under the table it was sealed with.
 */
export function mainnetRulesText(
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  const weighted = version === GIVEAWAY_RULES_VERSION_WEIGHTED;
  return [
    weighted ? "solportal-giveaway-mainnet-v2" : "solportal-giveaway-mainnet-v1",
    `preset=${GIVEAWAY_PRESET}`,
    weighted ? "range=1-50" : `range=${GIVEAWAY_MAINNET_RANGE_MIN}-${GIVEAWAY_MAINNET_RANGE_MAX}`,
    ...(weighted ? [GIVEAWAY_WEIGHTED_ODDS_RULES] : []),
    `minLamports=${GIVEAWAY_MIN_PRIZE_LAMPORTS}`,
    `maxLamports=${GIVEAWAY_MAX_PRIZE_LAMPORTS}`,
    `maxUsdCents=${GIVEAWAY_MAX_PRIZE_USD_CENTS}`,
    `aggregateCapLamports=${GIVEAWAY_AGGREGATE_CAP_LAMPORTS}`,
    `concurrent=${GIVEAWAY_MAINNET_CONCURRENT}`,
    `feeBps=${GIVEAWAY_FEE_BPS}`,
    "no-fee",
    "winner-full",
    `payoutReserveLamports=${GIVEAWAY_PAYOUT_FEE_LAMPORTS}`,
    "free-entry",
    "one-entry-per-person-rule",
    "no-take-back-after-first-entry",
    `entryWindowMs=${GIVEAWAY_ENTRY_WINDOW_MS}`,
    `claimWindowMs=${GIVEAWAY_CLAIM_WINDOW_MS}`,
    `unclaimed=${GIVEAWAY_HELD_OUTCOME}`,
    "custody=disclosed-encrypted-server-held-beta",
  ].join("|");
}

export function mainnetRulesHash(
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  return Array.from(sha256(new TextEncoder().encode(mainnetRulesText(version))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Env-flag half of enablement (master key, Turnstile, Redis are checked
 * server-side). Default off; the unclaimed outcome must be Joe's exact
 * held-pending decision, never a silent default.
 */
/**
 * Verify a reveal under exactly one rules version: the spot must be in
 * that version's range and the commitment must recompute with that
 * version's rules hash. Cross-version verification always fails.
 */
export function verifyGiveawayMainnetCommitment(
  id: string,
  winningEntry: number,
  salt: string,
  commitment: string,
  version: GiveawayRulesVersion,
): boolean {
  if (!isGiveawaySpot(version, winningEntry)) return false;
  return verifyDropTestCommitmentHex(id, winningEntry, salt, commitment, mainnetRulesHash(version));
}

export function giveawayMainnetEnabled(env: Record<string, string | undefined>): boolean {
  const trim = (key: string) => (typeof env[key] === "string" ? env[key]!.trim() : "");
  return trim("GIVEAWAY_CUSTODY_ENABLED") === "1" && trim("GIVEAWAY_UNCLAIMED_OUTCOME") === GIVEAWAY_HELD_OUTCOME;
}

/** Kill switch: pauses new seals and entries, never a valid winner claim. */
export function giveawayKillSwitch(env: Record<string, string | undefined>): boolean {
  return typeof env.GIVEAWAY_KILL_SWITCH === "string" && env.GIVEAWAY_KILL_SWITCH.trim() === "1";
}

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** True only for a base58 string decoding to exactly 32 bytes. */
export function isSolanaAddress(value: unknown): value is string {
  if (typeof value !== "string" || !BASE58_RE.test(value)) return false;
  let bytes = 0;
  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === "1") leadingZeros++;
  // Count decoded length without big-number allocation: each base58 digit
  // adds log58(256) ~ 0.733 bytes; verify exactly via a bounded decode.
  const decoded: number[] = [];
  for (const ch of value) {
    let carry = BASE58_ALPHABET.indexOf(ch);
    if (carry < 0) return false;
    for (let i = 0; i < decoded.length; i++) {
      carry += decoded[i] * 58;
      decoded[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      decoded.push(carry & 0xff);
      carry >>= 8;
    }
  }
  bytes = decoded.length + leadingZeros;
  return bytes === 32;
}

export type GiveawayMainnetState =
  | "awaiting-funding"
  | "funding-expired"
  | "open"
  | "opened"
  | "revealed"
  | "claimed"
  | "expired-unopened"
  | "unclaimed";

export type GiveawayMainnetInternal = {
  id: string;
  state: GiveawayMainnetState;
  sender: string;
  envelope: string;
  prizeLamports: number;
  count: number;
  winningEntry: number;
  salt: string;
  ipSalt: string;
  commitment: string;
  rulesHash: string;
  /** Sealed rules version; records predating the field read as legacy v1. */
  rulesVersion: GiveawayRulesVersion;
  createdAt: number;
  intentExpiresAt: number;
  entryExpiresAt: number;
  claimDeadline: number | null;
  fundingSig: string | null;
  /** Public funding signature recorded on first fund call, before finalized
   * verification, so recovery never depends on the sender page staying open. */
  pendingFundingSig: string | null;
  payoutSig: string | null;
  payoutAddress: string | null;
  /** Exact payout transfer lamports (prize + any envelope dust swept). */
  payoutLamports: number | null;
  payoutLastValidBlockHeight: number | null;
  winnerCookieHash: string | null;
  claimTokenHash: string | null;
  claimRotations: number;
  /** JSON GiveawayEnvelope ciphertext; keys never stored. */
  envelopeCipher: string;
};

export type GiveawayMainnetSnapshot = {
  id: string;
  state: GiveawayMainnetState;
  prizeLamports: number;
  count: number;
  preset: number;
  rangeMin: number;
  rangeMax: number;
  envelope: string;
  commitment: string;
  rulesHash: string;
  rulesVersion: GiveawayRulesVersion;
  createdAt: number;
  entryExpiresAt: number;
  claimDeadline: number | null;
  fundingSig: string | null;
  payoutSig: string | null;
  /** Prize still sealed in the envelope with outcome pending. Loud, never silent. */
  held: boolean;
  reveal: { winningEntry: number; salt: string } | null;
};

/** Time-only transitions; money transitions are atomic in the store. */
export function deriveGiveawayState(
  state: GiveawayMainnetState,
  now: number,
  entryExpiresAt: number,
  claimDeadline: number | null,
): GiveawayMainnetState {
  if (state === "open" && now >= entryExpiresAt) return "expired-unopened";
  if (state === "opened" && claimDeadline !== null && now >= claimDeadline) return "unclaimed";
  return state;
}

export function publicGiveawaySnapshot(internal: GiveawayMainnetInternal, now: number): GiveawayMainnetSnapshot {
  const state = deriveGiveawayState(internal.state, now, internal.entryExpiresAt, internal.claimDeadline);
  // funding-expired never opened entries: spot+salt stay sealed.
  const terminal = state === "claimed" || state === "expired-unopened" || state === "unclaimed";
  return {
    id: internal.id,
    state,
    prizeLamports: internal.prizeLamports,
    count: internal.count,
    preset: GIVEAWAY_PRESET,
    rangeMin: giveawaySpotRange(giveawayRulesVersionOrLegacy(internal.rulesVersion)).min,
    rangeMax: giveawaySpotRange(giveawayRulesVersionOrLegacy(internal.rulesVersion)).max,
    envelope: internal.envelope,
    commitment: internal.commitment,
    rulesHash: internal.rulesHash,
    rulesVersion: giveawayRulesVersionOrLegacy(internal.rulesVersion),
    createdAt: internal.createdAt,
    entryExpiresAt: internal.entryExpiresAt,
    claimDeadline: internal.claimDeadline,
    fundingSig: internal.fundingSig,
    payoutSig: internal.payoutSig,
    held: state === "expired-unopened" || state === "unclaimed",
    reveal: terminal ? { winningEntry: internal.winningEntry, salt: internal.salt } : null,
  };
}

export type GiveawayEntryOutcome =
  | "counted"
  | "winner"
  | "duplicate-cookie"
  | "duplicate-ip"
  | "rate-limited-ip"
  | "closed-expired"
  | "closed-opened"
  | "cap-reached"
  | "paused";

export const GIVEAWAY_IP_COUNTED_LIMIT = 3;
export const GIVEAWAY_IP_ATTEMPT_LIMIT = 20;

/** Pure entry decision mirrored by the Redis Lua script (atomic authority). */
export function decideGiveawayEntry(input: {
  state: GiveawayMainnetState;
  count: number;
  winningEntry: number;
  now: number;
  entryExpiresAt: number;
  cookieSeen: boolean;
  ipCounted: number;
  ipAttempts: number;
}): { outcome: GiveawayEntryOutcome; state: GiveawayMainnetState; count: number; ordinal: number | null } {
  const state = deriveGiveawayState(input.state, input.now, input.entryExpiresAt, null);
  if (state === "expired-unopened") return { outcome: "closed-expired", state, count: input.count, ordinal: null };
  if (state !== "open") return { outcome: "closed-opened", state, count: input.count, ordinal: null };
  if (input.ipAttempts >= GIVEAWAY_IP_ATTEMPT_LIMIT) {
    return { outcome: "rate-limited-ip", state, count: input.count, ordinal: null };
  }
  if (input.cookieSeen) return { outcome: "duplicate-cookie", state, count: input.count, ordinal: null };
  if (input.ipCounted >= GIVEAWAY_IP_COUNTED_LIMIT) {
    return { outcome: "duplicate-ip", state, count: input.count, ordinal: null };
  }
  if (input.count >= GIVEAWAY_MAINNET_ENTRY_CAP) return { outcome: "cap-reached", state, count: input.count, ordinal: null };
  const ordinal = input.count + 1;
  const winner = ordinal === input.winningEntry;
  return {
    outcome: winner ? "winner" : "counted",
    state: winner ? "opened" : "open",
    count: ordinal,
    ordinal,
  };
}

/* ---------------- on-chain transaction verification (jsonParsed) ---------------- */

type ParsedIx = {
  program?: unknown;
  programId?: unknown;
  accounts?: unknown;
  data?: unknown;
  parsed?: { type?: unknown; info?: Record<string, unknown> };
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Bounded base58 decode for short instruction data; null on any junk. */
function decodeBase58Short(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return null;
  const decoded: number[] = [];
  for (const ch of value) {
    let carry = BASE58_ALPHABET.indexOf(ch);
    if (carry < 0) return null;
    for (let i = 0; i < decoded.length; i++) {
      carry += decoded[i] * 58;
      decoded[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      decoded.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === "1") leadingZeros++;
  const out = new Uint8Array(leadingZeros + decoded.length);
  for (let i = 0; i < decoded.length; i++) out[leadingZeros + decoded.length - 1 - i] = decoded[i];
  return out;
}

/**
 * One ComputeBudget instruction, bounded. Real jsonParsed RPC returns
 * these UNPARSED (base58 `data` only): discriminator 2 = setComputeUnitLimit
 * (u32 LE), 3 = setComputeUnitPrice (u64 LE). Accept that raw form and the
 * parsed form, require agreement when both are present, refuse every other
 * discriminator, malformed length, or attached accounts.
 */
function decodeComputeBudgetIx(ix: ParsedIx): { type: "setComputeUnitLimit" | "setComputeUnitPrice"; value: number } | null {
  if (ix.accounts !== undefined && (!Array.isArray(ix.accounts) || ix.accounts.length !== 0)) return null;
  let raw: { type: "setComputeUnitLimit" | "setComputeUnitPrice"; value: number } | null = null;
  if (ix.data !== undefined) {
    const bytes = decodeBase58Short(ix.data);
    if (!bytes) return null;
    if (bytes[0] === 2 && bytes.length === 5) {
      raw = { type: "setComputeUnitLimit", value: (bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24)) >>> 0 };
    } else if (bytes[0] === 3 && bytes.length === 9) {
      let value = 0n;
      for (let i = 8; i >= 1; i--) value = (value << 8n) | BigInt(bytes[i]);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      raw = { type: "setComputeUnitPrice", value: Number(value) };
    } else {
      return null;
    }
  }
  if (ix.parsed === undefined) return raw;
  const type = ix.parsed?.type;
  if (type !== "setComputeUnitLimit" && type !== "setComputeUnitPrice") return null;
  const info = ix.parsed?.info ?? {};
  const value = Number(type === "setComputeUnitLimit" ? info.units : info.microLamports);
  if (!Number.isSafeInteger(value)) return null;
  if (raw && (raw.type !== type || raw.value !== value)) return null;
  return { type, value };
}

/**
 * Exactly one plain System transfer from->to of exact lamports, fee payer
 * is the source, optional bounded ComputeBudget instructions, nothing
 * else (no third leg, no inner instructions), transaction succeeded.
 * Anything unparseable refuses.
 */
export function verifyExactSolTransferTx(
  result: unknown,
  expect: { from: string; to: string; lamports: number },
): boolean {
  const root = asRecord(result);
  const meta = asRecord(root?.meta);
  const tx = asRecord(root?.transaction);
  const message = asRecord(tx?.message);
  if (!root || !meta || !tx || !message) return false;
  if (!("err" in meta) || meta.err !== null) return false;
  const inner = meta.innerInstructions;
  if (Array.isArray(inner) && inner.some((row) => Array.isArray(asRecord(row)?.instructions) && (asRecord(row)!.instructions as unknown[]).length > 0)) {
    return false;
  }
  const signatures = tx.signatures;
  if (!Array.isArray(signatures) || signatures.length !== 1 || typeof signatures[0] !== "string" || !signatures[0]) return false;
  const accountKeys = message.accountKeys;
  if (!Array.isArray(accountKeys) || accountKeys.length === 0) return false;
  const feePayer = asRecord(accountKeys[0]);
  const feePayerKey = typeof accountKeys[0] === "string" ? accountKeys[0] : feePayer?.pubkey;
  if (feePayerKey !== expect.from) return false;
  const instructions = message.instructions;
  if (!Array.isArray(instructions) || instructions.length === 0 || instructions.length > 3) return false;
  const fee = Number(meta.fee);
  if (!Number.isSafeInteger(fee) || fee < 5_000 || fee > 55_000) return false;
  let transfers = 0;
  let cuLimit = 0;
  let cuMicro = 0;
  for (const raw of instructions) {
    const ix = asRecord(raw) as ParsedIx | null;
    if (!ix) return false;
    if (ix.programId === "ComputeBudget111111111111111111111111111111") {
      const budget = decodeComputeBudgetIx(ix);
      if (!budget) return false;
      if (budget.type === "setComputeUnitLimit") {
        if (budget.value <= 0 || budget.value > 60_000) return false;
        cuLimit = budget.value;
      } else {
        if (budget.value < 0 || budget.value > 2_000_000) return false;
        cuMicro = budget.value;
      }
      continue;
    }
    if (ix.programId !== "11111111111111111111111111111111" || ix.parsed?.type !== "transfer") return false;
    const info = ix.parsed.info ?? {};
    if (info.source !== expect.from || info.destination !== expect.to) return false;
    if (Number(info.lamports) !== expect.lamports) return false;
    transfers++;
  }
  if (Math.ceil((cuLimit * cuMicro) / 1_000_000) > 50_000) return false;
  return transfers === 1;
}

export function verifyGiveawayFundingTx(
  result: unknown,
  expect: { sender: string; envelope: string; lamports: number },
): boolean {
  return verifyExactSolTransferTx(result, { from: expect.sender, to: expect.envelope, lamports: expect.lamports });
}

export function verifyGiveawayPayoutTx(
  result: unknown,
  expect: { envelope: string; destination: string; lamports: number },
): boolean {
  return verifyExactSolTransferTx(result, { from: expect.envelope, to: expect.destination, lamports: expect.lamports });
}
