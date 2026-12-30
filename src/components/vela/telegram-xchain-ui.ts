// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure screen rules for the Telegram two-way cross-chain panel: which coins the dropdown
 * offers, what they are called there, which saved swaps a panel may show, and the reverse
 * amount helpers. Kept out of the components so the rules are testable without a DOM.
 *
 * Naming: GRAM is TON renamed — the same native coin, internal id "ton.ton", never a second
 * "ton.gram" entry next to it. Only the Telegram panel says GRAM for ton.ton; the web panel
 * keeps its own curated list (GRAM, TON and USDT as Instaswap lists them) untouched, and the
 * rest of the Telegram app still says TON.
 */
import {
  XCHAIN_MAX_TON,
  XCHAIN_MAX_TON_NANO,
  XCHAIN_STEPS,
  decimalToNano,
  targetLabel,
  targetSymbol,
  telegramXchainIdAllowed,
  type TelegramXchainForwardId,
} from "@/lib/vela/xchain";
import { isOtherToSolLocalSwap, isTonToSolLocalSwap, type LocalSwap } from "@/lib/vela/xchain-client";

/** The dropdown, in order. The native coin carries its old name so nobody hunts for TON. */
export const TELEGRAM_COIN_OPTIONS: ReadonlyArray<{ id: TelegramXchainForwardId; label: string }> = [
  { id: "ton.ton", label: "GRAM (prev. TON)" },
  { id: "ton.usdt", label: "USDT on TON" },
];

/** Symbol a panel shows for a coin id. Telegram calls the native coin GRAM; web is unchanged. */
export function xchainDisplaySymbol(id: unknown, tonOnly = false): string {
  if (tonOnly && id === "ton.ton") return "GRAM";
  return targetSymbol(id);
}

/** "GRAM", "USDT on TON" in Telegram; the web label ("TON on TON", "USDT on Ethereum") elsewhere. */
export function xchainDisplayLabel(id: unknown, tonOnly = false): string {
  if (tonOnly && id === "ton.ton") return "GRAM";
  if (tonOnly && id === "ton.usdt") return "USDT on TON";
  return targetLabel(id);
}

/**
 * May a forward panel quote, create, sign or show this destination? Telegram: exactly the
 * backend forward set (ton.ton | ton.usdt). Web: whatever it already allowed.
 */
export function forwardPanelIdAllowed(id: unknown, tonOnly = false): boolean {
  return !tonOnly || telegramXchainIdAllowed(id, "sol_to_other");
}

/**
 * May this panel show a saved swap? A reverse record only ever shows in Telegram (the web
 * panel has no reverse route, and its forward row would read the pinned amountSol as
 * "0 SOL"); a forward record in Telegram must be one of the two TON-network coins, so an
 * old ton.gram or Ethereum swap saved on the same device stays out.
 */
export function localSwapVisible(s: LocalSwap, tonOnly = false): boolean {
  if (isTonToSolLocalSwap(s)) return telegramXchainIdAllowed(s.from, "ton_to_sol"); // web GRAM reverse too (Joe 2026-12-30)
  // A record claiming the reverse direction but not shaped like one is shown nowhere:
  // rendering it forward is exactly the "0 SOL" mislabel.
  if (s.direction === "ton_to_sol") return false;
  if (isOtherToSolLocalSwap(s)) return !tonOnly;
  if (s.direction === "other_to_sol") return false;
  if (s.external === true && !tonOnly) return false; // Telegram external pay; web reverse handled above
  return forwardPanelIdAllowed(s.to, tonOnly);
}

/** Recent-row label, direction first: "50 GRAM → SOL", "0.5 SOL → USDT on TON". */
export function localSwapLabel(s: LocalSwap, tonOnly = false): string {
  if (isTonToSolLocalSwap(s)) return `${s.amountTon} GRAM → SOL`;
  if (isOtherToSolLocalSwap(s)) return `${s.amountDeposit} ${targetSymbol(s.from)} → SOL`;
  return `${s.amountSol} SOL → ${xchainDisplayLabel(s.to, tonOnly)}`;
}

/**
 * Why a coin cannot run in reverse, or null when it can. Only the native coin can: USDT on
 * TON is a jetton and the provider's jetton deposit terms are not proven, so the panel says so plainly and
 * makes no quote or order call for it.
 */
export function reverseBlockedReason(id: unknown): string | null {
  if (telegramXchainIdAllowed(id, "ton_to_sol")) return null;
  if (id === "ton.usdt")
    return "USDT → SOL isn't available yet — only GRAM (prev. TON) can swap back to SOL for now. You can send USDT from Home, and SOL → USDT still works.";
  return "That swap isn't available here.";
}

/** Tracker step, said for the direction that actually ran. */
export function xchainStepLabel(step: (typeof XCHAIN_STEPS)[number], paySym: string, outSym: string): string {
  if (step === "awaiting_deposit") return `Waiting for your ${paySym}`;
  if (step === "deposit_detected") return `${paySym} received`;
  if (step === "swapping") return `Swapping to ${outSym}`;
  return `${outSym} delivered`;
}

/**
 * Red line for a typed reverse amount that cannot be used, or null when the box is empty or
 * the amount parses. Over the cap is named as the cap, not as a bad amount.
 */
export function tonAmountError(input: string, parsed: string | null): string | null {
  if (!input || parsed) return null;
  const nano = decimalToNano(input);
  if (nano !== null && nano > XCHAIN_MAX_TON_NANO) return `Beta cap: up to ${XCHAIN_MAX_TON} GRAM per swap, network fee on top.`;
  return "Enter an amount in GRAM, up to 9 decimals.";
}

/**
 * Percent chip -> amount box text, in nanotons throughout: a share of what can actually be
 * swapped (balance less the fee reserve, never over the beta cap), so 100% still leaves the
 * network fee behind. Null when nothing is swappable.
 */
export function percentTonInput(balanceNano: bigint, pct: number, feeReserveNano: bigint): string | null {
  const usable = balanceNano - feeReserveNano;
  if (usable <= 0n || pct <= 0) return null;
  const capped = usable > XCHAIN_MAX_TON_NANO ? XCHAIN_MAX_TON_NANO : usable;
  const nano = (capped * BigInt(Math.round(pct))) / 100n;
  if (nano <= 0n) return null;
  const whole = nano / 1_000_000_000n;
  const frac = String(nano % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
