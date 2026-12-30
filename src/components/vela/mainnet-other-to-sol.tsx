// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { XCHAIN_CHAINS, parseXchainOtherAmount, validateXchainRecipient, type OtherToSolFromId, type XchainDestination, type XchainOtherQuote } from "@/lib/vela/xchain";
import { XchainError, createOtherToSolSwap, fetchOtherToSolQuoteRetrying, localOtherToSolSwap, quoteErrorText, readLocalSwaps, saveLocalSwap, type LocalOtherToSolSwap } from "@/lib/vela/xchain-client";
import { checkOtherToSolOrder } from "@/lib/vela/xchain-guard";
import { readPartnerRef } from "@/lib/vela/partner-ref";
import { xchainCoinIcon, xchainOption2CardCls, xchainOption2CoinPillCls } from "@/components/vela/xchain-panel-format";
import { XchainFlipMedallion } from "@/components/vela/xchain-panel-ui";
import { CompanionPrompt } from "@/components/vela/companion-prompt";

const inputCls = "h-12 w-full overflow-hidden rounded-full border border-[#ffd21f]/60 bg-black px-4 text-[16px] text-ellipsis whitespace-nowrap outline-none focus:border-[#ffd21f]";
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="mt-3 block"><span className="mb-1 block text-xs font-medium text-muted">{label}</span>{children}</label>;
}

