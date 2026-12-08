// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
export async function api<T>(msg: Record<string, unknown>): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as { ok: boolean; result?: T; error?: string } | undefined;
  if (!res) throw new Error("SolPortal background did not respond");
  if (!res.ok) throw new Error(res.error ?? "Something went wrong");
  return res.result as T;
}

export function short(address: string | null | undefined, n = 4): string {
  if (!address) return "";
  return `${address.slice(0, n)}…${address.slice(-n)}`;
}

export { explorerAddress, explorerTx } from "../shared/networks.ts";
