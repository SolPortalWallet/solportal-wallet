// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Two-source SOL-per-ETH price for the PR3 native ETH send value cap:
 * (1) DexScreener exact WETH contract on Ethereum vs exact wSOL mint,
 * (2) GeckoTerminal exact WETH simple price vs Jupiter wSOL. WETH is
 * wrapped native (price == ETH), pinned by contract, never symbol.
 * A quote is never authorization: the signer re-checks freshness,
 * divergence and cap at sign time. 429 = hard stop for that leg.
 */
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { parseGeckoSimplePrice } from "@/lib/vela/native-prices";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";

export const WETH_CONTRACT = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
export type EthSendPriceQuote = { source: "dexscreener" | "geckoterminal"; solPerEth: number; ethUsd: number; atMs: number };

async function dexUsd(chain: string, address: string, exact: (a: string) => boolean): Promise<number | null> {
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/${chain}/${encodeURIComponent(address)}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null; // includes 429: hard stop, no retry
    const text = await readBoundedResponseText(res, 512_000);
    if (!text) return null;
    const body = JSON.parse(text) as unknown;
    if (!Array.isArray(body)) return null;
    let best: { price: number; liquidity: number } | null = null;
    for (const pair of body as Array<Record<string, unknown>>) {
      const base = pair.baseToken as Record<string, unknown> | undefined;
      if (typeof base?.address !== "string" || !exact(base.address)) continue;
      const price = typeof pair.priceUsd === "string" ? Number(pair.priceUsd) : NaN;
      const liquidity = typeof (pair.liquidity as Record<string, unknown> | undefined)?.usd === "number"
        ? (pair.liquidity as Record<string, unknown>).usd as number : 0;
      if (Number.isFinite(price) && price > 0 && liquidity >= 100_000 && (!best || liquidity > best.liquidity))
        best = { price, liquidity };
    }
    return best?.price ?? null;
  } catch { return null; }
}

async function geckoWethUsd(): Promise<number | null> {
  const url = `https://api.geckoterminal.com/api/v2/simple/networks/eth/token_price/${WETH_CONTRACT}`;
  try {
    if (!(await spendUpstream(url))) return null;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null; // includes 429: hard stop, no retry
    const text = await readBoundedResponseText(res, 65_536);
    if (!text) return null;
    return parseGeckoSimplePrice(JSON.parse(text) as unknown, WETH_CONTRACT).priceUsd;
  } catch { return null; }
}

let cache: { at: number; value: EthSendPriceQuote[] } | null = null;
let inFlight: Promise<EthSendPriceQuote[]> | null = null;
let windowStart = 0; let windowCount = 0;
const GLOBAL_PER_MINUTE = 30;

export async function loadEthSendPrices(nowMs = Date.now()): Promise<EthSendPriceQuote[]> {
  if (cache && nowMs - cache.at < 10_000) return cache.value;
  if (nowMs - windowStart >= 60_000) { windowStart = nowMs; windowCount = 0; }
  if (windowCount >= GLOBAL_PER_MINUTE) return cache?.value ?? [];
  if (inFlight) return inFlight;
  windowCount++;
  inFlight = (async () => {
    const [dexEth, dexSol, geckoEth, jup] = await Promise.all([
      dexUsd("ethereum", WETH_CONTRACT, (a) => a.toLowerCase() === WETH_CONTRACT.toLowerCase()),
      dexUsd("solana", WSOL_MINT, (a) => a === WSOL_MINT),
      geckoWethUsd(),
      fetchJupiterPrices([WSOL_MINT]).catch(() => []),
    ]);
    const out: EthSendPriceQuote[] = [];
    if (dexEth && dexSol) out.push({ source: "dexscreener", solPerEth: dexEth / dexSol, ethUsd: dexEth, atMs: nowMs });
    const jupSol = jup.find((q) => q.mint === WSOL_MINT)?.priceUsd;
    if (geckoEth && jupSol && jupSol > 0)
      out.push({ source: "geckoterminal", solPerEth: geckoEth / jupSol, ethUsd: geckoEth, atMs: nowMs });
    cache = { at: nowMs, value: out }; // negative results cached too
    return out;
  })();
  try { return await inFlight; } finally { inFlight = null; }
}
