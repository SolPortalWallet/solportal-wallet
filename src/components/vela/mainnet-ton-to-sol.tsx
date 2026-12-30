// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GRAM (prev. TON) -> SOL, the reverse half of the Telegram cross-chain panel. Native coin
 * only (internal id ton.ton): USDT on TON is a jetton and never reaches this component.
 *
 * The only transaction SolPortal signs is a plain native TON transfer to the one-time
 * Instaswap deposit address, through the same prepare/execute path (and 75 GRAM signer cap,
 * fee reserve and confirmation rule) as a TON send, with no comment. The created order is
 * checked against the approved quote when it comes back AND again at signing, the local
 * record is saved before anything is signed, and an unconfirmed deposit is tracked, never
 * resent. SOL is delivered to this wallet's own Solana address, fixed; refunds go to this
 * wallet's own TON address. A private-key or locked wallet has no TON address to send from,
 * so it gets an honest gate instead of a form.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { rateLine } from "@/lib/vela/swap-quote";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { xchainQuoteStatusText } from "@/components/vela/mainnet-sol-to-gram-text";
import { XchainCountdown, XchainFlipMedallion, XchainRow } from "@/components/vela/xchain-panel-ui";
import { xchainCoinIcon, xchainEtaText, xchainExpired } from "@/components/vela/xchain-panel-format";
import { percentTonInput, tonAmountError } from "@/components/vela/telegram-xchain-ui";
import { XCHAIN_MAX_TON, decimalToNano, formatXchainMinimum, parseXchainTonAmount, type XchainTonQuote } from "@/lib/vela/xchain";
import {
  XchainError, createTonToSolSwap, fetchTonToSolQuoteRetrying, localTonToSolSwap, patchLocalSwap,
  quoteErrorText, saveLocalSwap, type LocalSwap, type LocalTonToSolSwap, type TonToSolSwapResponse,
} from "@/lib/vela/xchain-client";
import { XCHAIN_OUT_TOLERANCE, checkTonToSolOrder } from "@/lib/vela/xchain-guard";
import { readPartnerRef } from "@/lib/vela/partner-ref";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { TON_FEE_RESERVE_NANO } from "@/lib/vela/ton-send";
import { executeTonTransfer, prepareTonTransfer, tonTransferInFlight, type PreparedTonTransfer, type TonTransferPhase } from "@/lib/vela/ton-send-client";
import { mainnetErrText } from "@/lib/vela/mainnet-lazy";

type Stage =
  | { kind: "form" }
  | { kind: "creating" }
  | { kind: "confirm"; swap: LocalTonToSolSwap; response: TonToSolSwapResponse; approved: XchainTonQuote; prepared: PreparedTonTransfer; minReceived: number }
  | { kind: "sending"; text: string }
  | { kind: "result"; text: string };

const PHASE_TEXT: Record<TonTransferPhase, string> = {
  signing: "Signing on this device…",
  sending: "Sending…",
  confirming: "Waiting for TON to confirm…",
  confirming_unknown: "Answer lost — checking whether it landed. Don't send again…",
};

