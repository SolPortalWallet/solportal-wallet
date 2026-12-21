// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Playground (Practice mode) version of "Swap to other chains". A simulation only:
 *
 * - The estimate is simulated locally (option A): no server quote, no too-small
 *   route error, no shared quote budget spent while recording a demo.
 * - It NEVER calls any quote or swap-creation endpoint, never creates an Instaswap order, never signs or sends
 *   SOL (devnet or mainnet), and never touches the Playground balances.
 *
 * Keep this module free of the swap-creation and send paths; xchain-practice.test.ts checks for them.
 */
import { XCHAIN_STEPS, parseXchainAmount } from "@/lib/vela/xchain";
import type { XchainChainId } from "@/lib/vela/xchain-targets";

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

/**
 * Clearly fake practice recipient per chain kind, auto-filled so the demo
 * never asks for a real address. Deliberately not a usable address (the EVM
 * one is not hex, the others carry the word PRACTICE), so real funds can
 * never be sent to it by mistake. Never derived from any phrase: skip-phrase
 * sandbox wallets have none, and a shown real 0x would invite real funds.
 */
export function practiceAddress(chain: XchainChainId): string {
  if (chain === "ton") return "UQPRACTICE-practice-address-no-real-delivery";
  if (chain === "btc") return "bc1practicepracticepracticepracticepractice";
  return "0xPRACTICE00000000000000000000000000000000";
}

/** True only for the auto-filled practice address of this chain. */
export function isPracticeAddress(chain: XchainChainId, value: string): boolean {
  return value.trim() === practiceAddress(chain);
}

export type PracticeEstimate = {
  /** Simulated units out, null when the coin has no illustrative rate (never invented). */
  estimatedOut: number | null;
  estimatedOutUsd: number;
  feeUsd: number;
  simulated: true;
};

/**
 * Illustrative rates for the simulated estimate only. Round numbers on
 * purpose and labelled simulated on screen: this is a demo of the flow,
 * never a market quote. Unknown coins get a simulated USD value only.
 */
const ILLUSTRATIVE_USD: Record<string, number> = {
  SOL: 60,
  ETH: 3000,
  BTC: 90000,
  BNB: 600,
  GRAM: 1.5,
  TON: 1.5,
  USDC: 1,
  USDT: 1,
};

/** Simulated local estimate: 1% illustrative fee, no network, no minimum. */
export function simulatedPracticeEstimate(amountSol: string, symbol: string): PracticeEstimate | null {
  const amount = Number(amountSol);
  if (!(amount > 0) || !Number.isFinite(amount)) return null;
  const grossUsd = amount * ILLUSTRATIVE_USD.SOL!;
  const feeUsd = grossUsd * 0.01;
  const estimatedOutUsd = grossUsd - feeUsd;
  const rate = ILLUSTRATIVE_USD[symbol.toUpperCase()];
  return {
    estimatedOut: rate ? estimatedOutUsd / rate : null,
    estimatedOutUsd,
    feeUsd,
    simulated: true,
  };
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
