// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon miner staking hero (Joe's Design 5 layout; character is the real
 * golden dragon Solomon — the human king miner shipped in #553 was wrong).
 * Contained artwork only — the art never leaves its card. The counter is a
 * per-position APY estimate since the counter first saw the position on
 * this device, persisted locally per wallet across leave/return; it never
 * claims a lifetime earned total, because no cost basis is stored. It
 * resets when a position is unstaked or really resized. Unread values and
 * missing APYs render as unavailable, never as zero. Rewards vary.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import {
  advanceStakeCounter,
  parseStakeCounter,
  stakeCounterKey,
  stakeEarnings,
  type StakeCounterLedger,
  type StakePositionInput,
} from "@/lib/vela/stake-earnings";

export function StakeMinerHero({
  positions,
  solPriceUsd,
  simulated,
  counterScope,
  counterReady = true,
}: {
  positions: StakePositionInput[];
  solPriceUsd: number | null;
  simulated: boolean;
  /** Wallet identity the local counter persists under. */
  counterScope: string;
  /**
   * False until holdings are proven loaded for this wallet. While false the
   * counter never advances or writes: an empty first render is "not read
   * yet", not "unstaked", and must not wipe the saved record.
   */
  counterReady?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [artFailed, setArtFailed] = useState(false);
  const ledgerRef = useRef<StakeCounterLedger | null>(null);
  const scopeRef = useRef(counterScope);
  if (ledgerRef.current === null || scopeRef.current !== counterScope) {
    scopeRef.current = counterScope;
    try {
      ledgerRef.current =
        typeof window === "undefined"
          ? {}
          : parseStakeCounter(window.localStorage.getItem(stakeCounterKey(counterScope)));
    } catch {
      ledgerRef.current = {};
    }
  }
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const positionsKey = positions.map((p) => `${p.id ?? ""}:${p.solValue}:${p.apyPct}`).join("|");
  const counter = useMemo(() => {
    if (!counterReady) {
      return { ledger: ledgerRef.current ?? {}, accruedSol: null, startedAt: null, partial: false };
    }
    const advanced = advanceStakeCounter(ledgerRef.current ?? {}, positions, now);
    ledgerRef.current = advanced.ledger;
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(stakeCounterKey(counterScope), JSON.stringify(advanced.ledger));
      }
    } catch {
      // Storage full/blocked: counter still ticks for this visit.
    }
    return advanced;
    // positionsKey is the value-identity of positions; now drives the tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionsKey, now, counterScope, counterReady]);

  const earnings = stakeEarnings({ positions, elapsedSeconds: 0 });
  const hasStake = positions.length > 0;
  const price =
    solPriceUsd !== null && Number.isFinite(solPriceUsd) && solPriceUsd > 0 ? solPriceUsd : null;
  const accrued = counter.accruedSol;
  const since =
    counter.startedAt !== null
      ? new Date(counter.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
      : null;

  return (
    <section aria-label="Solomon mining staking rewards" className="mt-4">
      <div className="relative overflow-hidden rounded-card border border-[#e0b86a]/40 bg-[radial-gradient(120%_90%_at_100%_0%,rgb(224_184_106/0.28),transparent_60%),linear-gradient(160deg,#241c10,#14110c_55%,#0f0f11)]">
        {artFailed ? (
          <div className="grid aspect-[688/476] w-full place-items-center px-6 text-center">
            <span className="font-serif text-2xl tracking-wide text-[#f3e3bd]">Solomon is mining</span>
          </div>
        ) : (
          <img
            src="/more-art/solomon-miner-v2.svg"
            alt="Solomon, the golden dragon, in a crown and mining helmet with a lit headlamp, pickaxe striking glowing gold ore beside a cart of gold"
            className="block aspect-[688/476] w-full origin-[62%_42%] scale-[1.04] object-cover"
            draggable={false}
            onError={() => setArtFailed(true)}
            ref={(node) => {
              if (node?.complete && node.currentSrc && node.naturalWidth === 0) setArtFailed(true);
            }}
          />
        )}
        <span aria-hidden="true" className="pointer-events-none absolute top-[38%] right-[16%] size-16 rounded-full bg-[radial-gradient(circle,rgb(255_214_130/0.55),transparent_65%)] opacity-25" />
      </div>

      <div className="mt-3 rounded-card border border-[#e0b86a]/40 bg-surface px-4 py-3">
        <p className="flex items-center gap-2 text-[11px] tracking-[0.18em] text-muted uppercase">
          <span aria-hidden="true" className="size-2 rounded-full bg-[#e0b86a]" />
          {hasStake ? "Estimated earnings · updates live" : "Mining rewards"}
          {simulated ? <span className="tracking-normal normal-case">· Practice simulated</span> : null}
        </p>
        {!counterReady ? (
          <p className="mt-1 text-sm text-muted">Reading your stake…</p>
        ) : !hasStake ? (
          <p className="mt-1 text-sm text-muted">
            Stake SOL and Solomon starts mining. The counter estimates earnings at each position&apos;s APY —
            variable, never guaranteed{simulated ? ", and simulated in Practice" : ""}.
          </p>
        ) : accrued === null ? (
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
              {counter.partial ? "at least " : "+"}
              {formatAmt(accrued, 6)} SOL
            </p>
            <p className="mt-1 text-xs text-muted tabular-nums">
              estimated{since ? ` since ${since}` : ""} · saved on this device, keeps counting while
              you&apos;re away
              {price ? ` · ≈ ${formatUsd(accrued * price)}` : ""}
              {earnings.yearlySol !== null
                ? ` · ≈ ${formatAmt(earnings.yearlySol, 4)} SOL/yr at current APYs`
                : ""}
              {earnings.estimatePartial ? " · some positions have no APY, so this estimate is partial" : ""}
            </p>
            <p className="mt-1 text-xs text-muted tabular-nums">
              Staked value {earnings.partial ? "at least " : "≈ "}
              {formatAmt(earnings.stakedSol ?? 0, 4)} SOL
              {earnings.partial ? " (some positions unread)" : ""}. Estimate only, resets if you unstake or
              resize — APY is variable, rewards vary and are never guaranteed.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