export function TonToSolPanel({
  address,
  tonAddress,
  walletKind,
  recent,
  onClose,
  onDone,
  onTrack,
  onLocalChange,
  onControlsLocked,
  onBusyChange,
  onFlip,
}: {
  /** This wallet's Solana address: the fixed SOL recipient. */
  address: string;
  /** This wallet's own TON address, or null when it has none to send from. */
  tonAddress: string | null;
  walletKind: "ok" | "no-phrase" | "locked" | null;
  /** Recent-swaps list, drawn by the parent under the form. */
  recent: ReactNode;
  onClose: () => void;
  onDone: () => void;
  onTrack: (swap: LocalSwap) => void;
  onLocalChange: () => void;
  /** True once an order exists or a send is under way: the parent hides flip and the coin dropdown. */
  onControlsLocked: (locked: boolean) => void;
  /** True while an order is being created or a send is signing/submitting: the sheet must not close. */
  onBusyChange?: (busy: boolean) => void;
  /** Center-medallion flip back to SOL -> GRAM. Only in the form stage. */
  onFlip?: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<XchainTonQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  /** Last route minimum seen, so a too-small amount (whose own quote fails) still shows the minimum. */
  const [minTon, setMinTon] = useState<number | null>(null);
  /** Decimal GRAM balance; undefined while loading, null when it couldn't be read. */
  const [balance, setBalance] = useState<string | null | undefined>(undefined);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);

  useEffect(() => {
    onControlsLocked(stage.kind !== "form");
    return () => onControlsLocked(false);
  }, [stage.kind, onControlsLocked]);

  useEffect(() => {
    onBusyChange?.(stage.kind === "creating" || stage.kind === "sending");
    return () => onBusyChange?.(false);
  }, [stage.kind, onBusyChange]);

  useEffect(() => {
    setBalance(undefined);
    if (!tonAddress) return;
    const ctrl = new AbortController();
    void fetchChainBalance("ton", tonAddress, ctrl.signal).then((value) => !ctrl.signal.aborted && setBalance(value));
    return () => ctrl.abort();
  }, [tonAddress]);

  const amt = parseXchainTonAmount(amount);
  const amtNano = amt ? decimalToNano(amt) : null;
  const balanceNano = balance ? decimalToNano(balance) : null;
  const amountErr = tonAmountError(amount, amt);
  const balanceErr =
    amtNano !== null && balanceNano !== null
      ? balanceNano < amtNano
        ? "Not enough GRAM for this amount."
        : balanceNano < amtNano + TON_FEE_RESERVE_NANO
          ? "Leave at least 0.05 GRAM above the amount for the network fee."
          : null
      : null;

  // Live quote, debounced; refreshed every 30 s while the form is open, same as the forward side.
  useEffect(() => {
    setQuote(null);
    setQuoteErr(null);
    if (!amt || !tonAddress || stage.kind !== "form") return;
    const ctrl = new AbortController();
    let live = true;
    const run = () => {
      setQuoting(true);
      fetchTonToSolQuoteRetrying(amt, readPartnerRef()?.code ?? null, { signal: ctrl.signal, onRetry: () => live && setQuoteErr(null) }).then(
        (r) => {
          if (!live) return;
          setQuote(r.quote);
          setQuoteErr(null);
          if (r.quote.minAmountTon !== null) setMinTon(r.quote.minAmountTon);
        },
        (e: unknown) => {
          if (!live || ctrl.signal.aborted) return;
          if (e instanceof XchainError && e.minAmountTon !== null) setMinTon(e.minAmountTon);
          setQuoteErr(quoteErrorText(e));
        },
      ).finally(() => live && setQuoting(false));
    };
    const first = window.setTimeout(run, 500);
    const every = window.setInterval(run, 30_000);
    return () => {
      live = false;
      ctrl.abort();
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [amt, tonAddress, stage.kind]);

  const minNow = quote?.minAmountTon ?? minTon;
  const belowMin = Boolean(amt && minNow !== null && Number(amt) < minNow);
  const shownQuoteErr = belowMin && !quote ? null : quoteErr;
  const quoteStatus = xchainQuoteStatusText({ input: amount, amount: amt, quoteError: shownQuoteErr, hasQuote: Boolean(quote), belowMinimum: belowMin });
  const canReview = Boolean(tonAddress && amt && quote && quote.amountTon === amt && !belowMin && !balanceErr && stage.kind === "form");

  /** The order check, spelled once so the create reply and the signing moment run exactly it. */
  function guardOrder(approved: XchainTonQuote, r: TonToSolSwapResponse) {
    return checkTonToSolOrder(
      { amountTon: approved.amountTon, recipientAddress: address, estimatedOut: approved.estimatedOut, quote: approved },
      { swap: r.swap, direction: r.direction, from: r.from, to: r.to, recipientAddress: r.recipientAddress, quote: r.quote },
    );
  }

  async function review() {
    if (!tonAddress || !amt) return;
    const approved = quote;
    if (!approved || approved.amountTon !== amt) return;
    setError(null);
    setStage({ kind: "creating" });
    try {
      const r = await createTonToSolSwap({
        amount: amt,
        recipientAddress: address,
        refundAddress: tonAddress,
        ref: readPartnerRef()?.code ?? null,
        expectedOut: approved.estimatedOut,
      });
      // Fail-closed, BEFORE anything is prepared or signed: exact deposit, no memo, this
      // wallet on both sides, no worse than the approved quote allows, expiry with margin.
      const guard = guardOrder(approved, r);
      if (!guard.ok) throw new Error(guard.error);
      if (r.refundAddress !== tonAddress) throw new Error("The order would refund to a different address than yours. Nothing was sent.");
      const swap: LocalTonToSolSwap = { ...localTonToSolSwap(r), minReceived: guard.minReceived };
      // Saved before preparing or signing, so a deposit that lands unconfirmed is still
      // on this device to track.
      saveLocalSwap(swap);
      onLocalChange();
      const nano = decimalToNano(r.swap.depositAmount);
      if (nano === null) throw new Error("Swap provider returned an unreadable deposit amount. Nothing was sent.");
      // Same path as a TON send: cap, frozen and balance-plus-fee checks against fresh state. No comment.
      const prepared = await prepareTonTransfer({ from: tonAddress, destination: r.swap.depositAddress, amountNano: nano });
      setStage({ kind: "confirm", swap, response: r, approved, prepared, minReceived: guard.minReceived });
    } catch (e) {
      setError(e instanceof XchainError ? e.message : e instanceof Error ? e.message : "Couldn't prepare this swap. Nothing was sent.");
      setStage({ kind: "form" });
    }
  }

  async function send(s: Extract<Stage, { kind: "confirm" }>) {
    if (sendingRef.current || tonTransferInFlight() || !tonAddress) return;
    // Checked again at signing: a review screen left open cannot sign against a dying order.
    const guard = guardOrder(s.approved, s.response);
    if (!guard.ok || s.response.refundAddress !== tonAddress) {
      setError(guard.ok ? "The order would refund to a different address than yours. Nothing was sent." : guard.error);
      setStage({ kind: "form" });
      return;
    }
    sendingRef.current = true;
    setError(null);
    setStage({ kind: "sending", text: PHASE_TEXT.signing });
    try {
      const r = await executeTonTransfer({
        from: tonAddress,
        destination: s.prepared.to,
        amountNano: s.prepared.amountNano,
        expectedState: s.prepared.state,
        onPhase: (phase) => setStage({ kind: "sending", text: PHASE_TEXT[phase] }),
      });
      if (r.status === "confirmed") {
        const swap = { ...s.swap, sig: r.hash, tonTxLt: r.lt };
        patchLocalSwap(swap.id, { sig: r.hash, tonTxLt: r.lt });
        onLocalChange();
        onDone();
        onTrack(swap);
      } else if (r.status === "unknown") {
        // It may have gone through. The record says so, tracking keeps polling, and this
        // panel offers no resend of it.
        const swap = { ...s.swap, depositOutcome: "unknown" as const };
        patchLocalSwap(swap.id, { depositOutcome: "unknown" });
        onLocalChange();
        onDone();
        onTrack(swap);
      } else {
        patchLocalSwap(s.swap.id, { depositOutcome: r.status });
        onLocalChange();
        onDone();
        setStage({
          kind: "result",
          text:
            r.status === "failed"
              ? "The wallet processed the message but the transfer didn't go out, so no deposit was sent for this swap. Check your TON activity before starting a new swap."
              : "The signed message expired without landing, so no deposit was sent for this swap. Check your TON activity, then you can start a new swap.",
        });
      }
    } catch (e) {
      // A throw from the transfer path is pre-broadcast: nothing was sent.
      setError(await mainnetErrText(e));
      setStage({ kind: "form" });
      onDone();
    } finally {
      sendingRef.current = false;
    }
  }

  if (!tonAddress) {
    return (
      <div>
        <p className="mt-3 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200" data-testid="ton-to-sol-gate">
          {walletKind === "no-phrase"
            ? "This wallet was imported with a private key, so it has no TON address of its own to send GRAM from. Switch to a recovery-phrase wallet to swap GRAM back to SOL. SOL → GRAM still works here, to a TON address you paste."
            : walletKind === "locked"
              ? "Unlock with your SolPortal password first: GRAM → SOL sends from this wallet's own TON address, and that needs the wallet unlocked."
              : "Finding this wallet's TON address…"}
        </p>
        <div className="mt-4">
          <GhostButton plain onClick={onClose}>Cancel</GhostButton>
        </div>
        {recent}
      </div>
    );
  }

  if (stage.kind === "confirm") {
    const q = stage.response.quote;
    return (
      <div>
        <dl className="mt-3 space-y-2.5 rounded-control bg-[#18181B] px-3 py-3 text-sm">
          <XchainRow k="You send (exact)" v={`${stage.swap.amountTon} GRAM`} strong />
          <XchainRow k="You get (est.)" v={`${formatAmt(stage.swap.estimatedOut ?? q.estimatedOut)} SOL`} strong gold />
          <XchainRow k="Minimum order check" v={`${formatAmt(stage.minReceived)} SOL`} strong />
          <XchainRow k="To (Solana)" v={shortAddr(address)} mono />
          <XchainRow k="From (TON)" v={shortAddr(tonAddress)} mono />
          <XchainRow k="Deposit address" v={shortAddr(stage.swap.depositAddress)} mono />
          {stage.swap.expiresAt ? <XchainRow k="Address expires in" v={<XchainCountdown iso={stage.swap.expiresAt} />} /> : null}
          <XchainRow k="Swap fees" v={q.feeUsd === null ? "Included in estimate" : `≈ ${formatUsd(q.feeUsd)}`} />
          <XchainRow k="Network fee" v="On top, checked before broadcast" />
          <XchainRow k="Arrives in" v={xchainEtaText(q.etaSeconds)} />
          <XchainRow k="Refunds go to" v="Your TON address" />
        </dl>
        {xchainExpired(stage.swap.expiresAt) ? <p className="mt-2 text-xs text-danger">This deposit address has expired. Go back and start a new swap.</p> : null}
        <p className="mt-2 text-xs text-muted">
          SolPortal checked Instaswap's order against the quote you approved and won't send if it pays less than the minimum above (your quote less {XCHAIN_OUT_TOLERANCE * 100}%). The SOL delivered is an estimate, not guaranteed: it can still move with the market while the swap runs. The GRAM send is final once made; if the swap fails, Instaswap refunds GRAM to your TON address.
          {stage.prepared.state.state === "uninitialized" ? " This first send also deploys your TON wallet." : ""}
        </p>
        <div className="mt-3">
          <SwipeToConfirm
            label={`Swipe to send ${stage.swap.amountTon} GRAM for SOL. Press Enter or Space to send.`}
            idleText="Swipe to swap"
            busyText="Sending…"
            disabled={xchainExpired(stage.swap.expiresAt)}
            onConfirm={() => void send(stage)}
          />
        </div>
        <div className="mt-2">
          <GhostButton onClick={() => setStage({ kind: "form" })} className="h-10 text-sm">
            Back
          </GhostButton>
        </div>
      </div>
    );
  }

  if (stage.kind === "sending") {
    return (
      <p className="mt-3 flex items-center gap-2 text-sm">
        <RefreshCw className="size-4 animate-spin text-[#e0b86a]" aria-hidden /> {stage.text}
      </p>
    );
  }

  if (stage.kind === "result") {
    return (
      <div>
        <p className="mt-3 text-sm text-pretty" data-testid="ton-to-sol-result">{stage.text}</p>
        <PrimaryButton className="mt-4" onClick={() => setStage({ kind: "form" })}>Start a new swap</PrimaryButton>
        <div className="mt-2">
          <GhostButton plain onClick={onClose}>Cancel</GhostButton>
        </div>
      </div>
    );
  }

  const feePct = quote && quote.feeUsd !== null && quote.depositAmountUsd ? (quote.feeUsd / quote.depositAmountUsd) * 100 : null;
  return (
    <div>
      <p className="mt-2 text-xs text-muted">
        Swap GRAM for SOL, delivered to this wallet. GRAM is TON under its new name — same coin, same TON address. You only sign a GRAM send, up to {XCHAIN_MAX_TON} GRAM per swap, network fee on top. Powered by Instaswap.
      </p>

      <div className="relative mt-3">
        <div className="rounded-card border border-line bg-surface p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted">You pay</p>
            <div className="flex gap-1.5">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  aria-label={`Use ${pct}% of balance`}
                  disabled={balanceNano === null || stage.kind === "creating"}
                  className="h-7 rounded-full border border-accent/40 px-2 text-xs font-medium text-accent tabular-nums active:bg-accent/15 disabled:opacity-40"
                  onClick={() => {
                    if (balanceNano === null) return;
                    const next = percentTonInput(balanceNano, pct, TON_FEE_RESERVE_NANO);
                    if (next) setAmount(next);
                  }}
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <span className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-3 pl-1">
              <TokenMark key="GRAM" small symbol="GRAM" src={xchainCoinIcon("GRAM")} />
              <span className="min-w-0">
                <span className="block text-base leading-tight font-semibold">GRAM</span>
                <span className="block text-[10px] leading-tight text-muted">prev. TON</span>
              </span>
            </span>
            <input
              inputMode="decimal"
              aria-label={`You pay amount (GRAM, up to ${XCHAIN_MAX_TON})`}
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="0"
              className="w-full min-w-0 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none"
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
            <span className="truncate">Balance {balance === undefined ? "…" : balance === null ? "—" : `${balance} GRAM`}</span>
            <span className="shrink-0 tabular-nums">{quote?.depositAmountUsd ? `≈ ${formatUsd(quote.depositAmountUsd)}` : ""}</span>
          </div>
        </div>
        <XchainFlipMedallion gold onFlip={stage.kind === "form" ? onFlip : undefined} label="Flip direction: swap SOL for GRAM instead" />
        <div className="h-2" />
        <div className="rounded-card border border-line bg-surface p-4">
          <p className="text-xs text-muted">You receive</p>
          <div className="mt-2 flex items-center gap-3">
            <span className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-3 pl-1">
              <TokenMark key="SOL" small symbol="SOL" src={xchainCoinIcon("SOL")} />
              <span className="min-w-0">
                <span className="block text-base leading-tight font-semibold">SOL</span>
                <span className="block text-[10px] leading-tight text-muted">on Solana</span>
              </span>
            </span>
            <output aria-label="You receive amount (estimated)" className={`w-full min-w-0 truncate text-right text-2xl font-semibold tabular-nums ${quote ? "" : "text-muted"}`}>
              {quote ? formatAmt(quote.estimatedOut) : amt && !quoteErr ? "…" : "0"}
            </output>
          </div>
          <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
            <span className="truncate">Estimated, not guaranteed · live Instaswap quote</span>
            <span className="shrink-0 tabular-nums">{quote?.estimatedOutUsd != null ? `≈ ${formatUsd(quote.estimatedOutUsd)}` : ""}</span>
          </div>
        </div>
      </div>
      {amountErr ? <p className="mt-1.5 text-xs text-danger">{amountErr}</p> : null}
      {!amountErr && balanceErr ? <p className="mt-1.5 text-xs text-danger">{balanceErr}</p> : null}

      {quoteStatus !== null ? (
        <div className="mt-3 flex items-center justify-between gap-3 px-1 text-xs">
          <span className="inline-flex min-w-0 items-center gap-2">
            <span className={`size-2 shrink-0 rounded-full ${quote && !shownQuoteErr ? "animate-pulse bg-emerald-400" : shownQuoteErr || belowMin ? "bg-danger" : "bg-muted"}`} />
            <span className={shownQuoteErr || (belowMin && !quote) ? "text-danger" : "text-muted"}>{quoteStatus}</span>
            {quote && Number(quote.amountTon) > 0 ? <span className="truncate text-fg">{rateLine("GRAM", "SOL", quote.estimatedOut / Number(quote.amountTon))}</span> : null}
          </span>
          {amt && (quoting || (!quote && !quoteErr)) ? <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted" aria-label="Refreshing quote" /> : null}
        </div>
      ) : null}
      {shownQuoteErr ? <p className="mt-1 px-1 text-xs text-danger">{shownQuoteErr}</p> : null}
      {belowMin && minNow !== null ? (
        <p className="mt-1 px-1 text-xs text-danger">
          Minimum for this route is about {formatXchainMinimum(minNow)} GRAM{quote?.minAmountUsd != null ? ` (${formatUsd(quote.minAmountUsd)})` : ""}.
        </p>
      ) : null}
      {quote ? (
        <dl className="mt-3 space-y-2 rounded-card border border-line bg-surface p-4 text-sm">
          <XchainRow k="Route" v="Instaswap" />
          {Number(quote.amountTon) > 0 ? <XchainRow k="Rate" v={rateLine("GRAM", "SOL", quote.estimatedOut / Number(quote.amountTon))} /> : null}
          <XchainRow k="You get (est.)" v={`${formatAmt(quote.estimatedOut)} SOL`} strong gold />
          <XchainRow k="Fees" v={quote.feeUsd === null ? "Included" : `≈ ${formatUsd(quote.feeUsd)}${feePct !== null ? ` (${feePct.toFixed(2)}%)` : ""}`} />
          <XchainRow k="Arrives in" v={xchainEtaText(quote.etaSeconds)} />
          {quote.minAmountTon !== null ? <XchainRow k="Minimum" v={`${formatXchainMinimum(quote.minAmountTon)} GRAM`} /> : null}
        </dl>
      ) : null}

      <p className="mt-3 text-xs text-muted">
        From this wallet's TON address <span className="font-mono">{shortAddr(tonAddress)}</span>, to this wallet on Solana <span className="font-mono">{shortAddr(address)}</span>. Neither address can be changed here.
      </p>

      {error ? <p className="mt-2 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

      <div className="mt-4 grid grid-cols-2 gap-2">
        <GhostButton plain disabled={stage.kind === "creating"} onClick={onClose}>Cancel</GhostButton>
        <PrimaryButton disabled={!canReview || stage.kind === "creating"} onClick={() => void review()}>
          {stage.kind === "creating" ? "Preparing…" : "Review"}
        </PrimaryButton>
      </div>

      {recent}
    </div>
  );
}
