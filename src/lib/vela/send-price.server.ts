// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Two-source USD price for SPL send cap valuation: Jupiter and
 * DexScreener, exact mint only, each with its fetch timestamp.
 * The client signer converts to SOL-per-unit per source and refuses
 * stale/divergent/unpriced via freshSendPrice; this route is a
 * quote, never authorization.
 */
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { splSendAsset } from "@/lib/vela/spl-send";
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";

export type SendPriceQuote = { source: "jupiter" | "dexscreener"; tokenUsd: number; solUsd: number; atMs: number };

async function dexPrice(mint: string): Promise<number | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const text = await readBoundedResponseText(res, 512_000);
    if (!text) return null;
    const body = JSON.parse(text) as unknown;
    if (!Array.isArray(body)) return null;
    let best: { price: number; liquidity: number } | null = null;
    for (const pair of body as Array<Record<string, unknown>>) {
      const base = pair.baseToken as Record<string, unknown> | undefined;
      if (base?.address !== mint) continue;
      const price = typeof pair.priceUsd === "string" ? Number(pair.priceUsd) : NaN;
      const liquidity = typeof (pair.liquidity as Record<string, unknown> | undefined)?.usd === "number"
        ? (pair.liquidity as Record<string, unknown>).usd as number : 0;
      if (Number.isFinite(price) && price > 0 && liquidity >= 10_000 && (!best || liquidity > best.liquidity)) best = { price, liquidity };
    }
    return best?.price ?? null;
  } catch { return null; }
}

const cache = new Map<string, { at: number; value: SendPriceQuote[] }>();
let windowStart = 0; let windowCount = 0;
const GLOBAL_PER_MINUTE = 60;

export async function loadSendPrices(mint: string, nowMs = Date.now()): Promise<SendPriceQuote[]> {
  if (!splSendAsset(mint)) return [];
  const hit = cache.get(mint);
  if (hit && nowMs - hit.at < 10_000) return hit.value;
  if (nowMs - windowStart >= 60_000) { windowStart = nowMs; windowCount = 0; }
  if (windowCount >= GLOBAL_PER_MINUTE) return hit?.value ?? [];
  windowCount++;
  const [jup, dexToken, dexSol] = await Promise.all([
    fetchJupiterPrices([mint, WSOL_MINT]).catch(() => []),
    dexPrice(mint),
    dexPrice(WSOL_MINT),
  ]);
  const out: SendPriceQuote[] = [];
  const jToken = jup.find((q) => q.mint === mint)?.priceUsd;
  const jSol = jup.find((q) => q.mint === WSOL_MINT)?.priceUsd;
  if (jToken && jToken > 0 && jSol && jSol > 0) out.push({ source: "jupiter", tokenUsd: jToken, solUsd: jSol, atMs: nowMs });
  if (dexToken && dexSol) out.push({ source: "dexscreener", tokenUsd: dexToken, solUsd: dexSol, atMs: nowMs });
  cache.set(mint, { at: nowMs, value: out }); // negative results cached too
  return out;
}
