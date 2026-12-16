// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Server-written credited-pool snapshot beside Token Check (2026-12-16).
 *
 * Token Check's memory cache is 120s and per-instance, so a coin sheet
 * opened on another instance would otherwise spend a second cold
 * CoinGecko check for a coin Swap just checked. When a check completes
 * with a real pools answer, the server writes the minimal pool fields
 * here for 15 minutes; the chart reads it back through strict shape
 * validation and re-runs `creditedPools()` itself. A client can never
 * write it, so no signed token and no new secret are needed. Fail-open
 * both ways: Redis absent or down means memory cache plus budgeted cold
 * checks only — still correct, just less warm. Residual, named: two
 * instances cold in the same seconds before a snapshot lands can each
 * spend one budgeted check; `tc:cold` bounds that, it does not vanish.
 */
import { sharedChartKv, type ChartKv } from "@/lib/vela/chart-store.server";
import { CREDITED_SNAPSHOT_TTL_MS, creditedSnapshotOf, parseCreditedSnapshot } from "@/lib/vela/solana-coin-chart";
import type { TokenCheckPool } from "@/lib/vela/token-check";

const keyOf = (mint: string) => `tccredited:v1:${mint}`;

export async function writeCreditedSnapshot(mint: string, generatedAt: number, pools: readonly TokenCheckPool[], kv: ChartKv | null = sharedChartKv): Promise<void> {
  if (kv) await kv.set(keyOf(mint), creditedSnapshotOf(mint, generatedAt, pools), CREDITED_SNAPSHOT_TTL_MS).catch(() => {});
}

export async function readCreditedSnapshot(
  mint: string,
  now: number,
  kv: ChartKv | null = sharedChartKv,
): Promise<{ generatedAt: number; pools: TokenCheckPool[] } | null> {
  if (!kv) return null;
  return parseCreditedSnapshot(await kv.get(keyOf(mint)).catch(() => null), mint, now);
}
