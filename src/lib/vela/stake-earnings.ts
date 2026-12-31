// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Honest staking earnings counter math.
 *
 * SolPortal does not store a cost basis for LST positions, so a lifetime
 * "earned so far" figure would be invented. The counter therefore shows the
 * real staked value plus an estimated accrual since the counter first saw
 * the position on this device, each position weighted at its own APY. The
 * estimate persists locally per wallet across leave/return; it resets when
 * a position is unstaked or its size really changes. Unread values stay
 * unread: a partial total is flagged partial, and a missing APY yields no
 * estimate at all rather than a measured-looking zero. Rewards vary, never
 * guaranteed.
 */
export interface StakePositionInput {
  /** Stable position identity (LST mint / Practice symbol); counter key. */
  id?: string;
  /** Current SOL value of this position, or null when unread. */
  solValue: number | null;
  /** This position's own variable APY percent, or null when unavailable. */
  apyPct: number | null;
}

export interface StakeEarnings {
  /** Sum of readable position values; null when nothing is readable. */
  stakedSol: number | null;
  /** True when some held position could not be valued. */
  partial: boolean;
  /** Estimated SOL accrued since the screen opened; null when no APY is known. */
  accruedSol: number | null;
  /** Estimated SOL per year across positions with a known APY; null when none. */
  yearlySol: number | null;
  /** True when a valued position has no APY, so the estimate is incomplete. */
  estimatePartial: boolean;
}

const SECONDS_PER_YEAR = 365.25 * 24 * 3600;

function clean(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

export function stakeEarnings(input: {
  positions: StakePositionInput[];
  elapsedSeconds: number;
}): StakeEarnings {
  const elapsed =
    Number.isFinite(input.elapsedSeconds) && input.elapsedSeconds > 0 ? input.elapsedSeconds : 0;
  let stakedSol: number | null = null;
  let partial = false;
  let yearlySol: number | null = null;
  let estimatePartial = false;
  for (const position of input.positions) {
    const value = clean(position.solValue);
    if (value === null) {
      partial = true;
      continue;
    }
    stakedSol = (stakedSol ?? 0) + value;
    const apy = clean(position.apyPct);
    if (apy === null || apy === 0) {
      if (value > 0) estimatePartial = true;
      continue;
    }
    yearlySol = (yearlySol ?? 0) + value * (apy / 100);
  }
  const accruedSol = yearlySol !== null ? (yearlySol * elapsed) / SECONDS_PER_YEAR : null;
  return { stakedSol, partial, accruedSol, yearlySol, estimatePartial };
}

/** One position's local counter record. Device-only estimate, never money. */
export interface StakeCounterRecord {
  startedAt: number;
  accruedSol: number;
  lastSeenAt: number;
  lastSolValue: number;
}

export type StakeCounterLedger = Record<string, StakeCounterRecord>;

export function stakeCounterKey(scope: string): string {
  return `solportal:stake-counter:v1:${scope}`;
}

/** Junk-tolerant parse: anything malformed drops that record, never throws. */
export function parseStakeCounter(raw: string | null, nowMs: number = Date.now()): StakeCounterLedger {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const ledger: StakeCounterLedger = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const r = value as Record<string, unknown>;
      const nums = [r.startedAt, r.accruedSol, r.lastSeenAt, r.lastSolValue];
      if (
        nums.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) &&
        (r.startedAt as number) <= nowMs + 60_000 &&
        (r.lastSeenAt as number) <= nowMs + 60_000 &&
        (r.accruedSol as number) <= (r.lastSolValue as number)
      ) {
        ledger[id] = {
          startedAt: r.startedAt as number,
          accruedSol: r.accruedSol as number,
          lastSeenAt: r.lastSeenAt as number,
          lastSolValue: r.lastSolValue as number,
        };
      }
    }
    return ledger;
  } catch {
    return {};
  }
}

/**
 * Advance the persistent counter to `nowMs`. Accrues each readable position
 * at its own APY since it was last seen — including time away from the
 * screen. A position that vanished (unstaked) is dropped; a size change
 * beyond drift (>2% and >0.001 SOL) resets that position's counter, since
 * the old accrual no longer describes the new stake. Unread value or
 * missing APY pauses accrual without wiping it. Clock skew accrues zero.
 */
export function advanceStakeCounter(
  ledger: StakeCounterLedger,
  positions: StakePositionInput[],
  nowMs: number,
): { ledger: StakeCounterLedger; accruedSol: number | null; startedAt: number | null; partial: boolean } {
  const now = Number.isFinite(nowMs) && nowMs > 0 ? nowMs : 0;
  const next: StakeCounterLedger = {};
  let accruedSol: number | null = null;
  let startedAt: number | null = null;
  let partial = false;
  for (const position of positions) {
    const id = position.id;
    if (!id) continue;
    const value = clean(position.solValue);
    const prior = ledger[id];
    if (value === null || value === 0) {
      // Unread keeps the record paused; a true zero is an unstake — drop it.
      if (value === null && prior) {
        next[id] = { ...prior, lastSeenAt: Math.max(prior.lastSeenAt, now) };
        if (prior.accruedSol > 0) partial = true;
      }
      continue;
    }
    const apy = clean(position.apyPct);
    const drift = prior ? Math.abs(value - prior.lastSolValue) : 0;
    // An LST's SOL value appreciates at roughly its APY while away; that
    // growth is earnings, not a resize, so the threshold scales with time.
    const awayYears = prior ? Math.max(0, (now - prior.lastSeenAt) / 1000) / SECONDS_PER_YEAR : 0;
    const appreciation =
      prior && apy !== null ? prior.lastSolValue * (apy / 100) * awayYears * 1.5 : 0;
    const resized =
      prior !== undefined && drift > Math.max(0.001, prior.lastSolValue * 0.02) + appreciation;
    const record: StakeCounterRecord =
      !prior || resized
        ? { startedAt: now, accruedSol: 0, lastSeenAt: now, lastSolValue: value }
        : { ...prior, lastSolValue: value };
    if (prior && !resized && apy !== null && apy > 0) {
      const elapsedSeconds = Math.max(0, (now - prior.lastSeenAt) / 1000);
      record.accruedSol += (value * (apy / 100) * elapsedSeconds) / SECONDS_PER_YEAR;
    }
    record.lastSeenAt = Math.max(record.lastSeenAt, now);
    next[id] = record;
    if (apy !== null && apy > 0) {
      accruedSol = (accruedSol ?? 0) + record.accruedSol;
      startedAt = startedAt === null ? record.startedAt : Math.min(startedAt, record.startedAt);
    } else if (record.accruedSol > 0) {
      partial = true;
    }
  }
  return { ledger: next, accruedSol, startedAt, partial };
}
