// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Check, FlaskConical, RefreshCw } from "lucide-react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, HScrollFade, PrimaryButton, TokenMark } from "@/components/vela/ui";
import {
  DEFAULT_XCHAIN_TARGET,
  XCHAIN_CHAINS,
  XCHAIN_CHAIN_IDS,
  XCHAIN_MAX_SOL,
  bigXchainDestination,
  destinationForTarget,
  targetLabel,
  targetsOnChain,
  validateXchainRecipient,
  type XchainChainId,
  type XchainDestination,
} from "@/lib/vela/xchain";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, checkPracticeAmount, isPracticeAddress, practiceAddress, practicePercentAmount, runPracticeSwap, simulatedPracticeEstimate, type PracticeEstimate, type PracticeResult, type PracticeXchainOutcome } from "@/lib/vela/xchain-practice";
import { useVela } from "@/lib/vela/store";

/**
 * "Swap to other chains" in the Playground (Practice mode). Same networks and coin chips as the real
 * sheet, but a simulation: the estimate is simulated locally (no server quote), and Review runs
 * simulated steps. It never creates an order and never sends SOL (devnet or mainnet). When the
 * simulated run finishes, Practice balances mirror it once: practice SOL is debited and the
 * practice coin is credited on Practice Home (applyPracticeXchain, idempotent by run id).
 */

const GOLD = "#e0b86a";
const inputCls = "h-12 w-full rounded-control border border-white/10 bg-[#18181B] px-3 text-[16px] outline-none focus:border-[#e0b86a]";

const CHAIN_ICON: Record<XchainChainId, string> = {
  ton: "/tokens/ton.svg",
  eth: "/tokens/eth.webp",
  bsc: "/tokens/bnb.svg",
  btc: "/tokens/btc.webp",
};

