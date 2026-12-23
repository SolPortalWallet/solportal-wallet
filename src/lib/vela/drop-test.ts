// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Public Drop fake-counter test, pure rules.
 *
 * This is a no-money measurement surface only: no prize, custody, claim
 * secret, fee, wallet connect, or sender flow exists here. Preset 50 means
 * "opens by 50": the winning eligible entry is pre-committed before
 * entry 1, never an exact public final click. New Practice seeds mirror
 * weighted odds v2 (giveaway-odds.ts); older envelopes keep legacy
 * 30-50 rules via their stored rulesVersion (missing field = legacy).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { dropTestCommitmentHex, verifyDropTestCommitmentHex } from "./drop-test-commitment.ts";
import {
  GIVEAWAY_RULES_VERSION_LEGACY,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_ODDS_RULES,
  giveawayRulesVersionOrLegacy,
  giveawaySpotRange,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";

export type { GiveawayRulesVersion } from "./giveaway-odds.ts";

export { dropTestCommitmentPreimage } from "./drop-test-commitment.ts";

export const DROP_TEST_PRESET = 50;
export const DROP_TEST_RANGE_MIN = 30;
export const DROP_TEST_RANGE_MAX = 50;
export const DROP_TEST_ENTRY_CAP = 100;
export const DROP_TEST_EXPIRY_MS = 10 * 60_000;
export const DROP_TEST_CLAIM_WINDOW_MS = 2 * 60_000;
/** Stage A harness bounds: seed-token-only, TEST ONLY, never a real prize. */
export const DROP_TEST_HARNESS_WINNING_MIN = 1;
export const DROP_TEST_HARNESS_CLAIM_WINDOW_MIN_MS = 60_000;
export const DROP_TEST_HARNESS_CLAIM_WINDOW_MAX_MS = 30 * 60_000;
export const DROP_TEST_SIGNAL_TTL_SEC = 24 * 60 * 60;
/**
 * Per-preset modeled command budget: preset x 36 worst-path entry weight x
 * 3 attempts headroom. Snapshot/counter reads are budget-exempt (edge
 * cached, rate-bucketed) so polling alone can never pause a healthy drop.
 * Preset 50 = 5,400. Presets above 100 stay gated until measured delta.
 */
export function dropTestCommandBudget(preset: number = DROP_TEST_PRESET): number {
  return preset * 36 * 3;
}
export const DROP_TEST_COMMAND_BUDGET = dropTestCommandBudget();
export const DROP_TEST_IP_COUNTED_LIMIT = 3;
export const DROP_TEST_IP_ATTEMPT_LIMIT = 20;
export const DROP_TEST_OG_PATH = "/api/drop-test/og?v=3";
export {
  GIVEAWAY_HOST,
  GIVEAWAY_ORIGIN,
  DROP_TEST_PREVIEW_ALIAS_ORIGIN,
  dropTestMode,
  type DropTestMode,
} from "./drop-test-host.ts";
export const DROP_TEST_TITLE = "SolPortal Giveaway Links — Practice Only, No Real Prize";
export const DROP_TEST_DESCRIPTION =
  "Practice only — no real prize and SolPortal fee 0. Free entry, 50 entries, one sealed spot. Entry 1 can win. Odds rise as it fills. Nothing signed or sent.";

/** Legacy v1 rules text, byte-identical for older Practice envelopes. */
export const DROP_TEST_RULES_LEGACY =
  "solportal-drop-test-v1|preset=50|range=30-50|cap=100|expiryMs=600000|claimWindowMs=120000|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation";

/** New Practice seeds: weighted v2, odds table bound into the hash. */
export const DROP_TEST_RULES =
  `solportal-drop-test-v2|preset=50|range=1-50|${GIVEAWAY_WEIGHTED_ODDS_RULES}|cap=100|expiryMs=600000|claimWindowMs=120000|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation`;

/**
 * Rules text bound into rulesHash. The harness variant binds the claim
 * window and the deterministic-seed flag, but never the winning entry
 * value itself: a public rules hash containing it could be brute-forced
 * over 1..50. The commitment already binds winningEntry + salt.
 */
export function dropTestRules(
  claimWindowMs: number = DROP_TEST_CLAIM_WINDOW_MS,
  harness = false,
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  if (version === GIVEAWAY_RULES_VERSION_LEGACY) {
    if (!harness && claimWindowMs === DROP_TEST_CLAIM_WINDOW_MS) return DROP_TEST_RULES_LEGACY;
    return `solportal-drop-test-v1|preset=50|range=30-50|cap=100|expiryMs=600000|claimWindowMs=${claimWindowMs}|harness=${harness ? 1 : 0}|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation`;
  }
  if (!harness && claimWindowMs === DROP_TEST_CLAIM_WINDOW_MS) return DROP_TEST_RULES;
  return `solportal-drop-test-v2|preset=50|range=1-50|${GIVEAWAY_WEIGHTED_ODDS_RULES}|cap=100|expiryMs=600000|claimWindowMs=${claimWindowMs}|harness=${harness ? 1 : 0}|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation`;
}

export type DropTestState = "open" | "opened" | "expired" | "claimed-sim" | "unclaimed-rollover";

export type DropTestSnapshot = {
  id: string;
  state: DropTestState;
  count: number;
  preset: typeof DROP_TEST_PRESET;
  rangeMin: number;
  rangeMax: number;
  rulesVersion: GiveawayRulesVersion;
  entryCap: typeof DROP_TEST_ENTRY_CAP;
  createdAt: number;
  expiresAt: number;
  claimDeadline: number | null;
  claimWindowMs: number;
  /** True only for a seed-token deterministic Stage A harness drop. */
  harness: boolean;
  commitment: string;
  rulesHash: string;
  /** Revealed only in a terminal state, so testers can recompute the commitment. */
  reveal: { winningEntry: number; salt: string } | null;
};

export type DropTestInternalState = Omit<DropTestSnapshot, "reveal"> & {
  winningEntry: number;
  salt: string;
  /** IP-HMAC key. Separate from the commitment salt and never revealed. */
  ipSalt: string;
  winnerHash: string | null;
};

const ID_RE = /^[A-Za-z0-9_-]{22,64}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{16,80}$/;
const SALT_RE = /^[A-Za-z0-9_-]{22,64}$/;

export function isDropTestId(value: unknown): value is string {
  return typeof value === "string" && ID_RE.test(value);
}

export function isDropTestIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && IDEMPOTENCY_RE.test(value);
}

