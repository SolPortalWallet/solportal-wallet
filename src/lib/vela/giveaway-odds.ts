// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links sealed-spot odds, pure rules (Joe 2026-12-23, Option 2).
 *
 * Rules versioning: v1 envelopes (sealed before weighted odds, including
 * the live drop) keep the legacy uniform spot 30-50 forever — entry,
 * claim and verify all read the version stored on the envelope, and a
 * missing field means v1. New seals are v2 weighted: the one sealed spot
 * is drawn before entry 1 with these range odds (each % is the chance
 * the spot falls in that entry range, ranges sum to 100%, so it always
 * opens by entry 50):
 *   1-10: 1% · 11-15: 5% · 16-20: 7% · 21-25: 10% · 26-30: 15% ·
 *   31-40: 27% · 41-50: 35%   (average opening entry 33.975, ~34)
 * Integer weights per entry (total 1000) keep the draw exact: CSPRNG
 * uint32 with rejection sampling, never modulo-biased.
 */

export const GIVEAWAY_RULES_VERSION_LEGACY = 1;
export const GIVEAWAY_RULES_VERSION_WEIGHTED = 2;
export type GiveawayRulesVersion =
  | typeof GIVEAWAY_RULES_VERSION_LEGACY
  | typeof GIVEAWAY_RULES_VERSION_WEIGHTED;

/** Unknown/missing stored version is legacy: old envelopes predate the field. */
export function giveawayRulesVersionOrLegacy(value: unknown): GiveawayRulesVersion {
  return value === GIVEAWAY_RULES_VERSION_WEIGHTED
    ? GIVEAWAY_RULES_VERSION_WEIGHTED
    : GIVEAWAY_RULES_VERSION_LEGACY;
}

export type GiveawayWeightedBucket = {
  min: number;
  max: number;
  /** Chance the sealed spot falls in this range, whole percent. */
  percent: number;
  /** Integer draw weight for each entry in the range (total 1000). */
  weightPerEntry: number;
};

export const GIVEAWAY_WEIGHTED_BUCKETS: readonly GiveawayWeightedBucket[] = [
  { min: 1, max: 10, percent: 1, weightPerEntry: 1 },
  { min: 11, max: 15, percent: 5, weightPerEntry: 10 },
  { min: 16, max: 20, percent: 7, weightPerEntry: 14 },
  { min: 21, max: 25, percent: 10, weightPerEntry: 20 },
  { min: 26, max: 30, percent: 15, weightPerEntry: 30 },
  { min: 31, max: 40, percent: 27, weightPerEntry: 27 },
  { min: 41, max: 50, percent: 35, weightPerEntry: 35 },
];

export const GIVEAWAY_WEIGHTED_TOTAL_WEIGHT = GIVEAWAY_WEIGHTED_BUCKETS.reduce(
  (sum, bucket) => sum + (bucket.max - bucket.min + 1) * bucket.weightPerEntry,
  0,
); // 1000

export const GIVEAWAY_WEIGHTED_HEADLINE = "Entry 1 can win. Odds rise as it fills.";

/** Odds table as one copy line, en-dashes matching the approved still. */
export const GIVEAWAY_WEIGHTED_ODDS_LINE =
  "Sealed spot odds: 1–10: 1% · 11–15: 5% · 16–20: 7% · 21–25: 10% · 26–30: 15% · 31–40: 27% · 41–50: 35%.";

/** How to read the % — say this exactly wherever the table is shown. */
export const GIVEAWAY_WEIGHTED_ODDS_EXPLAINER =
  "Each % is the chance the one sealed spot falls in that entry range, drawn and locked before entry 1. It always opens by entry 50.";

/** Machine form bound into the hashed rules text (commitment proves the table). */
export const GIVEAWAY_WEIGHTED_ODDS_RULES =
  "odds=weighted:1-10:1,11-15:5,16-20:7,21-25:10,26-30:15,31-40:27,41-50:35";

export function giveawaySpotRange(version: GiveawayRulesVersion): { min: number; max: number } {
  return version === GIVEAWAY_RULES_VERSION_WEIGHTED ? { min: 1, max: 50 } : { min: 30, max: 50 };
}

export function isGiveawaySpot(version: GiveawayRulesVersion, spot: unknown): spot is number {
  const range = giveawaySpotRange(version);
  return Number.isInteger(spot) && (spot as number) >= range.min && (spot as number) <= range.max;
}

/** Map a weight index in [0, 1000) to its sealed spot. Throws outside. */
export function weightedSpotForIndex(index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= GIVEAWAY_WEIGHTED_TOTAL_WEIGHT) {
    throw new Error("weighted index out of range");
  }
  let cursor = index;
  for (const bucket of GIVEAWAY_WEIGHTED_BUCKETS) {
    const bucketWeight = (bucket.max - bucket.min + 1) * bucket.weightPerEntry;
    if (cursor < bucketWeight) return bucket.min + Math.floor(cursor / bucket.weightPerEntry);
    cursor -= bucketWeight;
  }
  throw new Error("weighted index out of range");
}

/**
 * Draw the weighted sealed spot from a CSPRNG uint32 source with
 * rejection sampling: values at/above the largest multiple of the total
 * weight below 2^32 are redrawn, so every weight index is exactly
 * equiprobable (no modulo bias). A source returning junk throws —
 * sealing fails closed rather than guessing a spot.
 */
export function drawWeightedSpot(nextUint32: () => number): number {
  const limit = Math.floor(2 ** 32 / GIVEAWAY_WEIGHTED_TOTAL_WEIGHT) * GIVEAWAY_WEIGHTED_TOTAL_WEIGHT;
  for (;;) {
    const value = nextUint32();
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** 32) {
      throw new Error("weighted draw source out of range");
    }
    if (value < limit) return weightedSpotForIndex(value % GIVEAWAY_WEIGHTED_TOTAL_WEIGHT);
  }
}

/** Per-entry weight for dot/bar shading (0 outside 1-50). */
export function giveawayEntryWeight(spot: number): number {
  const bucket = GIVEAWAY_WEIGHTED_BUCKETS.find((b) => spot >= b.min && spot <= b.max);
  return bucket ? bucket.weightPerEntry : 0;
}

/**
 * Legacy v1 spot draw (uniform 30-50), same rejection-sampling discipline.
 * Only used to redraw a revealed legacy spot before entry 1 on rescue —
 * new seals are always weighted. Never upgrades a legacy envelope.
 */
export function drawLegacySpot(nextUint32: () => number): number {
  const span = 21; // 30..50 inclusive
  const limit = Math.floor(2 ** 32 / span) * span;
  for (;;) {
    const value = nextUint32();
    if (!Number.isInteger(value) || value < 0 || value >= 2 ** 32) {
      throw new Error("legacy draw source out of range");
    }
    if (value < limit) return 30 + (value % span);
  }
}

/** Draw a spot under exactly one rules version. */
export function drawGiveawaySpot(
  version: GiveawayRulesVersion,
  nextUint32: () => number,
): number {
  return version === GIVEAWAY_RULES_VERSION_WEIGHTED
    ? drawWeightedSpot(nextUint32)
    : drawLegacySpot(nextUint32);
}
