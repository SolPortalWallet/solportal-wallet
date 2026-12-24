// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links commitment verification, isolated from
 * giveaway-mainnet.ts / drop-test.ts so the entry and Practice pages can
 * recompute in-browser without pulling the commitment crypto into the
 * shared chunk the wallet shell imports (keystore import-cycle guard,
 * scripts/keystore-chunk.test.mjs). Only the lazy entry/Practice routes
 * and server seal code import this module.
 *
 * Verify binds the claimed rulesVersion: the stored rulesHash must equal
 * the hash recomputed for that version, and the commitment must
 * recompute under that version's hash. A legacy commitment displayed as
 * weighted v2 (or the reverse) never verifies as a match.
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
  GIVEAWAY_HELD_OUTCOME,
  GIVEAWAY_MAINNET_CONCURRENT_V2,
  GIVEAWAY_MAINNET_CONCURRENT_LEGACY,
  GIVEAWAY_MAINNET_RANGE_MAX,
  GIVEAWAY_MAINNET_RANGE_MIN,
  GIVEAWAY_PAYOUT_FEE_LAMPORTS,
  type GiveawayMainnetSnapshot,
} from "./giveaway-mainnet.ts";
import {
  GIVEAWAY_RULES_VERSION_LEGACY,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  GIVEAWAY_WEIGHTED_ODDS_RULES,
  isGiveawaySpot,
  type GiveawayRulesVersion,
} from "./giveaway-odds.ts";
import { verifyDropTestCommitmentHex } from "./drop-test-commitment.ts";
import { DROP_TEST_CLAIM_WINDOW_MS, type DropTestSnapshot } from "./drop-test.ts";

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
    `concurrent=${weighted ? GIVEAWAY_MAINNET_CONCURRENT_V2 : GIVEAWAY_MAINNET_CONCURRENT_LEGACY}`,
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

function isKnownRulesVersion(version: GiveawayRulesVersion): boolean {
  return version === GIVEAWAY_RULES_VERSION_LEGACY || version === GIVEAWAY_RULES_VERSION_WEIGHTED;
}

/**
 * Mainnet entry-page Verify button path: the reveal must verify under
 * the rules version the snapshot claims (and whose odds table the page
 * shows). The stored rulesHash must equal that version's recomputed
 * hash — never recompute with the stored hash alone.
 */
export function verifyGiveawayMainnetSnapshot(
  snapshot: Pick<GiveawayMainnetSnapshot, "id" | "commitment" | "rulesHash" | "rulesVersion" | "reveal">,
): boolean {
  if (!snapshot.reveal || !isKnownRulesVersion(snapshot.rulesVersion)) return false;
  if (snapshot.rulesHash !== mainnetRulesHash(snapshot.rulesVersion)) return false;
  return verifyGiveawayMainnetCommitment(
    snapshot.id,
    snapshot.reveal.winningEntry,
    snapshot.reveal.salt,
    snapshot.commitment,
    snapshot.rulesVersion,
  );
}

/** Legacy v1 Practice rules text, byte-identical for older envelopes. */
export const DROP_TEST_RULES_LEGACY =
  "solportal-drop-test-v1|preset=50|range=30-50|cap=100|expiryMs=600000|claimWindowMs=120000|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation";

/** New Practice seeds: weighted v2, odds table bound into the hash. */
export const DROP_TEST_RULES =
  `solportal-drop-test-v2|preset=50|range=1-50|${GIVEAWAY_WEIGHTED_ODDS_RULES}|cap=100|expiryMs=600000|claimWindowMs=120000|no-prize|free-entry|one-entry-per-person-rule|no-take-back-after-first-entry|expiry=rollover-simulation`;

/**
 * Practice rules text bound into rulesHash. The harness variant binds
 * the claim window and the deterministic-seed flag, but never the
 * winning entry value itself: a public rules hash containing it could
 * be brute-forced over 1..50. The commitment binds winningEntry + salt.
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

export function dropTestRulesHash(
  claimWindowMs: number = DROP_TEST_CLAIM_WINDOW_MS,
  harness = false,
  version: GiveawayRulesVersion = GIVEAWAY_RULES_VERSION_WEIGHTED,
): string {
  return Array.from(sha256(new TextEncoder().encode(dropTestRules(claimWindowMs, harness, version))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Practice Verify button path: same binding, with the expected hash
 * recomputed from the claimed version plus the snapshot's claim window
 * and harness flag.
 */
export function verifyDropTestSnapshotCommitment(
  snapshot: Pick<
    DropTestSnapshot,
    "id" | "commitment" | "rulesHash" | "rulesVersion" | "claimWindowMs" | "harness" | "reveal"
  >,
): boolean {
  if (!snapshot.reveal || !isKnownRulesVersion(snapshot.rulesVersion)) return false;
  const expectedRulesHash = dropTestRulesHash(snapshot.claimWindowMs, snapshot.harness, snapshot.rulesVersion);
  if (snapshot.rulesHash !== expectedRulesHash) return false;
  if (!isGiveawaySpot(snapshot.rulesVersion, snapshot.reveal.winningEntry)) return false;
  return verifyDropTestCommitmentHex(
    snapshot.id,
    snapshot.reveal.winningEntry,
    snapshot.reveal.salt,
    snapshot.commitment,
    expectedRulesHash,
  );
}