export function isDropTestWinningEntry(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= DROP_TEST_RANGE_MIN && (value as number) <= DROP_TEST_RANGE_MAX;
}

/** Harness-only deterministic winner; default seeds draw weighted 1-50. */
export function isDropTestHarnessWinningEntry(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= DROP_TEST_HARNESS_WINNING_MIN &&
    (value as number) <= DROP_TEST_RANGE_MAX
  );
}

export function isDropTestHarnessClaimWindowMs(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= DROP_TEST_HARNESS_CLAIM_WINDOW_MIN_MS &&
    (value as number) <= DROP_TEST_HARNESS_CLAIM_WINDOW_MAX_MS
  );
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function dropTestRulesHash(
  claimWindowMs: number = DROP_TEST_CLAIM_WINDOW_MS,
  harness = false,
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  return hex(sha256(new TextEncoder().encode(dropTestRules(claimWindowMs, harness, version))));
}

export function dropTestCommitment(id: string, winningEntry: number, salt: string, rulesHash = dropTestRulesHash()): string {
  if (!isDropTestId(id) || !isDropTestHarnessWinningEntry(winningEntry) || !SALT_RE.test(salt)) {
    throw new Error("invalid drop-test commitment input");
  }
  return dropTestCommitmentHex(id, winningEntry, salt, rulesHash);
}

export function verifyDropTestCommitment(
  id: string,
  winningEntry: number,
  salt: string,
  commitment: string,
  rulesHash = dropTestRulesHash(),
): boolean {
  return verifyDropTestCommitmentHex(id, winningEntry, salt, commitment, rulesHash);
}

/** Time-only transitions. Entry counting itself is atomic in the server Lua script. */
export function deriveDropTestState(state: DropTestState, now: number, expiresAt: number, claimDeadline: number | null): DropTestState {
  if (state === "open" && now >= expiresAt) return "expired";
  if (state === "opened" && claimDeadline !== null && now >= claimDeadline) return "unclaimed-rollover";
  return state;
}

export function publicDropTestSnapshot(internal: DropTestInternalState, now: number): DropTestSnapshot {
  const state = deriveDropTestState(internal.state, now, internal.expiresAt, internal.claimDeadline);
  const terminal = state === "expired" || state === "claimed-sim" || state === "unclaimed-rollover";
  return {
    id: internal.id,
    state,
    count: internal.count,
    preset: DROP_TEST_PRESET,
    rangeMin: giveawaySpotRange(giveawayRulesVersionOrLegacy(internal.rulesVersion)).min,
    rangeMax: giveawaySpotRange(giveawayRulesVersionOrLegacy(internal.rulesVersion)).max,
    rulesVersion: giveawayRulesVersionOrLegacy(internal.rulesVersion),
    entryCap: DROP_TEST_ENTRY_CAP,
    createdAt: internal.createdAt,
    expiresAt: internal.expiresAt,
    claimDeadline: internal.claimDeadline,
    claimWindowMs: internal.claimWindowMs,
    harness: internal.harness,
    commitment: internal.commitment,
    rulesHash: internal.rulesHash,
    reveal: terminal ? { winningEntry: internal.winningEntry, salt: internal.salt } : null,
  };
}

