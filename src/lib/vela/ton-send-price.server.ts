// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Two-source GRAM-per-coin price for the PR2 jetton send value cap:
 * (1) SolPortal's pinned pool sell quote (exact master/pool, existing
 * DeDust/STON.fi identity checks), (2) DexScreener exact-master USD
 * ratio against pinned pTON. Pinned registry ids only. A quote is
 * never authorization: the signer re-checks freshness/divergence/cap.
 */
import { STONFI_PTON_MASTER, jettonSendCapUnits, tradableJetton } from "@/lib/vela/mainnet-core";
import { dedustQuoteCost, readDedustQuote } from "@/lib/vela/dedust-quote.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { readStonfiQuote } from "@/lib/vela/stonfi-quote.server";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";

export type TonSendPriceQuote = { source: "pinned-pool" | "dexscreener"; gramPerUnit: number; atMs: number };

async function poolGramPerUnit(id: string, nowMs: number): Promise<number | null> {
  const entry = tradableJetton(id);
  const cap = jettonSendCapUnits(id);
  if (!entry || cap === null) return null;
  const full = cap < entry.jettonCapUnits ? cap : entry.jettonCapUnits;
  const amountIn = full / 100n > 0n ? full / 100n : full; // spot-sized: thin pools still price
  const request = { jettonId: entry.id, direction: "JETTON_TO_TON" as const, amountIn, slippageBps: 50 };
  const quote = entry.venue === "dedust"
    ? await readDedustQuote({}, request, nowMs).catch(() => null)
    : await readStonfiQuote({}, request).catch(() => null);
  if (!quote || typeof quote === "string") return null;
  const outNano = Number(BigInt(quote.amountOut));
  const wholeIn = Number(amountIn) / 10 ** entry.decimals;
  if (!(outNano > 0) || !(wholeIn > 0)) return null;
  const gramPerUnit = outNano / 1e9 / wholeIn;
  return Number.isFinite(gramPerUnit) && gramPerUnit > 0 ? gramPerUnit : null;
}

async function dexUsd(master: string): Promise<number | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/ton/${encodeURIComponent(master)}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const text = await readBoundedResponseText(res, 512_000);
    if (!text) return null;
    const body = JSON.parse(text) as unknown;
    if (!Array.isArray(body)) return null;
    const want = tonAddressIdentity(master);
    let best: { price: number; liquidity: number } | null = null;
    for (const pair of body as Array<Record<string, unknown>>) {
      const base = pair.baseToken as Record<string, unknown> | undefined;
      if (typeof base?.address !== "string" || tonAddressIdentity(base.address) !== want) continue;
      const price = typeof pair.priceUsd === "string" ? Number(pair.priceUsd) : NaN;
      const liquidity = typeof (pair.liquidity as Record<string, unknown> | undefined)?.usd === "number"
        ? (pair.liquidity as Record<string, unknown>).usd as number : 0;
      if (Number.isFinite(price) && price > 0 && liquidity >= 10_000 && (!best || liquidity > best.liquidity)) best = { price, liquidity };
    }
    return best?.price ?? null;
  } catch { return null; }
}

const cache = new Map<string, { at: number; value: TonSendPriceQuote[] }>();
const inFlight = new Map<string, Promise<TonSendPriceQuote[]>>();
let windowStart = 0; let windowCount = 0;
const GLOBAL_PER_MINUTE = 30;

export async function loadTonSendPrices(id: string, nowMs = Date.now()): Promise<TonSendPriceQuote[]> {
  const entry = tradableJetton(id);
  if (!entry) return [];
  const hit = cache.get(id);
  if (hit && nowMs - hit.at < 10_000) return hit.value;
  if (nowMs - windowStart >= 60_000) { windowStart = nowMs; windowCount = 0; }
  if (windowCount >= GLOBAL_PER_MINUTE) return hit?.value ?? [];
  const pending = inFlight.get(id);
  if (pending) return pending;
  windowCount++;
  const run = loadTonSendPricesUncached(id, entry, nowMs);
  inFlight.set(id, run);
  try { return await run; } finally { inFlight.delete(id); }
}

async function loadTonSendPricesUncached(id: string, entry: NonNullable<ReturnType<typeof tradableJetton>>, nowMs: number): Promise<TonSendPriceQuote[]> {
  // Same optional-tier Toncenter budget the quote handlers consume, so
  // price reads can never starve state/send reads into a 429.
  const cost = entry.venue === "dedust" ? dedustQuoteCost({}, nowMs, id)
    : entry.stonfiRouter.version === "2.1-noprovision" ? TONCENTER_COST.stonfiQuoteV21 : TONCENTER_COST.stonfiQuote;
  const rate = await getRateStore().consume(nowMs, toncenterBudgetOps("optional", cost, process.env, "ton-send-price")).catch(() => null);
  if (!rate?.ok) return [];
  const [pool, tokenUsd, gramUsd] = await Promise.all([
    poolGramPerUnit(id, nowMs),
    dexUsd(entry.master),
    dexUsd(STONFI_PTON_MASTER),
  ]);
  const out: TonSendPriceQuote[] = [];
  if (pool) out.push({ source: "pinned-pool", gramPerUnit: pool, atMs: nowMs });
  if (tokenUsd && gramUsd) {
    const gramPerUnit = tokenUsd / gramUsd;
    if (Number.isFinite(gramPerUnit) && gramPerUnit > 0) out.push({ source: "dexscreener", gramPerUnit, atMs: nowMs });
  }
  cache.set(id, { at: nowMs, value: out }); // negative results cached too
  return out;
}