type Stage = { kind: "form" } | { kind: "review"; amount: string; estimate: PracticeEstimate } | { kind: "running"; amount: string; estimate: PracticeEstimate; step: number } | { kind: "done"; result: PracticeResult; outcome: PracticeXchainOutcome };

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
  const [picked, setPicked] = useState<XchainDestination>(initialTarget ?? destinationForTarget(DEFAULT_XCHAIN_TARGET));
  // Big coins only in Practice too: a handed-over random coin becomes its chain's native.
  const target = bigXchainDestination(picked);
  const sym = target.symbol;
  const chain = target.chain;
  const net = XCHAIN_CHAINS[chain];
  const chipDests: XchainDestination[] = targetsOnChain(chain).map((t) => destinationForTarget(t.id));
  const [amount, setAmount] = useState("");
  // Auto-filled practice address: the sandbox wallet already "has" one for
  // the demo, and it can never receive real funds. Editing it is allowed;
  // a replacement is validated the same way as the real sheet.
  const [recipient, setRecipient] = useState(() => practiceAddress(chain));
  const [recipientTouched, setRecipientTouched] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const runRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const applyPracticeXchain = useVela((state) => state.applyPracticeXchain);
  useEffect(() => {
    if (initialTarget) setPicked(initialTarget);
  }, [initialTarget]);
  useEffect(() => () => runRef.current?.abort(), []);

  const check = checkPracticeAmount(amount, simulatedSol);
  const amt = check.ok ? check.amount : null;
  const recipientIsPractice = isPracticeAddress(chain, recipient);
  const recipientCheck = recipientIsPractice ? null : recipient.trim() ? validateXchainRecipient(chain, recipient) : { ok: false as const, error: "Enter an address, or put the practice address back." };
  // Simulated local estimate (option A): no server call, no too-small error.
  const estimate = amt ? simulatedPracticeEstimate(amt, sym) : null;
  const canReview = Boolean(amt && estimate && (!recipientCheck || recipientCheck.ok) && stage.kind === "form");

  function pickChain(c: XchainChainId) {
    if (c === chain) return;
    setPicked(destinationForTarget(targetsOnChain(c)[0]!.id));
    // Chain switch replaces only the auto practice address; a pasted
    // address is never overwritten (same rule as the mainnet panel).
    if (!recipientTouched) setRecipient(practiceAddress(c));
  }

  async function run(s: Extract<Stage, { kind: "review" }>) {
    // Synchronous guard: a double-tap before the running stage renders must
    // start one simulated run, so it can only ever credit once.
    if (runningRef.current) return;
    runningRef.current = true;
    const ctrl = new AbortController();
    runRef.current = ctrl;
    const dest = target;
    const toPracticeAddress = recipientIsPractice;
    setStage({ kind: "running", amount: s.amount, estimate: s.estimate, step: 0 });
    try {
      const result = await runPracticeSwap(
        { amountSol: s.amount, to: dest.id, estimatedOut: s.estimate.estimatedOut },
        { signal: ctrl.signal, onStep: (step) => setStage({ kind: "running", amount: s.amount, estimate: s.estimate, step }) },
      );
      // Only a finished run mirrors in Practice balances. Close/cancel aborts
      // above and never reaches this line, so it credits and debits nothing.
      const outcome = applyPracticeXchain({
        id: result.id,
        amountSol: s.amount,
        target: { id: dest.id, chain: dest.chain, symbol: dest.symbol, name: dest.name },
        estimatedOut: s.estimate.estimatedOut,
        estimatedOutUsd: s.estimate.estimatedOutUsd,
        toPracticeAddress,
      });
      setStage({ kind: "done", result, outcome });
    } catch {
      /* closed mid-run: no credit, no debit */
    } finally {
      runningRef.current = false;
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
                  onClick={() => setPicked(dest)}
                  className={`h-11 rounded-control text-sm font-semibold ${on ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border border-transparent bg-[#18181B] text-fg"}`}
                >
                  {dest.symbol}
                </button>
              );
            })}
          </div>
          <p className="mt-2.5 text-xs leading-relaxed text-muted">
            Swap practice SOL for {target.native ? `native ${sym} on ${net.name}` : `${sym} on ${net.name}`}, delivered to your practice address there. Simulated on this device — nothing is sent and no order is made; when it finishes, the practice {sym} shows on Practice Home. A real swap needs a Mainnet Wallet, beta cap {XCHAIN_MAX_SOL} SOL, and its estimate is not guaranteed.
          </p>

          <div className="relative mt-3">
            <div className="rounded-card border border-line bg-surface p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold tracking-wide text-muted uppercase">You pay</p>
                <div className="flex gap-1.5">
                  {[25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      aria-label={`Use ${pct}% of practice balance`}
                      disabled={practicePercentAmount(simulatedSol, pct) === null}
                      className="h-7 rounded-full border border-accent/40 px-2 text-xs font-medium text-accent tabular-nums active:bg-accent/15 disabled:opacity-40"
                      onClick={() => {
                        const next = practicePercentAmount(simulatedSol, pct);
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
                  <TokenMark small symbol="SOL" />
                  <span className="text-base font-semibold">SOL</span>
                </span>
                <input
                  inputMode="decimal"
                  aria-label="You pay amount (practice SOL)"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="0"
                  className="w-full min-w-0 scroll-mb-36 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none"
                />
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span className="truncate">{simulatedSol !== null ? <>Balance {formatAmt(simulatedSol)} practice SOL</> : "Balance … practice SOL"}</span>
                <span className="shrink-0 tabular-nums">{estimate ? `≈ ${formatUsd(estimate.estimatedOutUsd + estimate.feeUsd)}` : ""}</span>
              </div>
            </div>
            <div aria-hidden className="absolute top-1/2 left-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line bg-bg text-accent">
              <ArrowDown className="size-4" />
            </div>
            <div className="h-2" />
            <div className="rounded-card border border-line bg-surface p-4">
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">You receive</p>
              <div className="mt-2 flex items-center gap-3">
                <span className="inline-flex h-11 max-w-[60%] shrink-0 items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-3 pl-1">
                  <span className="relative shrink-0">
                    <TokenMark small symbol={sym} src={CHAIN_ICON[chain]} />
                    <img src={CHAIN_ICON[chain]} alt="" width={12} height={12} draggable={false} className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border border-bg object-cover" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-base leading-tight font-semibold">{sym}</span>
                    <span className="block truncate text-[10px] leading-tight text-muted">on {net.name}</span>
                  </span>
                </span>
                <output aria-label="You receive amount (simulated estimate)" className={`w-full min-w-0 truncate text-right text-2xl font-semibold tabular-nums ${estimate ? "" : "text-muted"}`}>
                  {estimate ? (estimate.estimatedOut !== null ? formatAmt(estimate.estimatedOut) : `≈ ${formatUsd(estimate.estimatedOutUsd)}`) : "0"}
                </output>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span className="truncate">Estimated, not guaranteed · simulated estimate, not a live quote</span>
                <span className="shrink-0 tabular-nums">{estimate ? `≈ ${formatUsd(estimate.estimatedOutUsd)}` : ""}</span>
              </div>
            </div>
          </div>
          {amount && !check.ok ? <p className="mt-1.5 text-xs text-danger">{check.reason}</p> : null}

          <div className="mt-3 flex items-center gap-2 px-1 text-xs">
            <span className={`size-2 shrink-0 rounded-full ${estimate ? "bg-emerald-400" : "bg-muted"}`} />
            <span className="text-muted">{estimate ? `Simulated estimate ready · fees ≈ ${formatUsd(estimate.feeUsd)}` : "Enter an amount"}</span>
          </div>

          <Field label={`Your practice ${net.name} address`}>
            <input value={recipient} onChange={(e) => { setRecipient(e.target.value); setRecipientTouched(true); }} placeholder={net.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={`${inputCls} font-mono text-[14px]`} />
          </Field>
          {recipientCheck && !recipientCheck.ok ? <p className="mt-1.5 text-xs text-danger">{recipientCheck.error}</p> : null}
          {recipientIsPractice ? <p className="mt-1.5 text-xs text-emerald-300">This Playground wallet's practice {net.name} address — auto-filled, no real delivery.</p> : null}

          <div className="mt-3 flex gap-2 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200">
            <span>
              Only {net.name} network addresses work here. This is practice: no real {sym} is delivered, and editing the address means the practice {sym} is not credited on Practice Home.
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <GhostButton plain onClick={onClose}>
              Cancel
            </GhostButton>
            <PrimaryButton disabled={!canReview} onClick={() => amt && estimate && setStage({ kind: "review", amount: amt, estimate })}>
              Review practice
            </PrimaryButton>
          </div>
        </>
      ) : null}

      {stage.kind === "review" ? (
        <>
          <dl className="mt-3 space-y-2.5 rounded-control bg-[#18181B] px-3 py-3 text-sm">
            <Row k="You'd send" v={`${stage.amount} practice SOL`} strong />
            <Row k="You'd get (simulated)" v={stage.estimate.estimatedOut !== null ? `${formatAmt(stage.estimate.estimatedOut)} ${sym}` : `≈ ${formatUsd(stage.estimate.estimatedOutUsd)} of ${sym}`} strong gold />
            <Row k={`To (${net.name})`} v={recipientCheck?.ok ? shortAddr(recipientCheck.address) : `Practice ${net.name} address`} />
            <Row k="Simulated fees" v={`≈ ${formatUsd(stage.estimate.feeUsd)}`} />
          </dl>
          <p className="mt-2 text-xs text-muted">This is a simulation. No real SOL leaves any wallet and no swap order is created; only Practice balances move. A real swap to other chains needs a Mainnet Wallet.</p>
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
                {stage.outcome === "credited" && stage.result.estimatedOut !== null
                  ? `Credited about ${formatAmt(stage.result.estimatedOut)} practice ${sym} on Practice Home; ${stage.result.amountSol} practice SOL left this Playground wallet. A real swap's amount moves with the market and is not guaranteed.`
                  : stage.outcome === "debited"
                    ? `${stage.result.amountSol} practice SOL left this Playground wallet; the practice ${sym} went to the address entered, so nothing was credited on Practice Home.`
                    : stage.outcome === "duplicate"
                      ? "This practice swap was already counted once, so Practice balances did not move again."
                      : "Practice balances did not change: this coin has no simulated unit rate, or the practice SOL balance changed during the run. Try again from the form."}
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
