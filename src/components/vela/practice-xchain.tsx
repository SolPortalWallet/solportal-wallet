// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, FlaskConical, RefreshCw } from "lucide-react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, HScrollFade, PrimaryButton } from "@/components/vela/ui";
import {
  DEFAULT_XCHAIN_TARGET,
  XCHAIN_CHAINS,
  XCHAIN_CHAIN_IDS,
  XCHAIN_MAX_SOL,
  destinationForTarget,
  isXchainTarget,
  targetLabel,
  targetsOnChain,
  validateXchainRecipient,
  type XchainChainId,
  type XchainDestination,
  type XchainQuote,
} from "@/lib/vela/xchain";
import { quoteErrorText } from "@/lib/vela/xchain-client";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, checkPracticeAmount, practiceQuote, runPracticeSwap, type PracticeResult } from "@/lib/vela/xchain-practice";

/**
 * "Swap to other chains" in the Playground (Practice mode). Same networks and coin chips as the real
 * sheet, but a simulation: the estimate is read from the quote endpoint (read-only), and Review runs
 * simulated steps. It never creates an order, never sends SOL (devnet or mainnet), and leaves the
 * Playground balances as they are.
 */

const GOLD = "#e0b86a";
const inputCls = "h-12 w-full rounded-control border border-white/10 bg-[#18181B] px-3 text-[16px] outline-none focus:border-[#e0b86a]";

const CHAIN_ICON: Record<XchainChainId, string> = {
  ton: "/tokens/ton.svg",
  eth: "/tokens/eth.webp",
  bsc: "/tokens/bnb.svg",
  btc: "/tokens/btc.webp",
  base: "/tokens/base.svg",
};

type Stage = { kind: "form" } | { kind: "review"; amount: string; quote: XchainQuote } | { kind: "running"; amount: string; quote: XchainQuote; step: number } | { kind: "done"; result: PracticeResult };

function stepLabel(i: number, sym: string): string {
  const s = PRACTICE_STEPS[i];
  if (s === "awaiting_deposit") return "Sending practice SOL";
  if (s === "deposit_detected") return "Practice SOL received";
  if (s === "swapping") return `Swapping to ${sym}`;
  return `${sym} delivered (practice)`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
    </label>
  );
}

function Row({ k, v, strong, gold }: { k: string; v: ReactNode; strong?: boolean; gold?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{k}</dt>
      <dd className={`tabular-nums ${strong ? "font-semibold" : ""}`} style={gold ? { color: GOLD } : undefined}>
        {v}
      </dd>
    </div>
  );
}

function PracticeBadge() {
  return (
    <p data-testid="xchain-practice-label" className="mt-2 flex items-center gap-2 rounded-control border border-[#e0b86a]/50 bg-[#e0b86a]/10 px-3 py-2 text-xs font-medium text-[#e0b86a]">
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      {PRACTICE_LABEL}
    </p>
  );
}

