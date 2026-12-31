// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Browser side of /api/chain-balance. Any failure is a null balance (the screen shows "—"). */
export type BalanceChain = "eth" | "bsc" | "btc" | "ton";

export async function fetchChainBalance(chain: BalanceChain, address: string, signal?: AbortSignal, token?: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/chain-balance?chain=${chain}&address=${encodeURIComponent(address)}${token ? `&token=${encodeURIComponent(token)}` : ""}`, { cache: "no-store", signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { balance?: unknown };
    return typeof body.balance === "string" && /^\d+(\.\d+)?$/.test(body.balance) ? body.balance : null;
  } catch {
    return null;
  }
}

/**
 * One balance read's truth for display: still reading, read failed, or a
 * real amount (including a real 0). A bare dash hid the first two apart —
 * Joe's phone showed USDC "0" beside USDT "—" with no way to tell whether
 * USDT was loading or unread (2026-12-31). Never invent a 0 for unread.
 */
export type BalanceRead = { settled: boolean; value: string | null };

export function balanceReadLabel(read: BalanceRead, symbol: string, suffix = ""): string {
  // A known amount shows immediately, even while a sibling leg retries.
  if (read.value !== null) return `${read.value} ${symbol}${suffix}`;
  if (!read.settled) return "Reading balance…";
  return "Couldn't read balance";
}

/**
 * Receive pill: a pinned token's own balance first, native gas second and
 * labeled as gas — never the native balance standing in for the token's
 * (Receive USDC on Ethereum showed "Balance: 0 ETH", Joe 2026-12-31).
 */
export function receiveBalancePill(
  token: { read: BalanceRead; symbol: string } | null,
  native: { read: BalanceRead; symbol: string },
): string {
  const part = (read: BalanceRead, symbol: string) =>
    !read.settled ? "…" : read.value === null ? "— (couldn't read)" : `${read.value} ${symbol}`;
  if (!token) return `Balance: ${part(native.read, native.symbol)}`;
  return `Balance: ${part(token.read, token.symbol)} · Gas: ${part(native.read, native.symbol)}`;
}
