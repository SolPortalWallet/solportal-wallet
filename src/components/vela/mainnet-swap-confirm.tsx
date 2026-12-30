// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw, X } from "lucide-react";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { formatSol } from "@/lib/vela/mainnet-core";
import { betaCapLine, feeLine, readableSwapError } from "@/lib/vela/mainnet-swap";
import type { PreparedSwap } from "@/lib/vela/mainnet-swap-client";
import { rawToUi, slippageLabel } from "@/lib/vela/swap-quote";
import { GhostButton, PrimaryButton, TokenMark } from "@/components/vela/ui";
import { SwipeToConfirm } from "@/components/vela/mainnet-ui";
import { MainnetSuccessSheet } from "@/components/vela/mainnet-success";
import { OutLink } from "@/components/vela/out-link";
import { isBlockhashExpired } from "@/lib/vela/tx-landing";
import { useMarket } from "@/lib/vela/use-market";
import { chunkErrorText, importFresh, runCritical } from "@/lib/vela/chunk-reload";

export type SwapSideInfo = { symbol: string; mint: string; decimals: number };

/** Wording for the sheet; Stake reuses the swap confirm with its own words. */
export type SwapConfirmLabels = { title: string; idle: string; busy: string; verb: string };
const SWAP_LABELS: SwapConfirmLabels = { title: "Confirm swap", idle: "Swipe to swap", busy: "Swapping…", verb: "Swapped" };

/** A quote older than this can't be swiped; the user refreshes it first. */
export const QUOTE_MAX_AGE_MS = 40_000;

type Stage =
  | { kind: "confirm" }
  | { kind: "sending"; sig: string | null }
  | { kind: "done"; sig: string }
  | { kind: "error"; message: string; sig: string | null; expired: boolean };

/** Dropped before landing (expired blockhash): it can never land, so a fresh rebuild is safe. */
function droppedUnlanded(e: unknown): boolean {
  const raw = e instanceof Error ? e.message : String(e);
  return isBlockhashExpired(e) || /blockhash not found|block height exceeded/i.test(raw);
}

