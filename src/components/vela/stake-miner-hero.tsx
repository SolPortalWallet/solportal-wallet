// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon miner staking hero (Joe's Design 5 layout, Design 2 character).
 * Contained artwork only — the art never leaves its card. The counter ticks
 * a per-position APY estimate since the screen opened; it never claims a
 * lifetime earned total, because no cost basis is stored. Unread values and
 * missing APYs render as unavailable, never as zero. Rewards vary.
 */
import { useEffect, useState } from "react";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { stakeEarnings, type StakePositionInput } from "@/lib/vela/stake-earnings";

export function StakeMinerHero({
  positions,
  solPriceUsd,
  simulated,
}: {
  positions: StakePositionInput[];
  solPriceUsd: number | null;
  simulated: boolean;
}) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const earnings = stakeEarnings({ positions, elapsedSeconds: elapsed });
  const hasStake = positions.length > 0;
  const price =
    solPriceUsd !== null && Number.isFinite(solPriceUsd) && solPriceUsd > 0 ? solPriceUsd : null;

  return (
    <section aria-label="Solomon mining staking rewards" className="mt-4">
      <div className="relative overflow-hidden rounded-card border border-[#e0b86a]/40 bg-black">
        <img
          src="/more-art/solomon-miner.svg"
          alt="Solomon in a crown and mining helmet, pickaxe striking glowing gold ore beside a cart of gold"
          className="miner-swing block aspect-[688/476] w-full object-cover"
          draggable={false}
        />
        <span aria-hidden="true" className="miner-spark pointer-events-none absolute top-[38%] right-[16%] size-16 rounded-full bg-[radial-gradient(circle,rgb(255_214_130/0.55),transparent_65%)]" />
      </div>

      <div className="mt-3 rounded-card border border-[#e0b86a]/40 bg-surface px-4 py-3">
        <p className="flex items-center gap-2 text-[11px] tracking-[0.18em] text-muted uppercase">
          <span aria-hidden="true" className="size-2 rounded-full bg-[#e0b86a]" />
          {hasStake ? "Estimated earnings · updates live" : "Mining rewards"}
          {simulated ? <span className="tracking-normal normal-case">· Practice simulated</span> : null}
        </p>
        {!hasStake ? (
          <p className="mt-1 text-sm text-muted">
            Stake SOL and Solomon starts mining. The counter estimates earnings at each position&apos;s APY —
            variable, never guaranteed{simulated ? ", and simulated in Practice" : ""}.
          </p>
        ) : earnings.accruedSol === null ? (
          <>
            <p className="mt-1 text-2xl font-semibold text-[#e0b86a]">APY unavailable</p>
            <p className="mt-1 text-xs text-muted tabular-nums">
              {earnings.stakedSol !== null
                ? `Staked value ${earnings.partial ? "at least " : "≈ "}${formatAmt(earnings.stakedSol, 4)} SOL. `
                : "Staked value unavailable right now. "}
              No earnings estimate until an APY loads — rewards vary and are never guaranteed.
            </p>
          </>
        ) : (
          <>
            <p className="mt-1 text-3xl font-semibold text-[#e0b86a] tabular-nums">
              +{formatAmt(earnings.accruedSol, 6)} SOL
            </p>
            <p className="mt-1 text-xs text-muted tabular-nums">
              estimated since you opened this screen
              {price ? ` · ≈ ${formatUsd(earnings.accruedSol * price)}` : ""}
              {earnings.yearlySol !== null
                ? ` · ≈ ${formatAmt(earnings.yearlySol, 4)} SOL/yr at current APYs`
                : ""}
              {earnings.estimatePartial ? " · some positions have no APY, so this estimate is partial" : ""}
            </p>
            <p className="mt-1 text-xs text-muted tabular-nums">
              Staked value {earnings.partial ? "at least " : "≈ "}
              {formatAmt(earnings.stakedSol ?? 0, 4)} SOL
              {earnings.partial ? " (some positions unread)" : ""}. Estimate only — APY is variable, rewards
              vary and are never guaranteed.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
