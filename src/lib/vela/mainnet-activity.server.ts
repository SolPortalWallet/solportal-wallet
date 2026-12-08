// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server side of Mainnet Activity: one Helius call for the newest transactions (parsed), with a
 * getSignaturesForAddress fallback. The Helius key never leaves the server. Read-only.
 */
import { heliusRpc } from "@/lib/vela/helius.server";
import {
  MAINNET_ACTIVITY_LIMIT,
  parseSignatureList,
  parseTransactionsForAddress,
  type MainnetActivityResponse,
} from "@/lib/vela/mainnet-activity";

export type ActivityRpc = (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; value: MainnetActivityResponse }>();

export function clearMainnetActivityCache(): void {
  cache.clear();
}

export async function loadMainnetActivity(address: string, rpc: ActivityRpc = heliusRpc, now = Date.now()): Promise<MainnetActivityResponse> {
  const hit = cache.get(address);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  let value: MainnetActivityResponse | null = null;
  try {
    const reply = await rpc(
      "getTransactionsForAddress",
      [
        address,
        {
          transactionDetails: "full",
          limit: MAINNET_ACTIVITY_LIMIT,
          sortOrder: "desc",
          encoding: "jsonParsed",
          // Same as X-ray: version 1 transactions exist on mainnet; a lower cap makes the RPC refuse them.
          maxSupportedTransactionVersion: 1,
          commitment: "confirmed",
        },
      ],
      8_000,
    );
    const items = parseTransactionsForAddress(reply, address);
    if (items) value = { address, items, parsed: true };
  } catch (error) {
    if (error instanceof Error && error.message === "HELIUS_UNAVAILABLE") throw error;
    /* fall back to signatures */
  }
  if (!value) {
    const reply = await rpc("getSignaturesForAddress", [address, { limit: MAINNET_ACTIVITY_LIMIT, commitment: "confirmed" }], 8_000);
    const root = reply as { error?: unknown } | null;
    if (!reply || root?.error) throw new Error("ACTIVITY_UNAVAILABLE");
    value = { address, items: parseSignatureList(reply), parsed: false };
  }
  cache.set(address, { at: now, value });
  if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  return value;
}