export function PracticeXchainPanel({ simulatedSol, initialTarget, onClose }: { simulatedSol: number | null; initialTarget?: XchainDestination; onClose: () => void }) {
  const [target, setTarget] = useState<XchainDestination>(initialTarget ?? destinationForTarget(DEFAULT_XCHAIN_TARGET));
  const sym = target.symbol;
  const chain = target.chain;
  const net = XCHAIN_CHAINS[chain];
  const chipDests: XchainDestination[] = targetsOnChain(chain).map((t) => destinationForTarget(t.id));
  if (!isXchainTarget(target.id) && target.chain === chain) chipDests.push(target);
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [quote, setQuote] = useState<XchainQuote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const runRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (initialTarget) setTarget(initialTarget);
  }, [initialTarget]);
  useEffect(() => () => runRef.current?.abort(), []);

  const check = checkPracticeAmount(amount, simulatedSol);
  const amt = check.ok ? check.amount : null;
  // The address is optional in practice; when given it is checked the same way as the real sheet.
  const recipientCheck = recipient.trim() ? validateXchainRecipient(chain, recipient) : null;

  // One debounced estimate per amount / coin (read-only quote; no periodic refresh, to spare the shared budget).
  useEffect(() => {
    setQuote(null);
    setQuoteErr(null);
    if (!amt || stage.kind !== "form") return;
    const ctrl = new AbortController();
    let live = true;
    const t = window.setTimeout(() => {
      practiceQuote(amt, { signal: ctrl.signal, to: target.id, onRetry: () => live && setQuoteErr(null) }).then(
        (r) => live && setQuote(r.quote),
        (e: unknown) => live && !ctrl.signal.aborted && setQuoteErr(quoteErrorText(e)),
      );
    }, 500);
    return () => {
      live = false;
      ctrl.abort();
      window.clearTimeout(t);
    };
  }, [amt, stage.kind, target]);

  const belowMin = Boolean(amt && quote?.minAmountSol != null && Number(amt) < quote.minAmountSol);
  const canReview = Boolean(amt && quote && !belowMin && (!recipientCheck || recipientCheck.ok) && stage.kind === "form");

  function pickChain(c: XchainChainId) {
    if (c === chain) return;
    setTarget(destinationForTarget(targetsOnChain(c)[0]!.id));
    setRecipient("");
  }

  async function run(s: Extract<Stage, { kind: "review" }>) {
    const ctrl = new AbortController();
    runRef.current = ctrl;
    setStage({ kind: "running", amount: s.amount, quote: s.quote, step: 0 });
    try {
      const result = await runPracticeSwap(
        { amountSol: s.amount, to: target.id, estimatedOut: s.quote.estimatedOut },
        { signal: ctrl.signal, onStep: (step) => setStage({ kind: "running", amount: s.amount, quote: s.quote, step }) },
      );
      setStage({ kind: "done", result });
    } catch {
      /* closed mid-run */
    }
  }

  return (
    <div data-testid="xchain-practice">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">Swap to other chains</h3>
        <span className="font-mono text-[10px] tracking-widest text-[#e0b86a] uppercase">Practice · Solana → {net.name}</span>
      </div>
      <PracticeBadge />

      {stage.kind === "form" ? (
        <>
          <HScrollFade role="radiogroup" aria-label="Network to receive on" fadeFrom="#0E0E10" className="mt-3 pb-1">
            {XCHAIN_CHAIN_IDS.map((id) => {
              const on = id === chain;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => pickChain(id)}
                  className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium ${on ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border border-transparent bg-[#18181B] text-fg"}`}
                >
                  <img src={CHAIN_ICON[id]} alt="" width={18} height={18} draggable={false} className="size-[18px] rounded-full object-cover" />
                  {XCHAIN_CHAINS[id].name}
                </button>
              );
            })}
          </HScrollFade>
          <div role="radiogroup" aria-label={`Coin to receive on ${net.name}`} className="mt-2 grid grid-cols-3 gap-1.5">
            {chipDests.map((dest) => {
              const on = dest.id === target.id;
              return (
                <button
                  key={dest.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={targetLabel(dest.id)}
                  onClick={() => setTarget(dest)}
                  className={`h-11 rounded-control text-sm font-semibold ${on ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border border-transparent bg-[#18181B] text-fg"}`}
                >
                  {dest.symbol}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted">
            Try a swap from practice SOL to {target.native ? `native ${sym} on ${net.name}` : `${sym} on ${net.name}`}. The estimate is a live Instaswap quote; nothing is sent and no order is made. Your Playground balance stays as it is.
          </p>
          <Field label={`Amount (practice SOL, up to ${XCHAIN_MAX_SOL})`}>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" className={`${inputCls} tabular-nums`} />
          </Field>
          {amount && !check.ok ? <p className="mt-1.5 text-xs text-danger">{check.reason}</p> : null}
          {simulatedSol !== null ? <p className="mt-1 text-xs text-muted">Practice SOL in this Playground wallet: {formatAmt(simulatedSol)}</p> : null}

          <Field label={`${net.name} address (optional in practice)`}>
            <input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder={net.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`${inputCls} font-mono text-[14px]`} />
          </Field>
          {recipientCheck && !recipientCheck.ok ? <p className="mt-1.5 text-xs text-danger">{recipientCheck.error}</p> : null}

          <div className="mt-3 rounded-control bg-[#18181B] px-3 py-3 text-sm">
            {!amt ? (
              <p className="text-xs text-muted">Enter an amount to see a live estimate.</p>
            ) : quoteErr ? (
              <p className="text-xs text-danger">{quoteErr}</p>
            ) : !quote ? (
              <p className="flex items-center gap-2 text-xs text-muted">
                <RefreshCw className="size-3.5 animate-spin" aria-hidden /> Getting a quote…
              </p>
            ) : (
              <dl className="space-y-2">
                <Row k="You'd get (est.)" v={`${formatAmt(quote.estimatedOut)} ${sym}`} strong gold />
                {quote.estimatedOutUsd !== null ? <Row k="Value" v={`≈ ${formatUsd(quote.estimatedOutUsd)}`} /> : null}
                <Row k="Fees" v={quote.feeUsd === null ? "Included" : `≈ ${formatUsd(quote.feeUsd)}`} />
                {quote.minAmountSol !== null ? <Row k="Minimum" v={`${quote.minAmountSol.toFixed(4)} SOL`} /> : null}
              </dl>
            )}
            {belowMin && quote?.minAmountSol != null ? <p className="mt-2 text-xs text-danger">Minimum for this route is about {quote.minAmountSol.toFixed(4)} SOL.</p> : null}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <GhostButton plain onClick={onClose}>
              Cancel
            </GhostButton>
            <PrimaryButton disabled={!canReview} onClick={() => amt && quote && setStage({ kind: "review", amount: amt, quote })}>
              Review practice
            </PrimaryButton>
          </div>
        </>
      ) : null}

      {stage.kind === "review" ? (
        <>
          <dl className="mt-3 space-y-2.5 rounded-control bg-[#18181B] px-3 py-3 text-sm">
            <Row k="You'd send" v={`${stage.amount} practice SOL`} strong />
            <Row k="You'd get (est.)" v={`${formatAmt(stage.quote.estimatedOut)} ${sym}`} strong gold />
            <Row k={`To (${net.name})`} v={recipientCheck?.ok ? shortAddr(recipientCheck.address) : "Practice only"} />
            <Row k="Swap fees" v={stage.quote.feeUsd === null ? "Included in estimate" : `≈ ${formatUsd(stage.quote.feeUsd)}`} />
          </dl>
          <p className="mt-2 text-xs text-muted">This is a simulation. No SOL leaves any wallet and no swap order is created. A real swap to other chains needs a Mainnet Wallet.</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <GhostButton plain onClick={() => setStage({ kind: "form" })}>
              Back
            </GhostButton>
            <PrimaryButton onClick={() => void run(stage)}>Run practice swap</PrimaryButton>
          </div>
        </>
      ) : null}

      {stage.kind === "running" || stage.kind === "done" ? (
        <>
          <ol className="mt-3 space-y-2 rounded-control bg-[#18181B] px-3 py-3 text-sm">
            {PRACTICE_STEPS.map((_, i) => {
              const done = stage.kind === "done" || i < stage.step;
              const current = stage.kind === "running" && i === stage.step;
              return (
                <li key={i} className={`flex items-center gap-2 ${done ? "text-fg" : current ? "text-[#e0b86a]" : "text-muted"}`}>
                  {done ? <Check className="size-4 text-emerald-300" aria-hidden /> : current ? <RefreshCw className="size-4 animate-spin" aria-hidden /> : <span className="size-4" />}
                  {stepLabel(i, sym)}
                </li>
              );
            })}
          </ol>
          {stage.kind === "done" ? (
            <div data-testid="xchain-practice-done" className="mt-3 rounded-control border border-emerald-300/40 bg-emerald-300/5 px-3 py-3 text-sm">
              <p className="font-semibold text-emerald-300">{PRACTICE_DONE}</p>
              <p className="mt-1 text-xs text-muted">
                {stage.result.estimatedOut !== null ? `The live estimate was about ${formatAmt(stage.result.estimatedOut)} ${sym} for ${stage.result.amountSol} SOL; a real swap's amount moves with the market.` : "A real swap's amount moves with the market."}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <GhostButton plain onClick={() => setStage({ kind: "form" })}>
                  Practice again
                </GhostButton>
                <PrimaryButton onClick={onClose}>Done</PrimaryButton>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
