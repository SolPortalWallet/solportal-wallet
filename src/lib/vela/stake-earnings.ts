// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Honest staking earnings counter math.
 *
 * SolPortal does not store a cost basis for LST positions, so a lifetime
 * "earned so far" figure would be invented. The counter therefore shows the
 * real staked value plus an estimated accrual since the screen opened, each
 * position weighted at its own APY. Unread values stay unread: a partial
 * total is flagged partial, and a missing APY yields no estimate at all
 * rather than a measured-looking zero. Rewards vary, never guaranteed.
 */
export interface StakePositionInput {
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
