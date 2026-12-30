// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules for Telegram "Pay from another Solana wallet": no wallet connection and no
 * signing here. SolPortal creates one guarded Instaswap order, then the user sends the exact
 * SOL themselves from the public self-custody address they named (also the refund address).
 * Anything missing, mismatched, memo-bearing or too close to expiry fails closed before a
 * deposit address is shown.
 */
import { isSolanaAddress } from "./address.ts";
import { XCHAIN_REVERSE_EXPIRY_MARGIN_MS, isOtherToSolFromId, parseXchainAmount, parseXchainOtherAmount, telegramXchainIdAllowed, validateXchainRecipient, chainForXchainId, type XchainState } from "./xchain.ts";
import { checkXchainOrder, type XchainApproved, type XchainCreated, type XchainGuardResult } from "./xchain-guard.ts";
import type { LocalSwap } from "./xchain-client.ts";

export type ExternalSenderCheck = { ok: true; address: string } | { ok: false; error: string };

/** Public sending address only. SolPortal's own address is refused: that is the other choice. */
export function checkExternalSender(value: string, ownSolanaAddress: string): ExternalSenderCheck {
  const address = value.trim();
  if (!address) return { ok: false, error: "Paste the public Solana address you will send from." };
  if (!isSolanaAddress(address)) return { ok: false, error: "That isn't a valid Solana wallet address. Copy the public address again — never a recovery phrase or private key." };
  if (address === ownSolanaAddress.trim()) return { ok: false, error: "That is this SolPortal wallet's address. Paste the other wallet you will send from, or choose Pay with SolPortal." };
  return { ok: true, address };
}

export type ExternalApproved = XchainApproved & { senderAddress: string };
export type ExternalCreated = XchainCreated & { refundAddress?: unknown };

/**
 * Forward order guard (route, recipient, SOL deposit, exact amount within drift and the
 * 1 SOL cap, 1% output, 5% service fee) plus the external-only rules: Telegram forward
 * coins only, refund echoed back as exactly the named sender, no memo, and a real expiry
 * with the same five-minute margin the reverse route requires.
 */
export function checkExternalXchainOrder(approved: ExternalApproved, created: ExternalCreated, now = Date.now()): XchainGuardResult {
  if (!telegramXchainIdAllowed(approved.to, "sol_to_other"))
    return { ok: false, reason: "mismatch_target", error: "That swap isn't available here. Nothing was sent." };
  const base = checkXchainOrder(approved, created, now);
  if (!base.ok) return base;
  if (typeof created.refundAddress !== "string" || created.refundAddress.trim() !== approved.senderAddress.trim())
    return { ok: false, reason: "mismatch_recipient", error: "The order's refund address isn't the wallet you named. Nothing was sent." };
  const swap = created.swap!;
  if (!isSolanaAddress(swap.depositAddress!))
    return { ok: false, reason: "mismatch_deposit", error: "The swap provider returned an invalid Solana deposit address. Nothing was sent." };
  if (swap.depositMemo !== null)
    return { ok: false, reason: "mismatch_deposit", error: "This route needs a deposit memo, so paying from another wallet is turned off for this swap. Nothing was sent." };
  const expiry = typeof swap.expiresAt === "string" ? new Date(swap.expiresAt).getTime() : NaN;
  if (!Number.isFinite(expiry) || expiry <= now + XCHAIN_REVERSE_EXPIRY_MARGIN_MS)
    return { ok: false, reason: "expiry_too_soon", error: "The deposit address expires too soon. Get a fresh quote. Nothing was sent." };
  return base;
}

/**
 * Solana Pay transfer request for the QR: deposit address and the exact SOL amount, with a
 * plain label/message. No reference account and no memo — Instaswap detection must see a
 * plain transfer. Null rather than a QR for anything invalid or over the beta cap.
 */
export function solanaPayDepositUrl(depositAddress: string, exactSol: string, receiveSymbol: string): string | null {
  const amount = parseXchainAmount(exactSol);
  if (!amount || !isSolanaAddress(depositAddress)) return null;
  const params = new URLSearchParams({ amount, label: "SolPortal", message: `SOL to ${receiveSymbol} swap deposit` });
  return `solana:${depositAddress.trim()}?${params.toString()}`;
}

/** May deposit instructions (QR and copy actions) be shown right now? */
export function externalDepositUsable(swap: LocalSwap, state: XchainState, depositSeen: boolean, now = Date.now()): boolean {
  if (swap.external !== true || swap.depositMemo || state !== "awaiting_deposit" || depositSeen) return false;
  if (swap.direction === "other_to_sol") {
    if (!isOtherToSolFromId(swap.from) || swap.to !== "sol.sol") return false;
    const chain = chainForXchainId(swap.from)!;
    if (!validateXchainRecipient(chain, swap.depositAddress).ok) return false;
    if (!swap.refundAddress || !validateXchainRecipient(chain, swap.refundAddress).ok) return false;
    if (!swap.recipientAddress || !isSolanaAddress(swap.recipientAddress)) return false;
    if (parseXchainOtherAmount(swap.depositAmount, swap.from) !== swap.depositAmount) return false;
  } else {
    if (!telegramXchainIdAllowed(swap.to, "sol_to_other")) return false;
    if (!swap.refundAddress || !isSolanaAddress(swap.refundAddress)) return false;
    if (!solanaPayDepositUrl(swap.depositAddress, swap.depositAmount, "GRAM")) return false;
  }
  const expiry = swap.expiresAt ? new Date(swap.expiresAt).getTime() : NaN;
  // The same five-minute margin as creation: a QR usable to the last second invites a late send
  // while the user is switching wallets.
  return Number.isFinite(expiry) && expiry > now + XCHAIN_REVERSE_EXPIRY_MARGIN_MS;
}

/** Tracker polling: an external deposit has no local signature, so it is polled until final. */
export function localSwapNeedsTracking(swap: LocalSwap): boolean {
  return Boolean(swap.sig) || swap.depositOutcome === "unknown" || swap.external === true;
}

/**
 * One creation at a time. A second tap while the first call is in flight gets null and
 * makes no call, so a double tap cannot create two orders.
 */
export function singleFlight<T>(): (run: () => Promise<T>) => Promise<T> | null {
  let busy = false;
  return (run) => {
    if (busy) return null;
    busy = true;
    return run().finally(() => {
      busy = false;
    });
  };
}
