// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, RefreshCw } from "lucide-react";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { XchainChainGrid, XchainCoinChips, XchainFlipMedallion, XchainOption2Header } from "@/components/vela/xchain-panel-ui";
import { XCHAIN_CHAIN_ICON as CHAIN_ICON, xchainCoinIcon, xchainOption2CardCls, xchainOption2CoinPillCls, xchainOption2PercentCls } from "@/components/vela/xchain-panel-format";
import {
  DEFAULT_XCHAIN_TARGET,
  XCHAIN_CHAINS,
  XCHAIN_MAX_SOL,
  bigXchainDestination,
  destinationForTarget,
  targetsOnChain,
  validateXchainRecipient,
  type XchainChainId,
  type XchainDestination,
} from "@/lib/vela/xchain";
import { PRACTICE_DONE, PRACTICE_LABEL, PRACTICE_STEPS, checkPracticeAmount, checkPracticeReverseAmount, isPracticeAddress, practiceAddress, practicePercentAmount, runPracticeSwap, simulatedPracticeEstimate, simulatedPracticeReverseEstimate, type PracticeEstimate, type PracticeResult, type PracticeXchainOutcome } from "@/lib/vela/xchain-practice";
import { useVela } from "@/lib/vela/store";
import { CompanionPrompt } from "@/components/vela/companion-prompt";

/**
 * "Swap to other chains" in the Playground (Practice mode). Same networks and coin chips as the real
 * sheet, but a simulation: the estimate is simulated locally (no server quote), and Review runs
 * simulated steps. It never creates an order and never sends SOL (devnet or mainnet). When the
 * simulated run finishes, Practice balances mirror it once: practice SOL is debited and the
 * practice coin is credited on Practice Home (applyPracticeXchain, idempotent by run id).
 */

const GOLD = "#e0b86a";
const inputCls = "h-12 w-full overflow-hidden rounded-full border border-[#ffd21f]/60 bg-black px-4 text-[16px] text-ellipsis whitespace-nowrap outline-none focus:border-[#ffd21f]";

type Stage = { kind: "form" } | { kind: "review"; amount: string; estimate: PracticeEstimate } | { kind: "running"; amount: string; estimate: PracticeEstimate; step: number } | { kind: "done"; result: PracticeResult; outcome: PracticeXchainOutcome };

