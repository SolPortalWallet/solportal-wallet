// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GRAM staking screen (Telegram, verified + unlocked phrase wallet only — the
 * GRAM actions gate mounts it, the client and session signer re-check).
 * Tonstakers tsTON, stake + best-rate unstake only. No APY, no SolPortal fee,
 * proven balances only (unknown is —, never 0), review before the one
 * broadcast, unknown never resent.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { formatGovernanceFee, formatStakingRate, unstakePending, unstakePendingRecoveryAvailable, type GramStakingRead } from "@/lib/vela/gram-staking";
import {
  checkUnstakePending, clearStaleUnstakePending, executeGramStaking, fetchStakingRead, prepareGramStaking,
  refreshStakingLock, type PreparedStaking, type StakingSide,
} from "@/lib/vela/gram-staking-client";
import { formatTon } from "@/lib/vela/ton-parse";
import { parseTonAmount } from "@/lib/vela/ton-send";
import { tonSendLocks } from "@/lib/vela/ton-send-lock";

const GOLD = "border-[#e0b86a]/45 bg-[linear-gradient(180deg,rgba(224,184,106,0.12),rgba(224,184,106,0.03)_55%,rgba(0,0,0,0.35))] shadow-[inset_0_1px_0_rgba(240,205,132,0.25)]";

