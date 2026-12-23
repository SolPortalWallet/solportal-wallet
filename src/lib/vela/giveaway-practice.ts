// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links Practice/fake surface rules, pure. No SolPortal fee
 * (Joe 2026-12-22), no real prize, no signing or sending here. Real
 * prizes stay flag-off until written NJ counsel clearance; removing the
 * fee does not remove that gate. Encrypted server-held secret in the
 * real design is disclosed custody — never call it non-custodial, safe,
 * or audited.
 */
import {
  GIVEAWAY_MAX_PRIZE_LAMPORTS,
  GIVEAWAY_MIN_PRIZE_LAMPORTS,
} from "./giveaway-custody.ts";
import {
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_HEADLINE,
  GIVEAWAY_WEIGHTED_ODDS_EXPLAINER,
  GIVEAWAY_WEIGHTED_ODDS_LINE,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";

/** Ask-only follow line. Entry is never gated on following and follow is never verified. */
export const GIVEAWAY_FOLLOW_ASK =
  "Follow @SolPortalWallet on X if you want updates. Following is not required to enter and is never checked.";

export const GIVEAWAY_FOLLOW_URL = "https://x.com/SolPortalWallet";

const GIVEAWAY_PRACTICE_RULES_TAIL = [
  "Winner gets the full prize or $0. SolPortal fee: 0 — no fee.",
  "18+ US invited. Void where barred.",
  "Same-browser winner claim.",
  "After entry 1: no cancel, no take-back.",
  "Practice test only — no real prize is live.",
] as const;

/** Practice mirrors new weighted seals (Joe Option 2, 2026-12-23). */
export const GIVEAWAY_PRACTICE_RULES = [
  "Free entry. No purchase, follow, or connect helps.",
  "One entry per person. Bots void.",
  `One sealed entry spot opens it, locked before entry 1. ${GIVEAWAY_WEIGHTED_HEADLINE}`,
  GIVEAWAY_WEIGHTED_ODDS_LINE,
  GIVEAWAY_WEIGHTED_ODDS_EXPLAINER,
  ...GIVEAWAY_PRACTICE_RULES_TAIL,
] as const;

/** Older Practice envelopes keep their sealed legacy wording. */
export const GIVEAWAY_PRACTICE_RULES_LEGACY = [
  "Free entry. No purchase, follow, or connect helps.",
  "One entry per person. Bots void.",
  "One sealed entry spot 30-50 opens it, locked before entry 1.",
  "Entries 1-29 cannot open it.",
  ...GIVEAWAY_PRACTICE_RULES_TAIL,
] as const;

export function giveawayPracticeRules(version: GiveawayRulesVersion): readonly string[] {
  return version === GIVEAWAY_RULES_VERSION_WEIGHTED
    ? GIVEAWAY_PRACTICE_RULES
    : GIVEAWAY_PRACTICE_RULES_LEGACY;
}

/**
 * Parse a Practice prize amount to exact lamports. Accepts ".01" style,
 * at most 9 decimal places, no exponent, no surrounding spaces. Returns
 * null outside 0.001-0.1 SOL so a typo can never widen the caps.
 */
export function parseGiveawayPrizeSol(value: string): bigint | null {
  if (!/^(?:\d+(?:\.\d{0,9})?|\.\d{1,9})$/.test(value)) return null;
  const [wholeRaw, fracRaw = ""] = value.split(".");
  const whole = wholeRaw === "" ? 0n : BigInt(wholeRaw);
  const frac = BigInt((fracRaw + "000000000").slice(0, 9));
  const lamports = whole * 1_000_000_000n + frac;
  if (lamports < GIVEAWAY_MIN_PRIZE_LAMPORTS || lamports > GIVEAWAY_MAX_PRIZE_LAMPORTS) return null;
  return lamports;
}

export function formatGiveawaySol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Sender Review-seal summary lines. Fee row is exactly 0, never a percent. */
export function giveawaySenderSummary(prizeLamports: bigint): string[] {
  const prize = formatGiveawaySol(prizeLamports);
  return [
    `Prize: ${prize} SOL`,
    "Min 0.001 · Max 0.1 SOL / $25",
    "SolPortal fee: 0 — no fee",
    `Sender total: ${prize} SOL (prize only)`,
    "Winner gets full prize, pays $0",
    "Opens by entry 50 · one sealed spot",
    GIVEAWAY_WEIGHTED_HEADLINE,
    "Odds: 1–10: 1% · 41–50: 35%",
    "Claim window: 48 hours",
    "After entry 1: no cancel, no take-back",
  ];
}

/** Take-back is allowed only before the first counted entry. */
export function decideGiveawayTakeBack(countedEntries: number): boolean {
  return Number.isInteger(countedEntries) && countedEntries === 0;
}
