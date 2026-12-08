// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Playground (Practice mode) version of "Swap to other chains". A simulation only:
 *
 * - It may read a live estimate from /api/xchain/quote (read-only: quote-lite creates no order).
 * - It NEVER calls the swap-creation endpoint, never creates an Instaswap order, never signs or sends
 *   SOL (devnet or mainnet), and never touches the Playground balances.
 *
 * Keep this module free of the swap-creation and send paths; xchain-practice.test.ts checks for them.
 */
import { XCHAIN_STEPS, parseXchainAmount, type XchainQuote } from "@/lib/vela/xchain";
import { fetchXchainQuoteRetrying } from "@/lib/vela/xchain-client";

/** Plain label shown on every practice screen. */
export const PRACTICE_LABEL = "Practice — no real coins move";
export const PRACTICE_DONE = "Practice swap complete — no real coins moved";

/** Simulated steps, the same four the real tracker shows. */
export const PRACTICE_STEPS = XCHAIN_STEPS;
/** Pause between simulated steps (ms). Short: it only illustrates the flow. */
export const PRACTICE_STEP_MS = 1_200;

export type PracticeCheck = { ok: true; amount: string } | { ok: false; reason: string };

/**
 * Pure rule for the practice form: a readable amount, up to the same per-swap cap as the real sheet,
 * and no more than the Playground's simulated SOL.
 */
export function checkPracticeAmount(input: string, simulatedSol: number | null): PracticeCheck {
  if (!input.trim()) return { ok: false, reason: "Enter an amount." };
  const amount = parseXchainAmount(input);
  if (!amount) return { ok: false, reason: "Enter an amount up to the beta send limit." };
  if (simulatedSol !== null && Number(amount) > simulatedSol) return { ok: false, reason: "Not enough practice SOL in this Playground wallet." };
  return { ok: true, amount };
}

/** Live estimate for the practice sheet. Quote endpoint only (read-only), with the same quiet busy retry. */
export function practiceQuote(amount: string, opts: { signal?: AbortSignal; to?: string; onRetry?: () => void } = {}): Promise<{ quote: XchainQuote; at: number }> {
  return fetchXchainQuoteRetrying(amount, null, { signal: opts.signal, to: opts.to, onRetry: opts.onRetry });
}

export type PracticeResult = {
  /** Local id for the simulated run; never an Instaswap order id. */
  id: string;
  amountSol: string;
  to: string;
  estimatedOut: number | null;
  simulated: true;
};

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });

/**
 * Runs the simulated swap: walks the four steps with a short pause each and returns a result marked
 * `simulated`. Makes no network call of any kind.
 */
export async function runPracticeSwap(
  input: { amountSol: string; to: string; estimatedOut: number | null },
  opts: { onStep?: (index: number) => void; sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; signal?: AbortSignal } = {},
): Promise<PracticeResult> {
  const sleep = opts.sleep ?? wait;
  for (let i = 0; i < PRACTICE_STEPS.length; i++) {
    opts.onStep?.(i);
    await sleep(PRACTICE_STEP_MS, opts.signal);
  }
  return { id: `practice-${Date.now().toString(36)}`, amountSol: input.amountSol, to: input.to, estimatedOut: input.estimatedOut, simulated: true };
}
