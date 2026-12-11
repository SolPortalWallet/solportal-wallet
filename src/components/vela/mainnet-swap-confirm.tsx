// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw, X } from "lucide-react";
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { formatSol, MAINNET_SWAP_CAP_SOL } from "@/lib/vela/mainnet-core";
import { feeLine, readableSwapError } from "@/lib/vela/mainnet-swap";
import type { PreparedSwap } from "@/lib/vela/mainnet-swap-client";
import { rawToUi, slippageLabel } from "@/lib/vela/swap-quote";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { MainnetBanner, SwipeToConfirm } from "@/components/vela/mainnet-ui";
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
      <div className="max-h-[92%] overflow-y-auto overscroll-contain rounded-t-[28px] border-t border-[#e0b86a]/30 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{labels.title}</h2>
          {stage.kind === "confirm" || stage.kind === "error" ? (
            <button type="button" aria-label="Close" onClick={onClose} className="grid size-10 place-items-center text-muted">
              <X className="size-5" />
            </button>
          ) : null}
        </div>
        <div className="mt-2">
          <MainnetBanner />
        </div>

        {stage.kind === "confirm" || stage.kind === "error" ? (
          <>
            <dl className="mt-3 space-y-2.5 rounded-control bg-surface px-3 py-3 text-sm">
              <Row k="You pay" v={`${formatAmt(inUi, 6)} ${input.symbol}`} strong />
              <Row k="You receive (est.)" v={`${formatAmt(outUi, 6)} ${output.symbol}`} strong />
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
              <Row k="Simulation" v={sim.ok ? "Will succeed" : "Would fail"} tone={sim.ok ? "text-emerald-300" : "text-danger"} />
            </dl>
            {prepared.setupRentLamports > 0 ? (
              <p className="mt-2 text-[11px] text-pretty text-muted">First swap of this fee token ever: it opens SolPortal's fee account (rent, paid once).</p>
            ) : null}
            {!sim.ok ? <p className="mt-2 text-xs text-pretty break-words text-danger">{readableSwapError(sim.error, sim.logs)}</p> : null}
            {changes.length ? (
              <div className="mt-3 rounded-control border border-line px-3 py-2.5 text-sm">
                <p className="text-xs text-muted">Balance changes (simulated, incl. fees)</p>
                {changes.map((c) => (
                  <p key={c.label} className="mt-1 flex justify-between tabular-nums">
                    <span>{c.label}</span>
                    <span className={c.value < 0 ? "text-danger" : "text-emerald-300"}>
                      {c.value > 0 ? "+" : ""}
                      {formatAmt(c.value, 6)}
                    </span>
                  </p>
                ))}
              </div>
            ) : null}
            <p className={`mt-2 text-xs ${prepared.cap.ok ? "text-muted" : "font-semibold text-danger"}`}>
              {prepared.cap.ok
                ? `Beta swap limit: about ${formatSol(prepared.cap.spendLamports)} of ${MAINNET_SWAP_CAP_SOL} SOL (${prepared.cap.basis}).`
                : prepared.cap.reason}
            </p>
            {stage.kind === "error" ? (
              <div className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger" role="alert">
                {stage.message}
                {stage.sig ? (
                  <OutLink href={`https://solscan.io/tx/${stage.sig}`} copyText={stage.sig} className="mt-1 flex items-center gap-1 text-xs text-[#e0b86a]">
                    Check on Solscan <ExternalLink className="size-3" />
                  </OutLink>
                ) : null}
              </div>
            ) : null}
            {stale && stage.kind === "confirm" ? (
              <div className="mt-3">
                <PrimaryButton onClick={onRefresh}>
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
                <GhostButton onClick={onClose}>Close</GhostButton>
                <PrimaryButton onClick={() => void swap()}>
                  <RefreshCw className="mr-2 size-4" /> Try again
                </PrimaryButton>
                <p className="col-span-2 text-center text-[11px] text-muted">Try again gets a fresh quote and sends it only if it still matches this review.</p>
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <GhostButton onClick={onClose}>Close</GhostButton>
                <PrimaryButton onClick={onRefresh}>New quote</PrimaryButton>
              </div>
            )}
          </>
        ) : null}

        {stage.kind === "sending" ? (
          <div className="mt-4 text-sm">
            <p className="flex items-center gap-2">
              <RefreshCw className="size-4 animate-spin text-[#e0b86a]" aria-hidden /> {stage.sig ? "Sent. Waiting for confirmation…" : "Fresh quote, signing and sending…"}
            </p>
            {stage.sig ? (
              <OutLink href={`https://solscan.io/tx/${stage.sig}`} copyText={stage.sig} className="mt-2 inline-flex items-center gap-1 text-xs text-[#e0b86a]">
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