export type DropTestEntryOutcome =
  | "counted"
  | "winner"
  | "duplicate-cookie"
  | "duplicate-ip"
  | "rate-limited-ip"
  | "closed-expired"
  | "closed-opened"
  | "cap-reached"
  | "paused-budget";

export type DropTestEntryDecisionInput = {
  state: DropTestState;
  count: number;
  winningEntry: number;
  now: number;
  expiresAt: number;
  claimDeadline: number | null;
  cookieSeen: boolean;
  ipCounted: number;
  ipAttempts: number;
  commandBudgetUsed: number;
};

/**
 * Pure entry decision table mirrored by the Redis Lua script. The Lua script
 * is the atomic authority in production/Preview; this reducer exists so the
 * rule itself is adversarially testable without a live Redis.
 */
export function decideDropTestEntry(input: DropTestEntryDecisionInput): {
  outcome: DropTestEntryOutcome;
  state: DropTestState;
  count: number;
  ordinal: number | null;
} {
  const state = deriveDropTestState(input.state, input.now, input.expiresAt, input.claimDeadline);
  if (state === "expired") return { outcome: "closed-expired", state, count: input.count, ordinal: null };
  if (state !== "open") return { outcome: "closed-opened", state, count: input.count, ordinal: null };
  if (input.commandBudgetUsed > DROP_TEST_COMMAND_BUDGET) {
    return { outcome: "paused-budget", state, count: input.count, ordinal: null };
  }
  if (input.ipAttempts >= DROP_TEST_IP_ATTEMPT_LIMIT) {
    return { outcome: "rate-limited-ip", state, count: input.count, ordinal: null };
  }
  if (input.cookieSeen) return { outcome: "duplicate-cookie", state, count: input.count, ordinal: null };
  if (input.ipCounted >= DROP_TEST_IP_COUNTED_LIMIT) {
    return { outcome: "duplicate-ip", state, count: input.count, ordinal: null };
  }
  if (input.count >= DROP_TEST_ENTRY_CAP) return { outcome: "cap-reached", state, count: input.count, ordinal: null };
  const ordinal = input.count + 1;
  const winner = ordinal === input.winningEntry;
  return {
    outcome: winner ? "winner" : "counted",
    state: winner ? "opened" : "open",
    count: ordinal,
    ordinal,
  };
}

export type DropTestKillMetrics = {
  previewOrCrawlerCounted: number;
  countedEntries: number;
  countedDuplicates: number;
  sharedNatHumansBlocked: number;
  turnstilePassRateByWebview: Record<string, number>;
  burstWinners: number;
  redisCommands: number;
  commitmentVerified: boolean;
  cloneWarningUnderstood: boolean;
  disputesResolvable: boolean;
};

/** Kill criteria from the 2026-12-20 research; any returned reason pauses the lane. */
export function dropTestKillReasons(metrics: DropTestKillMetrics): string[] {
  const reasons: string[] = [];
  if (metrics.previewOrCrawlerCounted > 0) reasons.push("preview/crawler counted");
  if (metrics.countedEntries > 0 && metrics.countedDuplicates / metrics.countedEntries > 0.05) {
    reasons.push("counted duplicate rate above 5%");
  }
  if (metrics.sharedNatHumansBlocked > 0) reasons.push("shared-NAT human blocked");
  for (const [webview, rate] of Object.entries(metrics.turnstilePassRateByWebview)) {
    if (rate < 0.9) reasons.push(`Turnstile pass rate below 90% in ${webview}`);
  }
  if (metrics.burstWinners !== 1) reasons.push("burst did not crown exactly one winner");
  if (metrics.redisCommands > DROP_TEST_COMMAND_BUDGET) reasons.push("Redis command budget exceeded");
  if (!metrics.commitmentVerified) reasons.push("commitment verification failed");
  if (!metrics.cloneWarningUnderstood) reasons.push("clone warning not understood");
  if (!metrics.disputesResolvable) reasons.push("dispute not resolvable from hashed audit log");
  return reasons;
}
