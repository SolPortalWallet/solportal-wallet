// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BNB PancakeSwap swap panel (Joe, 2027-01-01): BNB <-> pinned
 * BEP-20 five, direct on PancakeSwap V3, 0.85% separate fee leg.
 * Mainnet: amount -> prepare (one state read + simulation) ->
 * full review ledger -> swipe -> approve/swap/fee legs to proven
 * receipts. Practice: simulated quote from real displayed prices,
 * caps removed, nothing broadcasts, truthful copy. Lazy-loaded
 * from sheets.tsx so mainnet signing code stays out of startup.
 */
import { useEffect, useRef, useState } from "react";
import {
  bnbSwapLockPending, errText, prepareBnbSwap, recoverBnbSwapLock, resumeBnbSwap,
  signAndSendBnbSwap, type PreparedBnbSwap,
} from "@/lib/vela/mainnet";
import { formatBnb, parseBnb } from "@/lib/vela/eth-send";
import { practiceBnbSwapQuote, type BnbSwapDirection } from "@/lib/vela/bnb-swap";
import { formatUnits, parseUnits } from "@/lib/vela/spl-send";
import { otherEcosystemCoin, type OtherEcosystemCoinId } from "@/lib/vela/other-ecosystem-registry";
import { Overlay, PrimaryButton, GhostButton } from "@/components/vela/ui";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { useVela } from "@/lib/vela/store";

export type BnbSwapAssetId = "bsc.usdt" | "bsc.usdc" | "bsc.aster" | "bsc.cake" | "bsc.twt";

type Stage =
  | { kind: "form" }
  | { kind: "preparing" }
  | { kind: "review"; prepared: PreparedBnbSwap }
  | { kind: "sending"; hash: string | null }
  | { kind: "done"; hash: string }
  | { kind: "practice-review"; amountInUnits: bigint; quotedOutUnits: bigint; minOutUnits: bigint; feeUnits: bigint }
  | { kind: "practice-done"; text: string };