/** Web reverse Phase 1: external deposit only. SolPortal signs nothing on ETH/BNB/BTC. */
export function OtherToSolPanel({ address, target, ownRefund, walletKind, recent, onClose, onTrack, onBusyChange, onFlip, onAddCompanion }: {
  address: string;
  target: XchainDestination;
  ownRefund: string | null;
  /** Multichain kind: "no-phrase" = imported private key with no companion addresses yet. */
  walletKind: "ok" | "no-phrase" | "locked" | null;
  recent: ReactNode;
  onClose: () => void;
  onTrack: (swap: LocalOtherToSolSwap) => void;
  onBusyChange?: (busy: boolean) => void;
  /** Center-medallion flip back to SOL -> coin. Hidden once an order is under way. */
  onFlip?: () => void;
  /** Leaves the panel for Security, where the companion backup gate lives. */
  onAddCompanion?: () => void;
}) {
  const from = target.id as OtherToSolFromId;
  const sym = target.symbol;
  const net = XCHAIN_CHAINS[target.chain];
  const [amount, setAmount] = useState("");
  const [refund, setRefund] = useState(ownRefund ?? "");
  const refundTouched = useRef(false);
  const [ack, setAck] = useState(false);
  const [quote, setQuote] = useState<XchainOtherQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creationUnknown, setCreationUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);
  useEffect(() => { if (!refundTouched.current) setRefund(ownRefund ?? ""); }, [ownRefund, from]);
  useEffect(() => { setAmount(""); setAck(false); setError(null); }, [from]);
  const amt = parseXchainOtherAmount(amount, from);
  const refundCheck = refund.trim() ? validateXchainRecipient(target.chain, refund) : null;
  useEffect(() => {
    setQuote(null); setQuoteErr(null);
    if (!amt) return;
    const ctrl = new AbortController(); let live = true;
    const run = () => {
      setQuoting(true);
      fetchOtherToSolQuoteRetrying(from, amt, readPartnerRef()?.code ?? null, { signal: ctrl.signal, onRetry: () => live && setQuoteErr(null) }).then(
        (r) => { if (live) { setQuote(r.quote); setQuoteErr(null); } },
        (e: unknown) => { if (live && !ctrl.signal.aborted) setQuoteErr(quoteErrorText(e)); },
      ).finally(() => live && setQuoting(false));
    };
    const first = window.setTimeout(run, 500);
    const every = window.setInterval(run, 30_000);
    return () => { live = false; ctrl.abort(); window.clearTimeout(first); window.clearInterval(every); };
  }, [amt, from]);
  const canCreate = Boolean(amt && quote && quote.amount === amt && quote.from === from && refundCheck?.ok && ack && !creating && !creationUnknown);
  async function create() {
    if (!canCreate || !amt || !quote || !refundCheck?.ok || flight.current) return;
    flight.current = true; setCreating(true); onBusyChange?.(true); setError(null);
    const approved = quote;
    try {
      const r = await createOtherToSolSwap({ from, amount: amt, recipientAddress: address, refundAddress: refundCheck.address, ref: readPartnerRef()?.code ?? null, expectedOut: approved.estimatedOut });
      const guard = checkOtherToSolOrder(
        { from, amount: amt, recipientAddress: address, refundAddress: refundCheck.address, estimatedOut: approved.estimatedOut, quote: approved },
        { swap: r.swap, direction: r.direction, from: r.from, to: r.to, recipientAddress: r.recipientAddress, refundAddress: r.refundAddress, quote: r.quote },
      );
      if (!guard.ok) throw new Error(guard.error);
      const local = localOtherToSolSwap(r);
      saveLocalSwap(local);
      if (!readLocalSwaps().some((x) => x.id === local.id && x.direction === "other_to_sol"))
        throw new Error("This device couldn't save the swap, so the deposit address isn't shown. Nothing was sent; the order expires on its own.");
      onTrack(local);
    } catch (e) {
      if (e instanceof XchainError && e.status === 0) {
        setCreationUnknown(true);
        setError("The connection dropped while creating the swap. An order may exist, but no deposit address was shown and nothing was sent. Don't create another one in this session.");
      } else setError(e instanceof Error ? e.message : "Couldn't create the swap. Nothing was sent.");
    } finally { flight.current = false; setCreating(false); onBusyChange?.(false); }
  }
  return (
    <div data-testid="other-to-sol">
      <p className="mt-2.5 text-xs leading-relaxed text-muted">
        Swap {sym} back to SOL by sending from your own {net.name} wallet. SolPortal signs nothing on {net.name}. Beta limit: 1 SOL worth per swap. Powered by Instaswap, estimate not guaranteed.
      </p>
      <div className="relative mt-3">
        <div className={xchainOption2CardCls}>
          <p className="text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase">You pay</p>
          <div className="mt-2 flex items-center gap-3">
            <span className={xchainOption2CoinPillCls}><TokenMark key={sym} small symbol={sym} src={xchainCoinIcon(sym)} /><span className="min-w-0"><span className="block text-base leading-tight font-semibold">{sym}</span><span className="block text-[10px] leading-tight text-muted">on {net.name}</span></span></span>
            <input inputMode="decimal" aria-label={`You pay amount (${sym})`} value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, "")); setAck(false); }} placeholder="0" className="w-full min-w-0 scroll-mb-36 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none" />
          </div>
          <p className="mt-2 text-xs text-muted">From your external {net.name} wallet{quote?.depositAmountUsd ? ` · ≈ ${formatUsd(quote.depositAmountUsd)}` : ""}</p>
        </div>
        <XchainFlipMedallion onFlip={creating || creationUnknown ? undefined : onFlip} label={`Flip direction: swap SOL for ${sym} instead`} />
        <div className="h-2" />
        <div className={xchainOption2CardCls}>
          <p className="text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase">You receive</p>
          <div className="mt-2 flex items-center gap-3">
            <span className={xchainOption2CoinPillCls}><TokenMark key="SOL" small symbol="SOL" src={xchainCoinIcon("SOL")} /><span className="min-w-0"><span className="block text-base leading-tight font-semibold">SOL</span><span className="block text-[10px] leading-tight text-muted">on Solana</span></span></span>
            <output aria-label="You receive amount (estimated SOL)" className="w-full min-w-0 truncate text-right text-2xl font-semibold tabular-nums">{quote ? formatAmt(quote.estimatedOut) : "0"}</output>
          </div>
          <p className="mt-2 text-xs text-muted">To this wallet {shortAddr(address)} · estimated, not guaranteed{quote?.estimatedOutUsd ? ` · ≈ ${formatUsd(quote.estimatedOutUsd)}` : ""}</p>
        </div>
      </div>
      {amount && !amt ? <p className="mt-1.5 text-xs text-danger">Enter a valid {sym} amount{from === "btc.btc" ? ", up to 8 decimals" : ""}.</p> : null}
      <div className="mt-3 flex items-center gap-2 px-1 text-xs">
        <span className={`size-2 shrink-0 rounded-full ${quote ? "bg-emerald-400" : "bg-muted"}`} />
        <span className="text-muted">{quoteErr ?? (quoting ? "Getting a quote…" : quote ? `Live quote ready${quote.minAmount ? ` · route minimum about ${quote.minAmount} ${sym}` : ""}` : "Enter an amount")}</span>
      </div>
      {walletKind === "no-phrase" && !ownRefund ? <CompanionPrompt network={net.name} onAddCompanion={onAddCompanion} /> : null}
      <Field label={`Your ${net.name} refund address`}>
        <input value={refund} onChange={(e) => { refundTouched.current = true; setRefund(e.target.value); setAck(false); }} placeholder={net.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`${inputCls} font-mono text-[14px]`} />
      </Field>
      {refundCheck && !refundCheck.ok ? <p className="mt-1.5 text-xs text-danger">{refundCheck.error}</p> : null}
      <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-muted">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-[#ffd21f]" />
        <span>I will send the exact {sym} amount, once, only on {net.name}, before the deposit address expires. Wrong network, wrong amount, an exchange send or a late send can be lost. Refunds go to the address above.</span>
      </label>
      {error ? <p className="mt-3 rounded-control border border-danger px-3 py-2.5 text-xs text-danger">{error}</p> : null}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <GhostButton plain onClick={onClose} disabled={creating}>Cancel</GhostButton>
        <PrimaryButton disabled={!canCreate} onClick={() => void create()}>{creating ? "Preparing…" : "Get deposit address"}</PrimaryButton>
      </div>
      {recent}
    </div>
  );
}
