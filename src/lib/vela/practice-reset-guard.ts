// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Two-tap guard for the destructive Practice rows in More ("Reset demo for
 * recording", "Erase demo wallet").
 *
 * Why: both resets clear practiceChainHoldings by design (restoring starter
 * SOL while keeping credited ETH/BNB/BTC/GRAM would double-count), but they
 * fired on one tap and never named the chain coins — so Joe's BNB/BTC/GRAM
 * Practice rows vanished silently on 2026-12-22 and read as a bug. The
 * first tap only arms the row and its subtitle names exactly what the
 * second tap clears; reset semantics themselves are unchanged.
 *
 * The arm is bound to the wallet it was armed on and expires, so switching
 * accounts or coming back later can never turn one tap into a reset.
 */
export type PracticeResetAction = "reset" | "erase";

export interface PracticeResetArm {
  action: PracticeResetAction;
  walletAddress: string;
  armedAt: number;
}

/** How long an armed row stays armed before the next tap only re-arms. */
export const PRACTICE_RESET_ARM_MS = 10_000;

export const PRACTICE_RESET_ARMED_SUBTITLE: Record<PracticeResetAction, string> = {
  reset: "Tap again to reset — clears your ETH, BNB, BTC and GRAM practice coins too",
  erase: "Tap again to erase — removes this demo wallet and its ETH, BNB, BTC and GRAM practice coins",
};

/**
 * Decide one tap. `execute` is true only for the second tap on the same
 * row, same wallet, inside the arm window; every other tap (first, other
 * row, expired, different wallet) only (re)arms.
 */
export function practiceResetTap(
  arm: PracticeResetArm | null,
  action: PracticeResetAction,
  walletAddress: string | null,
  now: number,
): { execute: boolean; arm: PracticeResetArm | null } {
  if (
    arm &&
    walletAddress &&
    arm.action === action &&
    arm.walletAddress === walletAddress &&
    now >= arm.armedAt &&
    now - arm.armedAt <= PRACTICE_RESET_ARM_MS
  ) {
    return { execute: true, arm: null };
  }
  return {
    execute: false,
    arm: walletAddress ? { action, walletAddress, armedAt: now } : null,
  };
}
