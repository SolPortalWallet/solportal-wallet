// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links custody core, pure rules. Flag-off beta shape only:
 * disclosed encrypted server-held bearer secret, preset-50 SOL only.
 * Never call this non-custodial, safe, or audited. No SolPortal fee is
 * collected (Joe 2026-12-22). Real prizes stay attorney-gated; this
 * module moves no money.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_ODDS_RULES,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";

export const GIVEAWAY_PRESET = 50;
export const GIVEAWAY_MIN_PRIZE_LAMPORTS = 1_000_000n; // 0.001 SOL, Joe 2026-12-20
export const GIVEAWAY_MAX_PRIZE_LAMPORTS = 100_000_000n; // 0.1 SOL
export const GIVEAWAY_MAX_PRIZE_USD_CENTS = 2_500n; // $25 at seal, whichever lower
export const GIVEAWAY_AGGREGATE_CAP_LAMPORTS = 500_000_000n; // 0.5 SOL live total
export const GIVEAWAY_MAX_CONCURRENT_DROPS = 5;
export const GIVEAWAY_FEE_BPS = 0; // No SolPortal fee (Joe 2026-12-22); never a third leg
export const GIVEAWAY_ENTRY_WINDOW_MS = 24 * 60 * 60_000;
export const GIVEAWAY_CLAIM_WINDOW_MS = 48 * 60 * 60_000;
export const GIVEAWAY_HARD_TERMINAL_MS = 72 * 60 * 60_000;

/** No charity outcome in code until counsel clears unclaimed handling. */
export type GiveawayUnclaimedOutcome = "rollover-next-envelope" | "counsel-approved-outcome";

export type GiveawayCustodyState =
  | "sealed"
  | "open"
  | "opened"
  | "revealed"
  | "claimed"
  | "expired-unopened"
  | "unclaimed"
  | "paused";

const TRANSITIONS: Record<GiveawayCustodyState, GiveawayCustodyState[]> = {
  sealed: ["open", "paused"],
  open: ["opened", "expired-unopened", "paused"],
  opened: ["revealed", "unclaimed", "paused"],
  revealed: ["claimed", "unclaimed"],
  claimed: [],
  "expired-unopened": [],
  unclaimed: [],
  paused: ["open", "opened"],
};

export function canTransitionGiveaway(from: GiveawayCustodyState, to: GiveawayCustodyState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** No SolPortal fee (Joe 2026-12-22): feeBps is 0, so this is always 0. Winner gets full prize. */
export function giveawayFeeLamports(prizeLamports: bigint): bigint {
  if (prizeLamports <= 0n) throw new Error("prize must be positive");
  return (prizeLamports * BigInt(GIVEAWAY_FEE_BPS) + 9_999n) / 10_000n;
}

export type GiveawaySealDecision =
  | { ok: true; feeLamports: bigint; senderTotalLamports: bigint }
  | { ok: false; reason: "below-min" | "above-max-sol" | "above-max-usd" | "aggregate-cap" | "too-many-drops" | "bad-price" };

export function decideGiveawaySeal(input: {
  prizeLamports: bigint;
  solUsdCents: bigint;
  aggregateLiveLamports: bigint;
  concurrentDrops: number;
}): GiveawaySealDecision {
  if (input.solUsdCents <= 0n) return { ok: false, reason: "bad-price" };
  // Negative or fractional live totals must never create cap headroom.
  if (input.aggregateLiveLamports < 0n) return { ok: false, reason: "aggregate-cap" };
  if (!Number.isInteger(input.concurrentDrops) || input.concurrentDrops < 0) {
    return { ok: false, reason: "too-many-drops" };
  }
  if (input.prizeLamports < GIVEAWAY_MIN_PRIZE_LAMPORTS) return { ok: false, reason: "below-min" };
  if (input.prizeLamports > GIVEAWAY_MAX_PRIZE_LAMPORTS) return { ok: false, reason: "above-max-sol" };
  // prizeUsdCents = lamports * centsPerSol / 1e9, compared without floats.
  if (input.prizeLamports * input.solUsdCents > GIVEAWAY_MAX_PRIZE_USD_CENTS * 1_000_000_000n) {
    return { ok: false, reason: "above-max-usd" };
  }
  if (input.concurrentDrops >= GIVEAWAY_MAX_CONCURRENT_DROPS) return { ok: false, reason: "too-many-drops" };
  if (input.aggregateLiveLamports + input.prizeLamports > GIVEAWAY_AGGREGATE_CAP_LAMPORTS) {
    return { ok: false, reason: "aggregate-cap" };
  }
  const feeLamports = giveawayFeeLamports(input.prizeLamports);
  return { ok: true, feeLamports, senderTotalLamports: input.prizeLamports + feeLamports };
}

export function giveawayRulesText(
  outcome: GiveawayUnclaimedOutcome,
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  const weighted = version === GIVEAWAY_RULES_VERSION_WEIGHTED;
  return [
    weighted ? "solportal-giveaway-v2" : "solportal-giveaway-v1",
    `preset=${GIVEAWAY_PRESET}`,
    weighted ? "range=1-50" : "range=30-50",
    ...(weighted ? [GIVEAWAY_WEIGHTED_ODDS_RULES] : []),
    `minLamports=${GIVEAWAY_MIN_PRIZE_LAMPORTS}`,
    `maxLamports=${GIVEAWAY_MAX_PRIZE_LAMPORTS}`,
    `maxUsdCents=${GIVEAWAY_MAX_PRIZE_USD_CENTS}`,
    `aggregateCapLamports=${GIVEAWAY_AGGREGATE_CAP_LAMPORTS}`,
    `feeBps=${GIVEAWAY_FEE_BPS}`,
    "no-fee",
    "winner-full",
    "free-entry",
    "one-entry-per-person-rule",
    "no-take-back-after-first-entry",
    `entryWindowMs=${GIVEAWAY_ENTRY_WINDOW_MS}`,
    `claimWindowMs=${GIVEAWAY_CLAIM_WINDOW_MS}`,
    `hardTerminalMs=${GIVEAWAY_HARD_TERMINAL_MS}`,
    `unclaimed=${outcome}`,
    "custody=disclosed-encrypted-server-held-beta",
  ].join("|");
}

export function giveawayRulesHash(
  outcome: GiveawayUnclaimedOutcome,
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  return Array.from(sha256(new TextEncoder().encode(giveawayRulesText(outcome, version))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Decrypt is allowed exactly once, only from opened to revealed. */
export function canDecryptGiveaway(state: GiveawayCustodyState): boolean {
  return state === "opened";
}