function errMessage(e: unknown): string {
  const stale = chunkErrorText(e);
  if (stale) return stale;
  const raw = e instanceof Error ? e.message : String(e);
  if (/0x1771|SlippageToleranceExceeded|Custom":6001/i.test(raw)) return "The price moved past your slippage, so the swap failed on-chain. Nothing was swapped (only the network fee was used).";
  if (/InstructionError|InsufficientFunds|insufficient lamports|"Custom"/i.test(raw)) return readableSwapError(raw);
  if (/blockhash not found|block height exceeded/i.test(raw)) return "The quote expired before it landed. Nothing was sent; refresh and try again.";
  if (/load failed/i.test(raw)) return "Connection dropped. Check Solscan before trying again.";
  return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
}

export function MainnetSwapConfirm({
  prepared,
  input,
  output,
  onClose,
  onRefresh,
  onFinished,
  labels = SWAP_LABELS,
}: {
  labels?: SwapConfirmLabels;
  prepared: PreparedSwap;
  input: SwapSideInfo;
  output: SwapSideInfo;
  onClose: () => void;
  onRefresh: () => void;
  onFinished: () => void;
}) {
  const [stage, setStage] = useState<Stage>({ kind: "confirm" });
  const [now, setNow] = useState(() => Date.now());
  const sending = useRef(false);
  // While a finger is on the slider the quote is held as it was when the drag began, so the
  // countdown can't swap the slider for the refresh button (or disable it) mid-swipe. Sending
  // re-quotes and checks the result against this review anyway.
  const [heldStale, setHeldStale] = useState<boolean | null>(null);
  const [expiredDuringDrag, setExpiredDuringDrag] = useState(false);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const q = prepared.build.quote;
  const inUi = rawToUi(q.inAmount, input.decimals);
  const outUi = rawToUi(q.outAmount, output.decimals);
  const minUi = rawToUi(q.otherAmountThreshold, output.decimals);
  const impact = Math.abs(Number(q.priceImpactPct)) * 100;
  const feeSide = prepared.build.fee?.side ?? null;
  const feeToken = feeSide === "input" ? input : feeSide === "output" ? output : null;
  const feeUi = feeToken ? rawToUi(prepared.feeRaw.toString(), feeToken.decimals) : 0;
  const sim = prepared.summary.simulation;
  const age = now - prepared.preparedAt;
  const stale = heldStale ?? age > QUOTE_MAX_AGE_MS;
  const canSwipe = sim.ok && prepared.cap.ok && !stale;

  const symbolFor = (mint: string) => (mint === input.mint ? input : mint === output.mint ? output : null);
  const changes = sim.ok
    ? [
        { label: "SOL", value: sim.solDelta },
        ...sim.tokenChanges
          .filter((c) => c.mint !== "So11111111111111111111111111111111111111112")
          .map((c) => {
            const side = symbolFor(c.mint);
            return { label: side?.symbol ?? `${c.mint.slice(0, 4)}…`, value: rawToUi(c.delta.replace(/^-/, ""), side?.decimals ?? 0) * (c.delta.startsWith("-") ? -1 : 1) };
          }),
      ]
    : [];

  const market = useMarket();
  if (stage.kind === "done") {
    const outPrice = market.tokens[output.symbol]?.priceUsd ?? 0;
    return (
      <MainnetSuccessSheet
        amount={`${formatAmt(outUi, 6)} ${output.symbol}`}
        usd={outPrice > 0 ? `≈ ${formatUsd(outUi * outPrice)}` : null}
        subline={`${labels.verb} ${formatAmt(inUi, 6)} ${input.symbol} → ${formatAmt(outUi, 6)} ${output.symbol}`}
        signatures={[stage.sig]}
        onClose={onFinished}
      />
    );
  }

  async function swap() {
    if (sending.current) return;
    sending.current = true;
    setStage({ kind: "sending", sig: null });
    let sig: string | null = null;
    try {
      // Lazy (audit M6): the swap client pulls in the mainnet session and keystore, which stay out of the startup
      // bundle. swap-view already loaded it to prepare this quote, so this resolves from the module cache.
      const { sendPreparedSwap } = await importFresh(() => import("@/lib/vela/mainnet-swap-client"));
      // Rebuilds with a fresh quote + blockhash, re-checks it against this review, then lands it.
      const done = await runCritical(() =>
        sendPreparedSwap(prepared, (s) => {
          sig = s;
          setStage({ kind: "sending", sig: s });
        }),
      );
      setStage({ kind: "done", sig: done });
    } catch (e) {
      setStage({ kind: "error", message: errMessage(e), sig, expired: droppedUnlanded(e) });
      sending.current = false;
    }
  }

  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end overscroll-contain bg-black/60" role="dialog" aria-modal="true" aria-label={`${labels.title} (mainnet)`}>
      {/* Option 2 Yellow/Black twin (Joe 2026-12-29): same look as Practice Approve.
          Visual only — swipe, sending, success, caps, fees and signer untouched.
          Stake reuses this confirm, so it gets the same skin with its own labels. */}
      <div className="max-h-[92%] overflow-y-auto overscroll-contain rounded-t-[28px] border-t-[3px] border-[#ffd21f] bg-black px-5 pt-4 pb-8">
        <div className="flex items-center justify-between gap-3">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-[#ffd21f] px-3 py-1.5 font-mono text-[10px] font-black tracking-[0.14em] text-black uppercase">
            <span className="size-1.5 rounded-full bg-black" aria-hidden />
            MAINNET · REAL SOL
          </p>
          {stage.kind === "confirm" || stage.kind === "error" ? (
            <button type="button" aria-label="Close" onClick={onClose} className="grid size-10 shrink-0 place-items-center text-muted">
              <X className="size-5" />
            </button>
          ) : null}
        </div>
        <p className="mt-3 font-mono text-xs font-bold tracking-[0.24em] text-[#ffd21f] uppercase">Verified</p>
        <h2 className="mt-1 text-[28px] leading-[1.05] font-black tracking-tight uppercase">
          {labels === SWAP_LABELS ? `Swap ${input.symbol} for ${output.symbol}` : labels.title}
        </h2>
        <p className="mt-1 text-xs text-muted">Real SOL · final once sent</p>

        {stage.kind === "confirm" || stage.kind === "error" ? (
          <>
            <div className="relative mt-4">
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#111113] px-3 py-3">
                <span className="flex min-w-0 items-center gap-2.5 font-bold">
                  <TokenMark symbol={input.symbol} />
                  <span className="truncate">{input.symbol}</span>
                </span>
                <span className="shrink-0 text-right font-bold text-[#ff7a59] tabular-nums">
                  −{formatAmt(inUi, 6)}
                  <span className="mt-0.5 block text-xs font-normal text-muted">You pay</span>
                </span>
              </div>
              <span
                aria-hidden
                className="absolute top-1/2 left-1/2 z-10 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-[#ffd21f]/70 bg-black text-sm font-black text-[#ffd21f]"
              >
                ↓
              </span>
              <div className="mt-2.5 flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#111113] px-3 py-3">
                <span className="flex min-w-0 items-center gap-2.5 font-bold">
                  <TokenMark symbol={output.symbol} />
                  <span className="truncate">{output.symbol}</span>
                </span>
                <span className="shrink-0 text-right font-bold text-[#ffd21f] tabular-nums">
                  +{formatAmt(outUi, 6)}
                  <span className="mt-0.5 block text-xs font-normal text-muted">You receive (est.)</span>
                </span>
              </div>
            </div>
            <dl className="mt-3 space-y-2.5 rounded-2xl border border-white/10 bg-[#111113] px-3 py-3 text-sm">
              <Row k="Minimum received" v={`${formatAmt(minUi, 6)} ${output.symbol}`} />
              <Row k="Price impact" v={`${impact < 0.01 ? "<0.01" : impact.toFixed(2)}%`} tone={impact > 5 ? "text-danger" : impact > 1 ? "text-amber-300" : undefined} />
              <Row k="Slippage" v={slippageLabel(q.slippageBps)} />
              <Row
                k="SolPortal fee"
                v={feeToken && feeUi > 0 ? `${feeLine(prepared.build.fee, prepared.build.feeBps)} · ${formatAmt(feeUi, 6)} ${feeToken.symbol}` : prepared.build.feeBps > 0 ? feeLine(prepared.build.fee, prepared.build.feeBps) : "None"}
              />
              <Row
                k="Network fee"
                v={prepared.networkFeeLamports > 0 ? `${prepared.networkFeeEstimated ? "≈ " : ""}${formatSol(prepared.networkFeeLamports)} SOL` : "—"}
              />
              {prepared.setupRentLamports > 0 ? <Row k="One-time fee account setup" v={`${formatSol(prepared.setupRentLamports)} SOL`} /> : null}
              <Row k="Route" v={q.route} />
              <Row k="Simulation" v={sim.ok ? "Will succeed" : "Would fail"} tone={sim.ok ? "text-[#ffd21f]" : "text-danger"} />
            </dl>
            {prepared.setupRentLamports > 0 ? (
              <p className="mt-2 text-[11px] text-pretty text-muted">First swap of this fee token ever: it opens SolPortal's fee account (rent, paid once).</p>
            ) : null}
            {!sim.ok ? <p className="mt-2 text-xs text-pretty break-words text-danger">{readableSwapError(sim.error, sim.logs)}</p> : null}
            {changes.length ? (
              <div className="mt-3 rounded-2xl border border-white/10 bg-[#111113] px-3 py-2.5 text-sm">
                <p className="text-xs text-muted">Balance changes (simulated, incl. fees)</p>
                {changes.map((c) => (
                  <p key={c.label} className="mt-1 flex justify-between tabular-nums">
                    <span>{c.label}</span>
                    <span className={c.value < 0 ? "text-[#ff7a59]" : "text-[#ffd21f]"}>
                      {c.value > 0 ? "+" : ""}
                      {formatAmt(c.value, 6)}
                    </span>
                  </p>
                ))}
              </div>
            ) : null}
            <p className={`mt-2 text-xs ${prepared.cap.ok ? "text-muted" : "font-semibold text-danger"}`}>
              {prepared.cap.ok
                ? betaCapLine(prepared.cap, prepared.request.flow, prepared.request.capLamports)
                : prepared.cap.reason}
            </p>
            {stage.kind === "error" ? (
              <div className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger" role="alert">
                {stage.message}
                {stage.sig ? (
                  <OutLink href={`https://solscan.io/tx/${stage.sig}`} copyText={stage.sig} className="mt-1 flex items-center gap-1 text-xs text-[#ffd21f]">
                    Check on Solscan <ExternalLink className="size-3" />
                  </OutLink>
                ) : null}
              </div>
            ) : null}
            {stale && stage.kind === "confirm" ? (
              <div className="mt-3">
                <PrimaryButton onClick={onRefresh} className="h-14 rounded-xl font-black" style={{ background: "#ffd21f", color: "#000" }}>
                  <RefreshCw className="mr-2 size-4" /> Quote expired · refresh
                </PrimaryButton>
                {expiredDuringDrag ? (
                  <p className="mt-2 text-center text-[11px] text-muted" role="status">
                    The quote expired while you were swiping. Nothing was sent; refresh for an updated quote.
                  </p>
                ) : null}
              </div>
            ) : stage.kind === "confirm" ? (
              <div className="mt-3">
                <SwipeToConfirm
                  label={`${labels.idle} ${formatAmt(inUi, 6)} ${input.symbol} for ${output.symbol}. Press Enter or Space to confirm.`}
                  idleText={labels.idle}
                  busyText={labels.busy}
                  disabled={!canSwipe}
                  onConfirm={() => void swap()}
                  onDragChange={(d) => {
                    const expired = Date.now() - prepared.preparedAt > QUOTE_MAX_AGE_MS;
                    if (d) {
                      setHeldStale(expired);
                      setExpiredDuringDrag(false);
                    } else {
                      setHeldStale(null);
                      if (expired && !sending.current) setExpiredDuringDrag(true);
                    }
                  }}
                />
                <p className="mt-2 text-center text-[11px] text-muted">Quote refreshes in {Math.max(0, Math.ceil((QUOTE_MAX_AGE_MS - age) / 1000))}s · real SOL, final once sent</p>
              </div>
            ) : stage.kind === "error" && stage.expired ? (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <GhostButton onClick={onClose} className="h-14 rounded-xl border-[#ffd21f]/40 bg-black font-bold">Close</GhostButton>
                <PrimaryButton onClick={() => void swap()} className="h-14 rounded-xl font-black" style={{ background: "#ffd21f", color: "#000" }}>
                  <RefreshCw className="mr-2 size-4" /> Try again
                </PrimaryButton>
                <p className="col-span-2 text-center text-[11px] text-muted">Try again gets a fresh quote and sends it only if it still matches this review.</p>
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <GhostButton onClick={onClose} className="h-14 rounded-xl border-[#ffd21f]/40 bg-black font-bold">Close</GhostButton>
                <PrimaryButton onClick={onRefresh} className="h-14 rounded-xl font-black" style={{ background: "#ffd21f", color: "#000" }}>New quote</PrimaryButton>
              </div>
            )}
          </>
        ) : null}

        {stage.kind === "sending" ? (
          <div className="mt-4 text-sm">
            <p className="flex items-center gap-2">
              <RefreshCw className="size-4 animate-spin text-[#ffd21f]" aria-hidden /> {stage.sig ? "Sent. Waiting for confirmation…" : "Fresh quote, signing and sending…"}
            </p>
            {stage.sig ? (
              <OutLink href={`https://solscan.io/tx/${stage.sig}`} copyText={stage.sig} className="mt-2 inline-flex items-center gap-1 text-xs text-[#ffd21f]">
                View on Solscan <ExternalLink className="size-3" aria-hidden />
              </OutLink>
            ) : null}
          </div>
        ) : null}

      </div>
    </div>
  );
}

function Row({ k, v, tone, strong }: { k: string; v: string; tone?: string; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-muted">{k}</dt>
      <dd className={`text-right break-words tabular-nums ${strong ? "font-semibold" : ""} ${tone ?? ""}`}>{v}</dd>
    </div>
  );
}
