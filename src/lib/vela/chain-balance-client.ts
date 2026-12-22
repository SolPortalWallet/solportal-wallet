// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Browser side of /api/chain-balance. Any failure is a null balance (the screen shows "—"). */
export type BalanceChain = "eth" | "bsc" | "base" | "btc" | "ton";

export async function fetchChainBalance(chain: BalanceChain, address: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(`/api/chain-balance?chain=${chain}&address=${encodeURIComponent(address)}`, { cache: "no-store", signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { balance?: unknown };
    return typeof body.balance === "string" && /^\d+(\.\d+)?$/.test(body.balance) ? body.balance : null;
  } catch {
    return null;
  }
}