export function TonGramStaking({ from, onDone, onBusyChange }: { from: string; onDone?: () => void; /** True while reading/signing/submitting: the sheet must not close. */ onBusyChange?: (busy: boolean) => void }) {
  const [read, setRead] = useState<GramStakingRead | null | undefined>(undefined);
  const [side, setSide] = useState<StakingSide>("stake");
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState<PreparedStaking | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [locked, setLocked] = useState(() => tonSendLocks.read(from).locked);
  const [pending, setPending] = useState(() => unstakePending.read(from));
  const gate = useRef(false);

  useEffect(() => {
    onBusyChange?.(busy !== null);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const load = useCallback(async () => { setRead(await fetchStakingRead(from)); }, [from]);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<void>) {
    if (gate.current) return; // double-tap gate, across review and confirm
    gate.current = true;
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Nothing was sent."); }
    finally { gate.current = false; setBusy(null); setLocked(tonSendLocks.read(from).locked); }
  }
  const doReview = () => run(async () => {
    const parsed = parseTonAmount(amount);
    if (!parsed) throw new Error(side === "stake" ? "Enter GRAM to stake, 1 to 25." : "Enter tsTON to unstake, at least 0.01.");
    setBusy("Reading Tonstakers fresh…");
    setReview(await prepareGramStaking({ from, side, amount: parsed }));
  });
  const doConfirm = () => run(async () => {
    if (!review) return;
    setBusy("Re-reading the pool, then signing…");
    const r = await executeGramStaking({ ...review, onPhase: (p) => setBusy(p === "sending" ? "Sending once…" : p.startsWith("confirming") ? "Waiting for chain proof… do not send again." : "Signing…") });
    setReview(null);
    setResult(
      r.status === "minted" ? "Staked. tsTON is in your wallet."
      : r.status === "queued" ? "Unstake pending at the best rate: your tsTON left the wallet and no re-mint was seen across two chain checks. SolPortal has not directly confirmed the withdrawal NFT here — if one arrives, do not transfer or sell it, that gives the claim away. Payout is round-driven, usually within about 18 hours, not promised."
      : r.status === "reminted" ? "Tonstakers refused the unstake and re-minted your tsTON. No payout was made."
      : r.status === "bounced" ? "The contract refused it and the GRAM bounced back, minus network fees."
      : r.status === "failed" ? "The wallet processed the message but nothing went out. Check activity before trying again."
      : "Not confirmed yet. It may still land — it will never be resent. Refresh TON activity below.",
    );
    setPending(unstakePending.read(from));
    onDone?.();
    await load();
  });

  return (
    <div className="pb-[max(1.25rem,env(safe-area-inset-bottom))]" data-testid="ton-gram-staking">
      <div className={`rounded-card border-2 px-4 py-4 ${GOLD}`}>
        <p className="text-[11px] font-black tracking-[0.24em] text-[#e0b86a] uppercase">Tonstakers · tsTON</p>
        <h2 className="mt-1 text-2xl font-black text-white">Stake GRAM. Hold tsTON.</h2>
        <p className="mt-2 text-sm leading-relaxed font-bold text-[#f3e3bd]/90">
          {read === undefined ? "Reading the live pool…" : read === null ? "Pool unavailable right now — rate —, tsTON —. Nothing is guessed."
            : <>Live rate <span className="text-[#e0b86a]">{formatStakingRate(read.pool)} GRAM per tsTON</span> · your tsTON {formatTon(read.tsTonUnits)} · Tonstakers takes {formatGovernanceFee(read.pool)} of rewards (read live, can change) · SolPortal fee $0</>}
        </p>
      </div>

      {pending ? (
        <div className="mt-3 rounded-card border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-4 py-3" data-testid="ton-unstake-pending">
          <p className="text-sm font-black">Best-rate unstake pending</p>
          <p className="mt-1 text-xs leading-relaxed font-bold text-[#f3e3bd]/85">Pending check, not a confirmed NFT: SolPortal saw the tsTON leave with no re-mint. If a withdrawal NFT arrived, do not transfer or sell it. Payout is round-driven, usually within about 18 hours, not promised. This clears only when a payout from the recorded collection is proven, and a second unstake waits until then.</p>
          <button type="button" className="mt-2 min-h-11 text-sm font-black text-[#e0b86a]" onClick={() => void run(async () => { setBusy("Checking for the payout…"); const s = await checkUnstakePending(from); setPending(s === "pending" ? unstakePending.read(from) : null); if (s === "paid") { setResult("Withdrawal paid in GRAM."); onDone?.(); } })}>
            Check for payout
          </button>
          {unstakePendingRecoveryAvailable(pending, Date.now()) ? (
            <button type="button" className="mt-1 block min-h-11 text-left text-sm font-black text-[#e0b86a]" data-testid="ton-unstake-clear-stale" onClick={() => void run(async () => { setBusy("Checking the chain once more…"); const s = await clearStaleUnstakePending(from); setPending(s === "pending" ? unstakePending.read(from) : null); if (s === "paid") setResult("Withdrawal paid in GRAM."); else if (s === "cleared") setResult("Pending record cleared. Check your GRAM and tsTON activity before unstaking again."); else if (s === "pending") setError("Couldn't check the chain right now. Nothing was cleared."); })}>
              No payout found after 3 days — I checked my activity, clear this pending record
            </button>
          ) : null}
        </div>
      ) : null}
      {locked ? (
        <div className="mt-3 rounded-card border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-4 py-3" data-testid="ton-staking-locked">
          <p className="text-sm font-black">An earlier TON message is unconfirmed.</p>
          <p className="mt-1 text-xs font-bold text-[#f3e3bd]/85">It will never be resent. Refresh checks the chain; only chain proof unlocks.</p>
          <button type="button" className="mt-2 min-h-11 text-sm font-black text-[#e0b86a]" onClick={() => void run(async () => { setBusy("Checking TON activity…"); const s = await refreshStakingLock(from); if (s !== "cleared") setError(s === "corrupt" ? "The safety lock on this device can't be read. Check TON activity in Send first." : "Still unconfirmed on chain. Wait, then refresh again."); })}>
            Refresh TON activity
          </button>
        </div>
      ) : null}

      {!review ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="Stake or unstake">
            {(["stake", "unstake"] as const).map((s) => (
              <button key={s} type="button" data-testid={`ton-staking-${s}`} aria-pressed={side === s}
                onClick={() => { setSide(s); setAmount(""); setResult(null); }}
                className={`h-12 rounded-full border-2 text-base font-black capitalize ${side === s ? "border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border-line bg-surface"}`}>
                {s === "stake" ? "Stake" : "Unstake"}
              </button>
            ))}
          </div>
          <label className="mt-3 block text-[11px] font-black tracking-[0.2em] text-[#e0b86a] uppercase" htmlFor="gram-staking-amount">
            {side === "stake" ? "GRAM to stake · 1–25" : "tsTON to unstake · up to 25 GRAM of value"}
          </label>
          <input id="gram-staking-amount" data-testid="ton-staking-amount" inputMode="decimal" autoComplete="off"
            value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={side === "stake" ? "1" : "0.01"}
            className="mt-1 h-14 w-full rounded-xl border-2 border-[#e0b86a]/45 bg-black/40 px-4 text-xl font-black text-white outline-none focus:border-[#e0b86a]" />
          <p className="mt-2 text-xs leading-relaxed font-bold text-muted">
            {side === "stake"
              ? "Plus a 1 GRAM reserve the contract holds for gas — most of it returns, not an exact amount. First stake deploys your tsTON wallet."
              : "Best rate only. 1.05 GRAM reserve attached, most returns. A withdrawal NFT should arrive; payout usually within about 18 hours, not promised."}
          </p>
          <button type="button" data-testid="ton-staking-review" disabled={Boolean(busy) || locked} onClick={() => void doReview()}
            className="mt-3 h-14 w-full rounded-full bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-base font-black text-black shadow-[0_4px_24px_rgba(224,184,106,0.35)] disabled:opacity-40">
            {busy ?? "Review fresh rate"}
          </button>
        </>
      ) : (
        <div className={`mt-3 rounded-card border-2 px-4 py-4 ${GOLD}`} data-testid="ton-staking-confirm">
          <p className="text-lg font-black text-white">
            {review.side === "stake"
              ? <>Stake {formatTon(review.amount.toString())} GRAM → about {formatTon(review.estimated.toString())} tsTON</>
              : <>Unstake {formatTon(review.amount.toString())} tsTON · about {formatTon(review.estimated.toString())} GRAM of value now</>}
          </p>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed font-bold text-[#f3e3bd]/90">
            <li>Estimated at the live rate {formatStakingRate(review.read.pool)} GRAM/tsTON. The rate can move before it lands. No yield is promised.</li>
            <li>{review.side === "stake" ? "Sends stake + 1 GRAM reserve exactly; most of the reserve returns." : "Sends a 1.05 GRAM reserve; most returns. Withdrawal NFT, round-driven payout, usually within about 18 hours, not promised. Never transfer or sell that NFT."}</li>
            <li>Beta cap 25 GRAM{review.side === "unstake" ? " of value" : ""}. SolPortal fee $0. Tonstakers takes {formatGovernanceFee(review.read.pool)} of rewards, read live.</li>
            <li>The pool is re-read right before signing. Halted, closed or changed contracts refuse.</li>
          </ul>
          <button type="button" data-testid="ton-staking-confirm-button" disabled={Boolean(busy)} onClick={() => void doConfirm()}
            className="mt-3 h-14 w-full rounded-full bg-[linear-gradient(180deg,#f0cd84_0%,#e0b86a_55%,#c99a48_100%)] text-base font-black text-black disabled:opacity-40">
            {busy ?? (review.side === "stake" ? "Confirm stake" : "Confirm best-rate unstake")}
          </button>
          <button type="button" className="mt-1 min-h-11 w-full text-sm font-black text-[#e0b86a]" disabled={Boolean(busy)} onClick={() => setReview(null)}>Back</button>
        </div>
      )}

      {error ? <p className="mt-3 text-sm font-black text-red-300" data-testid="ton-staking-error">{error}</p> : null}
      {result ? <p className="mt-3 rounded-card border border-[#e0b86a]/40 bg-[#e0b86a]/10 px-4 py-3 text-sm font-bold" data-testid="ton-staking-result">{result}</p> : null}
      <p className="mt-4 text-[11px] leading-relaxed text-muted">
        Tonstakers is a third-party protocol on the TON network, not SolPortal custody — your GRAM goes to their pool and tsTON is your claim. Their admins hold real power, including an upgrade/any-message role that is set today, and the rewards share can change. SolPortal is open beta and not independently audited. Start small. Stakes and unstakes are final.
      </p>
    </div>
  );
}
