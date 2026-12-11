// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Browser side of /api/ton-history. Any failure is null (the screen says it couldn't load). */
import { parseClientTonTxs, type TonTx } from "@/lib/vela/ton-parse";

export async function fetchTonHistory(address: string, signal?: AbortSignal): Promise<TonTx[] | null> {
  try {
    const res = await fetch(`/api/ton-history?address=${encodeURIComponent(address)}`, { cache: "no-store", signal });
    if (!res.ok) return null;
    return parseClientTonTxs(await res.json());
  } catch {
    return null;
  }
}