export function BnbSwapPanel({ assetId, direction: initialDirection, practice }: {
  assetId: BnbSwapAssetId;
  direction: BnbSwapDirection;
  practice: boolean;
}) {
  const setSheet = useVela((state) => state.setSheet);
  const coin = otherEcosystemCoin(assetId as OtherEcosystemCoinId);
  const [direction, setDirection] = useState<BnbSwapDirection>(initialDirection);
  const [amount, setAmount] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const [resumePending, setResumePending] = useState(false);
  const [resumeFailed, setResumeFailed] = useState(false);
  const [recoveryChecked, setRecoveryChecked] = useState(false);
  const [recoveryAck, setRecoveryAck] = useState(false);
  const busyRef = useRef(false);
  const buy = direction === "bnb-to-coin";
  const symbol = coin?.symbol ?? assetId;
  const inSymbol = buy ? "BNB" : symbol;
  const outSymbol = buy ? symbol : "BNB";

  useEffect(() => {
    if (!practice) setResumePending(bnbSwapLockPending());
  }, [practice]);

  if (!coin) return null;
  const close = () => { if (!busyRef.current) setSheet(null); };

  const parseAmount = (): bigint | null => {
    const units = buy ? parseBnb(amount) : parseUnits(amount.trim(), 18);
    return units !== null && units > 0n ? units : null;
  };

  const review = async () => {
    const units = parseAmount();
    if (units === null) { setError(`Enter a ${inSymbol} amount above zero.`); return; }
    setError(null);
    if (practice) {
      setStage({ kind: "preparing" });
      try {
        const res = await fetch(`/api/bnb-send-price?asset=${encodeURIComponent(assetId)}`, { cache: "no-store" });
        const body = res.ok ? (await res.json()) as {
          quotes?: Array<{ bnbUsd?: number }>;
          stableQuotes?: Array<{ assetId?: string; usd?: number }>;
        } : null;
        const bnbUsd = body?.quotes?.find((q) => typeof q.bnbUsd === "number" && q.bnbUsd > 0)?.bnbUsd ?? null;
        const coinUsd = body?.stableQuotes?.find((q) => q.assetId === assetId && typeof q.usd === "number" && q.usd > 0)?.usd ?? null;
        const quote = practiceBnbSwapQuote({ direction, amountInUnits: units, bnbUsd, coinUsd });
        if (!quote) throw new Error("No fresh practice price right now, so the simulated swap is paused.");
        setStage({ kind: "practice-review", amountInUnits: units, ...quote });
      } catch (e) {
        setStage({ kind: "form" });
        setError(e instanceof Error ? e.message : "Practice quote failed.");
      }
      return;
    }
    setStage({ kind: "preparing" });
    try {
      const prepared = await prepareBnbSwap({
        assetId, direction, amountInUnits: units, expiresAtMs: Date.now() + 300_000,
      });
      setStage({ kind: "review", prepared });
    } catch (e) {
      setStage({ kind: "form" });
      setError(errText(e));
    }
  };

  const send = async (prepared: PreparedBnbSwap) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setStage({ kind: "sending", hash: null });
    try {
      const hash = await signAndSendBnbSwap(prepared, (h) => setStage({ kind: "sending", hash: h }));
      setStage({ kind: "done", hash });
    } catch (e) {
      setStage({ kind: "form" });
      setError(errText(e));
      setResumePending(bnbSwapLockPending());
    } finally {
      busyRef.current = false;
    }
  };

  const resume = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setStage({ kind: "sending", hash: null });
    try {
      const hash = await resumeBnbSwap();
      if (hash) setStage({ kind: "done", hash });
      else { setStage({ kind: "form" }); setResumePending(false); }
      setResumeFailed(false);
    } catch (e) {
      setStage({ kind: "form" });
      setError(errText(e));
      setResumePending(bnbSwapLockPending());
      setResumeFailed(true);
    } finally {
      busyRef.current = false;
    }
  };

  const recover = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      const recovered = await recoverBnbSwapLock();
      if (recovered) {
        setResumePending(false);
        setResumeFailed(false);
        setRecoveryChecked(false);
        setRecoveryAck(false);
      } else {
        setError("Chain proof doesn't allow a manual unlock yet. Resume the previous swap instead, or check activity and try again.");
        setResumePending(bnbSwapLockPending());
      }
    } catch (e) {
      setError(errText(e));
      setResumePending(bnbSwapLockPending());
    } finally {
      busyRef.current = false;
    }
  };

  const fmt = (units: bigint, sym: string) =>
    sym === "BNB" ? `${formatBnb(units)} BNB` : `${formatUnits(units, 18)} ${sym}`;

  const rows = (items: Array<{ label: string; value: string; mono?: boolean }>) => (
    <dl className="mt-4 space-y-2.5">
      {items.map((row) => (
        <div key={row.label} className="flex items-start justify-between gap-4">
          <dt className="shrink-0 text-xs font-semibold tracking-wide text-muted uppercase">{row.label}</dt>
          <dd className={`min-w-0 text-right text-sm font-semibold break-words ${row.mono ? "font-mono text-xs break-all" : ""}`}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <Overlay label={`Swap ${inSymbol} to ${outSymbol}`} onClose={close}>
      {practice ? (
        <p className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-[#ffd21f] px-3 py-1.5 font-mono text-[10px] font-black tracking-[0.14em] text-black uppercase">
          <span className="size-1.5 rounded-full bg-black" aria-hidden />
          Practice · simulated · no real money
        </p>
      ) : null}
      <h2 className="text-xl font-black tracking-tight">
        {buy ? `Buy ${symbol} with BNB` : `Sell ${symbol} for BNB`}
      </h2>
      <p className="mt-1 text-sm text-muted">
        {practice
          ? "Simulated PancakeSwap swap at real displayed prices. Practice caps are removed and nothing broadcasts."
          : "Direct on PancakeSwap from your own BNB Chain balance. 0.85% SolPortal fee as a separate transfer after the swap confirms."}
      </p>

      {resumePending && stage.kind === "form" ? (
        <div className="mt-4 rounded-control border border-[#e0b86a]/50 bg-black/40 px-3 py-3">
          <p className="text-sm font-semibold">A previous BNB swap is still finishing.</p>
          <p className="mt-1 text-xs text-muted">Resume drives the same signed legs to completion — nothing is signed or charged twice.</p>
          <PrimaryButton className="mt-3 w-full" onClick={() => void resume()}>Resume previous swap</PrimaryButton>
          {resumeFailed ? (
            <div className="mt-3 border-t border-[#e0b86a]/30 pt-3">
              <p className="text-xs text-muted">
                Only if resume says the record is damaged or the fee leg can no longer land:
                check your BNB Chain activity first. Unlocking clears the stored swap record —
                if the swap landed, its 0.85% fee may stay unpaid.
              </p>
              <label className="mt-2 flex items-start gap-2 text-xs">
                <input type="checkbox" checked={recoveryChecked}
                  onChange={(e) => setRecoveryChecked(e.target.checked)} className="mt-0.5" />
                I checked my BNB Chain activity for that swap.
              </label>
              <label className="mt-2 flex items-start gap-2 text-xs">
                <input type="checkbox" checked={recoveryAck} disabled={!recoveryChecked}
                  onChange={(e) => setRecoveryAck(e.target.checked)} className="mt-0.5" />
                I understand unlocking could leave the swap fee unpaid if it landed.
              </label>
              <GhostButton className="mt-3 w-full" disabled={!recoveryChecked || !recoveryAck}
                onClick={() => void recover()}>
                Unlock BNB swapping
              </GhostButton>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-4 rounded-control border border-danger bg-bg px-3 py-3 text-sm text-danger">{error}</p>
      ) : null}

      {stage.kind === "form" || stage.kind === "preparing" ? (
        <div className="mt-5">
          <div className="flex gap-2" role="group" aria-label="Swap direction">
            <button
              type="button" aria-pressed={buy}
              onClick={() => { setDirection("bnb-to-coin"); setError(null); }}
              className={`min-h-11 flex-1 rounded-control border px-3 text-sm font-bold ${buy ? "border-[#f0cd84] bg-[#e0b86a] text-black" : "border-border bg-surface text-muted"}`}
            >
              BNB → {symbol}
            </button>
            <button
              type="button" aria-pressed={!buy}
              onClick={() => { setDirection("coin-to-bnb"); setError(null); }}
              className={`min-h-11 flex-1 rounded-control border px-3 text-sm font-bold ${!buy ? "border-[#f0cd84] bg-[#e0b86a] text-black" : "border-border bg-surface text-muted"}`}
            >
              {symbol} → BNB
            </button>
          </div>
          <label className="mt-4 block text-xs font-semibold tracking-wide text-muted uppercase" htmlFor="bnb-swap-amount">
            You pay ({inSymbol})
          </label>
          <input
            id="bnb-swap-amount"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.0"
            className="mt-1.5 w-full rounded-control border border-border bg-bg px-3 py-3 text-lg font-bold outline-none focus:border-[#e0b86a]"
          />
          <p className="mt-2 text-xs text-muted">
            {practice
              ? "Practice caps removed. Mainnet beta cap is 1 SOL of value including fee and gas."
              : `Beta cap: ${coin.unitCap.toLocaleString("en-US")} ${symbol} / 0.2 BNB and 1 SOL of value per swap including the 0.85% fee and gas maximums, lower wins.`}
          </p>
          <PrimaryButton className="mt-4 w-full" disabled={stage.kind === "preparing"} onClick={() => void review()}>
            {stage.kind === "preparing" ? "Checking PancakeSwap…" : "Review swap"}
          </PrimaryButton>
          <GhostButton className="mt-2 w-full" onClick={close}>Close</GhostButton>
        </div>
      ) : null}

      {stage.kind === "review" ? (
        <div>
          {rows([
            { label: "You pay", value: fmt(stage.prepared.plan.amountInUnits, inSymbol) },
            { label: "Quote", value: `about ${fmt(stage.prepared.plan.quotedOutUnits, outSymbol)}` },
            { label: "You receive at least", value: `${fmt(stage.prepared.plan.minOutUnits, outSymbol)} (1% slippage floor)` },
            { label: "SolPortal fee", value: `0.85% · ${fmt(stage.prepared.plan.feeUnits, inSymbol)} after the swap confirms` },
            { label: "Gas maximum", value: `${formatBnb(stage.prepared.plan.gasMaxWei)} BNB` },
            { label: "Beta cap", value: stage.prepared.ledger.betaCap },
            { label: "Left in wallet", value: stage.prepared.ledger.leftInWallet },
            { label: "Recipient (you)", value: stage.prepared.from, mono: true },
            { label: "Contract", value: stage.prepared.plan.asset.contract, mono: true },
            { label: "Check", value: stage.prepared.ledger.checkResult },
          ])}
          <p className="mt-4 text-xs text-muted">{stage.prepared.ledger.finality}</p>
          <div className="mt-4">
            <SwipeToConfirm
              label={stage.prepared.ledger.swipeLabel}
              disabled={false}
              onConfirm={() => void send(stage.prepared)}
            />
          </div>
          <GhostButton className="mt-2 w-full" onClick={() => setStage({ kind: "form" })}>Back</GhostButton>
        </div>
      ) : null}

      {stage.kind === "practice-review" ? (
        <div>
          {rows([
            { label: "You pay", value: fmt(stage.amountInUnits, inSymbol) },
            { label: "Simulated quote", value: `about ${fmt(stage.quotedOutUnits, outSymbol)}` },
            { label: "Minimum (1%)", value: fmt(stage.minOutUnits, outSymbol) },
            { label: "SolPortal fee", value: `0.85% · ${fmt(stage.feeUnits, inSymbol)} (simulated)` },
            { label: "Caps", value: "Removed in Practice" },
          ])}
          <p className="mt-4 text-xs text-muted">Practice only — nothing broadcasts and no real balance moves.</p>
          <PrimaryButton
            className="mt-4 w-full"
            onClick={() => setStage({
              kind: "practice-done",
              text: `Simulated swap approved: ${fmt(stage.amountInUnits, inSymbol)} → about ${fmt(stage.quotedOutUnits, outSymbol)}.`,
            })}
          >
            Approve simulated swap
          </PrimaryButton>
          <GhostButton className="mt-2 w-full" onClick={() => setStage({ kind: "form" })}>Back</GhostButton>
        </div>
      ) : null}

      {stage.kind === "sending" ? (
        <div className="mt-5 text-center">
          <p className="text-base font-bold">Swapping on BNB Chain…</p>
          <p className="mt-2 text-sm text-muted">
            {stage.hash ? "Swap broadcast. Waiting for confirmation, then the 0.85% fee leg." : "Signing and broadcasting. Keep this open if you can — a closed tab resumes safely."}
          </p>
          {stage.hash ? <p className="mt-3 font-mono text-xs break-all text-muted">{stage.hash}</p> : null}
        </div>
      ) : null}

      {stage.kind === "done" ? (
        <div className="mt-5 text-center">
          <p className="text-lg font-black">Swap confirmed</p>
          <p className="mt-2 font-mono text-xs break-all text-muted">{stage.hash}</p>
          <a
            className="mt-3 inline-block text-sm font-bold text-[#e0b86a] underline"
            href={`https://bscscan.com/tx/${stage.hash}`}
            target="_blank" rel="noreferrer"
          >
            View on BscScan
          </a>
          <PrimaryButton className="mt-4 w-full" onClick={() => setSheet(null)}>Done</PrimaryButton>
        </div>
      ) : null}

      {stage.kind === "practice-done" ? (
        <div className="mt-5 text-center">
          <p className="text-lg font-black">Practice swap approved</p>
          <p className="mt-2 text-sm text-muted">{stage.text}</p>
          <PrimaryButton className="mt-4 w-full" onClick={() => setSheet(null)}>Done</PrimaryButton>
        </div>
      ) : null}
    </Overlay>
  );
}