function stepLabel(i: number, sym: string, reverse = false): string {
  const s = PRACTICE_STEPS[i];
  if (reverse) {
    if (s === "awaiting_deposit") return `Sending practice ${sym}`;
    if (s === "deposit_detected") return `Practice ${sym} received`;
    if (s === "swapping") return "Swapping to SOL";
    return "SOL delivered (practice)";
  }
  if (s === "awaiting_deposit") return "Sending practice SOL";
  if (s === "deposit_detected") return "Practice SOL received";
  if (s === "swapping") return `Swapping to ${sym}`;
  return `${sym} delivered (practice)`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block">
      <span className="mb-1.5 block text-sm font-bold text-fg">{label}</span>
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

export function PracticeXchainPanel({ simulatedSol, initialTarget, initialReverse = false, onClose }: { simulatedSol: number | null; initialTarget?: XchainDestination; initialReverse?: boolean; onClose: () => void }) {
  const [picked, setPicked] = useState<XchainDestination>(initialTarget ?? destinationForTarget(DEFAULT_XCHAIN_TARGET));
  // Big coins only in Practice too: a handed-over random coin becomes its chain's native.
  const target = bigXchainDestination(picked);
  const sym = target.symbol;
  const chain = target.chain;
  const net = XCHAIN_CHAINS[chain];
  const [amount, setAmount] = useState("");
  // Auto-filled practice address: the sandbox wallet already "has" one for
  // the demo, and it can never receive real funds. Editing it is allowed;
  // a replacement is validated the same way as the real sheet.
  const [recipient, setRecipient] = useState(() => practiceAddress(chain));
  const [recipientTouched, setRecipientTouched] = useState(false);
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [reverse, setReverse] = useState(initialReverse);
  const canReverse = target.id === "eth.eth" || target.id === "bsc.bnb" || target.id === "btc.btc" || target.id === "ton.gram" || target.id === "ton.ton";
  const holdings = useVela((state) => state.practiceChainHoldings);
  const heldCoin = holdings[target.id]?.amount ?? 0;
  const runRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const setToast = useVela((state) => state.setToast);
  const applyPracticeXchain = useVela((state) => state.applyPracticeXchain);
  const applyPracticeReverseXchain = useVela((state) => state.applyPracticeReverseXchain);
  useEffect(() => {
    if (initialTarget) setPicked(initialTarget);
  }, [initialTarget]);
  useEffect(() => () => runRef.current?.abort(), []);

  const check = reverse && canReverse ? checkPracticeReverseAmount(amount, heldCoin) : checkPracticeAmount(amount, simulatedSol);
  const amt = check.ok ? check.amount : null;
  const recipientIsPractice = isPracticeAddress(chain, recipient);
  const recipientCheck = recipientIsPractice ? null : recipient.trim() ? validateXchainRecipient(chain, recipient) : { ok: false as const, error: "Enter an address, or put the practice address back." };
  // Simulated local estimate (option A): no server call, no too-small error.
  const estimate = amt ? (reverse && canReverse ? simulatedPracticeReverseEstimate(amt, sym) : simulatedPracticeEstimate(amt, sym)) : null;
  const canReview = Boolean(amt && estimate && (reverse && canReverse ? true : (!recipientCheck || recipientCheck.ok)) && stage.kind === "form");

  function pickChain(c: XchainChainId) {
    if (c === chain) return;
    setPicked(destinationForTarget(targetsOnChain(c)[0]!.id));
    setAmount("");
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
      const outcome = reverse && canReverse
        ? applyPracticeReverseXchain({
            id: result.id,
            amountCoin: s.amount,
            source: { id: dest.id, chain: dest.chain, symbol: dest.symbol, name: dest.name },
            estimatedOutSol: s.estimate.estimatedOut,
            estimatedOutUsd: s.estimate.estimatedOutUsd,
          })
        : applyPracticeXchain({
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
      <div data-testid="xchain-practice-label">
        <XchainOption2Header title={reverse && canReverse ? `${sym} → SOL` : "Swap to other chains"} route={reverse && canReverse ? `Practice · ${net.name} > Solana` : `Practice · Solana > ${net.name}`} banner={PRACTICE_LABEL} />
      </div>

      {stage.kind === "form" ? (
        <>
          <XchainChainGrid chain={chain} onPick={pickChain} />
          <XchainCoinChips chain={chain} targetId={target.id} onPick={(dest) => { setPicked(dest); setAmount(""); }} />
          <p className="mt-2.5 text-xs leading-relaxed text-muted">
            {reverse && canReverse
              ? `Swap practice ${sym} back to practice SOL. Simulated on this device — nothing is sent and no order is made; when it finishes, practice SOL is credited once and practice ${sym} is debited once. A real swap back sends from your own ${net.name} wallet, beta cap ${XCHAIN_MAX_SOL} SOL worth.`
              : `Swap practice SOL for ${target.native ? `native ${sym} on ${net.name}` : `${sym} on ${net.name}`}, delivered to your practice address there. Simulated on this device — nothing is sent and no order is made; when it finishes, the practice ${sym} shows on Practice Home. A real swap needs a Mainnet Wallet, beta cap ${XCHAIN_MAX_SOL} SOL, and its estimate is not guaranteed.`}
          </p>

          <div className="relative mt-3">
            <div className={xchainOption2CardCls}>
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase">You pay</p>
                <div className="flex gap-1.5">
                  {[25, 50, 75, 100].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      aria-label={`Use ${pct}% of practice balance`}
                      disabled={practicePercentAmount(reverse && canReverse ? heldCoin : simulatedSol, pct) === null}
                      className={xchainOption2PercentCls}
                      onClick={() => {
                        const next = practicePercentAmount(reverse && canReverse ? heldCoin : simulatedSol, pct);
                        if (next) setAmount(next);
                      }}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <span className={xchainOption2CoinPillCls}>
                  <TokenMark key={reverse && canReverse ? sym : "SOL"} small symbol={reverse && canReverse ? sym : "SOL"} src={xchainCoinIcon(reverse && canReverse ? sym : "SOL")} />
                  <span className="text-base font-semibold">{reverse && canReverse ? sym : "SOL"}</span>
                </span>
                <input
                  inputMode="decimal"
                  aria-label={reverse && canReverse ? `You pay amount (practice ${sym})` : "You pay amount (practice SOL)"}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="0"
                  className="w-full min-w-0 scroll-mb-36 bg-transparent text-right text-2xl font-semibold tabular-nums outline-none"
                />
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 pr-14 text-xs text-muted">
                <span className="truncate">{reverse && canReverse ? <>Balance {formatAmt(heldCoin)} practice {sym}</> : simulatedSol !== null ? <>Balance {formatAmt(simulatedSol)} practice SOL</> : "Balance … practice SOL"}</span>
                <span className="shrink-0 tabular-nums">{estimate ? `≈ ${formatUsd(estimate.estimatedOutUsd + estimate.feeUsd)}` : ""}</span>
              </div>
            </div>
            <XchainFlipMedallion
              onFlip={canReverse ? () => { setReverse((r) => !r); setAmount(""); } : undefined}
              label={reverse ? `Flip direction: swap practice SOL for ${sym} instead` : `Flip direction: swap practice ${sym} for SOL instead`}
            />
            <div className="h-2" />
            <div className={xchainOption2CardCls}>
              <p className="text-xs font-bold tracking-[0.18em] text-[#ffd21f] uppercase">You receive</p>
              <div className="mt-2 flex items-center gap-3">
                <span className={`${xchainOption2CoinPillCls} max-w-[60%]`}>
                  <span className="relative shrink-0">
                    <TokenMark key={reverse && canReverse ? "SOL" : sym} small symbol={reverse && canReverse ? "SOL" : sym} src={xchainCoinIcon(reverse && canReverse ? "SOL" : sym)} />
                    {reverse && canReverse ? null : <img src={CHAIN_ICON[chain]} alt="" width={12} height={12} draggable={false} className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border border-bg object-cover" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-base leading-tight font-semibold">{reverse && canReverse ? "SOL" : sym}</span>
                    <span className="block truncate text-[10px] leading-tight text-muted">{reverse && canReverse ? "on Solana" : `on ${net.name}`}</span>
                  </span>
                </span>
                <output aria-label="You receive amount (simulated estimate)" className={`w-full min-w-0 truncate text-right text-2xl font-semibold tabular-nums ${estimate ? "" : "text-muted"}`}>
                  {estimate ? (estimate.estimatedOut !== null ? formatAmt(estimate.estimatedOut) : `≈ ${formatUsd(estimate.estimatedOutUsd)}`) : "0"}
                </output>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted">
                <span>Estimated, not guaranteed · simulated estimate, not a live quote</span>
                <span className="shrink-0 tabular-nums">{estimate ? `≈ ${formatUsd(estimate.estimatedOutUsd)}` : ""}</span>
              </div>
            </div>
          </div>
          {amount && !check.ok ? <p className="mt-1.5 text-xs text-danger">{check.reason}</p> : null}

          <div className="mt-3 flex items-center gap-2 px-1 text-xs">
            <span className={`size-2 shrink-0 rounded-full ${estimate ? "bg-emerald-400" : "bg-muted"}`} />
            <span className="text-muted">{estimate ? `Simulated estimate ready · fees ≈ ${formatUsd(estimate.feeUsd)}` : "Enter an amount"}</span>
          </div>

          {reverse && canReverse ? (
            <>
              <CompanionPrompt network={net.name} practice onAddCompanion={() => setToast("Practice only — add companion addresses in Security on your Mainnet Wallet.")} />
              <p className="mt-3 text-xs text-emerald-300">Practice SOL goes to this Playground wallet. No real {sym} is sent.</p>
            </>
          ) : (<>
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
          </>)}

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
            <Row k="You'd send" v={`${stage.amount} practice ${reverse && canReverse ? sym : "SOL"}`} strong />
            <Row k="You'd get (simulated)" v={stage.estimate.estimatedOut !== null ? `${formatAmt(stage.estimate.estimatedOut)} ${reverse && canReverse ? "SOL" : sym}` : `≈ ${formatUsd(stage.estimate.estimatedOutUsd)} of ${sym}`} strong gold />
            <Row k={reverse && canReverse ? "To (Solana)" : `To (${net.name})`} v={reverse && canReverse ? "This Playground wallet" : recipientCheck?.ok ? shortAddr(recipientCheck.address) : `Practice ${net.name} address`} />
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
                  {stepLabel(i, sym, reverse && canReverse)}
                </li>
              );
            })}
          </ol>
          {stage.kind === "done" ? (
            <div data-testid="xchain-practice-done" className="mt-3 rounded-control border border-emerald-300/40 bg-emerald-300/5 px-3 py-3 text-sm">
              <p className="font-semibold text-emerald-300">{PRACTICE_DONE}</p>
              <p className="mt-1 text-xs text-muted">
                {stage.outcome === "credited" && stage.result.estimatedOut !== null
                  ? reverse && canReverse
                    ? `Credited about ${formatAmt(stage.result.estimatedOut)} practice SOL; ${stage.result.amountSol} practice ${sym} left Practice Home. A real swap's amount moves with the market and is not guaranteed.`
                    : `Credited about ${formatAmt(stage.result.estimatedOut)} practice ${sym} on Practice Home; ${stage.result.amountSol} practice SOL left this Playground wallet. A real swap's amount moves with the market and is not guaranteed.`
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
