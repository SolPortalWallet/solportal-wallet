// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Why Solana Market balance lines dash, in one honest sentence — or null.
 * Presentation only: reads nothing, loosens no completeness rule, and never
 * turns an unread balance into 0. Eligibility mirrors
 * solMarketBalanceForWallet (ready, mainnet, address, non-watched); loading,
 * a snapshot bound to another address, and a proven complete read say
 * nothing, so the line never flashes or blames the wrong wallet.
 */
export type MarketBalanceStatus = { kind: "locked" | "error" | "incomplete"; text: string; retry: boolean };

export function marketBalanceStatus(wallet: {
  ready: boolean;
  walletNetwork: string;
  address: string | null;
  watching: boolean;
  unlocked: boolean;
  solanaInView: boolean;
  holdings: {
    address: string | null;
    solLamports: number | null;
    tokensComplete: boolean;
    loading: boolean;
    error: string | null;
  } | null;
}): MarketBalanceStatus | null {
  if (!wallet.solanaInView || !wallet.ready || wallet.walletNetwork !== "mainnet" || !wallet.address || wallet.watching) return null;
  if (!wallet.unlocked) return { kind: "locked", text: "Unlock to see your balances. — means unread.", retry: false };
  const holdings = wallet.holdings;
  if (!holdings || holdings.loading || holdings.address !== wallet.address) return null;
  if (holdings.error) return { kind: "error", text: "Balances couldn't load. — means unread, not 0.", retry: true };
  // No SOL digits means no finished read to judge yet.
  if (holdings.solLamports === null) return null;
  if (holdings.tokensComplete !== true)
    return { kind: "incomplete", text: "Token balances couldn't be proven from this read. — means unread, not 0.", retry: false };
  return null;
}

/** One holdings-read balance: exact digits, or null for unread (never a fake 0). */
export type MarketRowBalance = { amountText: string | null; symbol: string };

/** Gold only on coins actually held; a true 0 and an unread dash stay muted. */
export function marketBalanceTone(balance: MarketRowBalance): string {
  return balance.amountText !== null && balance.amountText !== "0" ? "font-semibold text-[#e0b86a]" : "text-muted";
}
