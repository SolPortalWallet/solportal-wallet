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
  faucetHint: "Copy your test wallet address, paste it on faucet.solana.com, pick Devnet, and request SOL. This page checks for it on its own for a minute, or tap refresh.",
} as const;

/** Same wording as the Devnet page for faucet trouble (cooldown, empty or unavailable faucet). */
export function faucetErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/cooldown/i.test(message)) return "You already got free SOL this hour. Try faucet.solana.com for more.";
  if (/faucet|airdrop|429/i.test(message)) return "The in-app faucet is unavailable right now. Use faucet.solana.com with your copied address.";
  if (/load failed|failed to fetch|networkerror|network request failed/i.test(message)) return "Connection dropped. Try again; nothing was sent.";
  return message.length > 160 ? `${message.slice(0, 160)}…` : message;
}

/** The public devnet faucet. Opened synchronously in the tap so iOS Safari doesn't block the window. */
export const PUBLIC_FAUCET = "https://faucet.solana.com";

/* ---------------- Balance refresh ---------------- */

export type BalanceRead = { ok: true; sol: number } | { ok: false; error: string };

/** Reads the balance once and never throws: the page shows the error instead of swallowing it. */
export async function readBalance(read: () => Promise<number>): Promise<BalanceRead> {
  try {
    const sol = await read();
    if (typeof sol !== "number" || !Number.isFinite(sol) || sol < 0) return { ok: false, error: "The network sent back an unreadable balance." };
    return { ok: true, sol };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/429|too many/i.test(message)) return { ok: false, error: "The test network is busy. Wait a few seconds and refresh." };
    if (/load failed|failed to fetch|networkerror|network request failed|unreachable/i.test(message)) return { ok: false, error: "Connection dropped. Tap refresh again." };
    return { ok: false, error: message.length > 120 ? `${message.slice(0, 120)}…` : message || "Couldn't read the balance." };
  }
}

export function formatSol(sol: number): string {
  return sol.toFixed(9).replace(/\.?0+$/, "") || "0";
}

/** The line shown under the faucet steps after a manual refresh. */
export function balanceRefreshNote(r: BalanceRead): string {
  if (!r.ok) return `Couldn't check the balance: ${r.error}`;
  if (r.sol > 0) return `Test SOL arrived: ${formatSol(r.sol)} SOL.`;
  return "Still 0 SOL. The faucet can take a few seconds. Make sure you pasted this wallet's address and picked Devnet.";
}

export const FAUCET_POLL_INTERVAL_MS = 5_000;
export const FAUCET_POLL_MAX_MS = 60_000;

type Schedule = (fn: () => void, ms: number) => () => void;
const defaultSchedule: Schedule = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

/**
 * After the faucet opens: re-read the balance every intervalMs for up to maxMs, stopping as soon as
 * SOL shows up. Reads never overlap. Returns stop(); onResult gets every read.
 */
export function startBalancePoll(opts: {
  read: () => Promise<BalanceRead>;
  onResult: (r: BalanceRead) => void;
  intervalMs?: number;
  maxMs?: number;
  schedule?: Schedule;
}): () => void {
  const interval = opts.intervalMs ?? FAUCET_POLL_INTERVAL_MS;
  const max = opts.maxMs ?? FAUCET_POLL_MAX_MS;
  const schedule = opts.schedule ?? defaultSchedule;
  let stopped = false;
  let cancel: (() => void) | null = null;
  let elapsed = 0;
  const tick = async () => {
    cancel = null;
    if (stopped) return;
    elapsed += interval;
    const r = await opts.read();
    if (stopped) return;
    opts.onResult(r);
    if (r.ok && r.sol > 0) return; // arrived: stop
    if (elapsed + interval <= max) cancel = schedule(() => void tick(), interval);
  };
  cancel = schedule(() => void tick(), interval);
  return () => {
    stopped = true;
    cancel?.();
    cancel = null;
  };
}
