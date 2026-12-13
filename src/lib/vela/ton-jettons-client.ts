// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Browser side of /api/ton-jettons. Any failure leaves every part null (unavailable, never zero). */
import { parseClientTonJettons, type TonJettonsReply } from "@/lib/vela/ton-jettons";

export async function fetchTonJettons(
  address: string,
  signal?: AbortSignal,
): Promise<TonJettonsReply> {
  try {
    const res = await fetch(`/api/ton-jettons?address=${encodeURIComponent(address)}`, {
      cache: "no-store",
      signal,
    });
    if (!res.ok) return { other: null, history: null, pinned: null };
    return parseClientTonJettons(await res.json());
  } catch {
    return { other: null, history: null, pinned: null };
  }
}
