// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim links (devnet): the in-page setup steps shown before the create-link form.
 * There is no Devnet row in More, so the Claim links page makes the test wallet and
 * fetches test SOL in place instead of pointing users to another menu.
 *
 * Pure: no React, no storage, no network. claim-links-page.tsx renders these steps.
 */

export type DevnetSetupStep = "make-wallet" | "checking" | "get-sol" | "ready";

/**
 * Which step to show.
 * - no devnet wallet yet → "make-wallet"
 * - wallet, balance still loading → "checking"
 * - wallet with 0 SOL → "get-sol"
 * - wallet with SOL, or a balance we couldn't read (the form's simulation still guards) → "ready"
 */
export function devnetSetupStep(input: { hasWallet: boolean; balanceSol: number | null; balanceError?: boolean }): DevnetSetupStep {
  if (!input.hasWallet) return "make-wallet";
  if (input.balanceError) return "ready";
  if (input.balanceSol === null) return "checking";
  return input.balanceSol > 0 ? "ready" : "get-sol";
}

export const DEVNET_SETUP_COPY = {
  makeWalletTitle: "Make a test wallet first",
  makeWalletBody:
    "Claim links run on devnet, Solana's test network. Make a free test wallet right here. Its key stays in this browser, and its SOL is play money with no value.",
  makeWalletButton: "Make a test wallet",
  getSolTitle: "Add test SOL",
  getSolBody: "Your test wallet is ready. Get free test SOL to put in your first link.",
  getSolButton: "Get test SOL",
  faucetHint: "Your address is copied. Paste it on faucet.solana.com, pick Devnet, and request SOL. Then tap refresh here.",
} as const;

/** Same wording as the Devnet page for faucet trouble (cooldown, empty or unavailable faucet). */
export function faucetErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/cooldown/i.test(message)) return "You already got free SOL this hour. Try faucet.solana.com for more.";
  if (/faucet|airdrop|429/i.test(message)) return "The in-app faucet is unavailable right now. Use faucet.solana.com with your copied address.";
  if (/load failed|failed to fetch|networkerror|network request failed/i.test(message)) return "Connection dropped. Try again; nothing was sent.";
  return message.length > 160 ? `${message.slice(0, 160)}…` : message;
}
