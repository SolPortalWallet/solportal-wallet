// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Two-source SOL prices for the PR3/PR4 Ethereum send value caps:
 * SOL-per-ETH and SOL-per-stable (pinned USDC/USDT contracts).
 * (1) DexScreener exact contract on Ethereum vs exact wSOL mint,
 * (2) GeckoTerminal exact contract simple price vs Jupiter wSOL.
 * WETH is wrapped native (price == ETH); stables are priced, never
 * assumed $1. Pinned by contract, never symbol. A quote is never
 * authorization: the signer re-checks freshness, divergence and
 * cap at sign time. 429 = hard stop for that leg.
 */
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { parseGeckoSimplePrice } from "@/lib/vela/native-prices";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";
import type { Erc20SendAssetId } from "@/lib/vela/eth-send"; // type-only: eth-send is keystore-grouped

export const WETH_CONTRACT = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
export type EthSendPriceQuote = { source: "dexscreener" | "geckoterminal"; solPerEth: number; ethUsd: number; atMs: number };
export type Erc20SendPriceQuote = { assetId: Erc20SendAssetId; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number };
export type EthSendPrices = { quotes: EthSendPriceQuote[]; stableQuotes: Erc20SendPriceQuote[] };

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

async function geckoTokenUsd(contract: string): Promise<number | null> {
  const url = `https://api.geckoterminal.com/api/v2/simple/networks/eth/token_price/${contract}`;
  try {
    if (!(await spendUpstream(url))) return null;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null; // includes 429: hard stop, no retry
    const text = await readBoundedResponseText(res, 65_536);
    if (!text) return null;
    return parseGeckoSimplePrice(JSON.parse(text) as unknown, contract).priceUsd;
  } catch { return null; }
}

let cache: { at: number; value: EthSendPrices } | null = null;
let inFlight: Promise<EthSendPrices> | null = null;
let windowStart = 0; let windowCount = 0;
const GLOBAL_PER_MINUTE = 30;

export async function loadEthSendPrices(nowMs = Date.now()): Promise<EthSendPrices> {
  if (cache && nowMs - cache.at < 10_000) return cache.value;
  if (nowMs - windowStart >= 60_000) { windowStart = nowMs; windowCount = 0; }
  if (windowCount >= GLOBAL_PER_MINUTE) return cache?.value ?? { quotes: [], stableQuotes: [] };
  if (inFlight) return inFlight;
  windowCount++;
  inFlight = (async () => {
    const [dexEth, dexSol, geckoEth, jup, stableLegs] = await Promise.all([
      dexUsd("ethereum", WETH_CONTRACT, (a) => a.toLowerCase() === WETH_CONTRACT.toLowerCase()),
      dexUsd("solana", WSOL_MINT, (a) => a === WSOL_MINT),
      geckoTokenUsd(WETH_CONTRACT),
      fetchJupiterPrices([WSOL_MINT]).catch(() => []),
      // Dynamic import: eth-send.ts is keystore-grouped; a static
      // server import would pull it into the startup graph.
      import("@/lib/vela/eth-send").then(({ ERC20_SEND_ASSETS }) =>
        Promise.all(ERC20_SEND_ASSETS.map(async (asset) => ({
          asset,
          dex: await dexUsd("ethereum", asset.contract, (a) => a.toLowerCase() === asset.contract.toLowerCase()),
          gecko: await geckoTokenUsd(asset.contract),
        })))),
    ]);
    const quotes: EthSendPriceQuote[] = [];
    if (dexEth && dexSol) quotes.push({ source: "dexscreener", solPerEth: dexEth / dexSol, ethUsd: dexEth, atMs: nowMs });
    const jupSol = jup.find((q) => q.mint === WSOL_MINT)?.priceUsd;
    if (geckoEth && jupSol && jupSol > 0)
      quotes.push({ source: "geckoterminal", solPerEth: geckoEth / jupSol, ethUsd: geckoEth, atMs: nowMs });
    const stableQuotes: Erc20SendPriceQuote[] = [];
    for (const leg of stableLegs) {
      if (leg.dex && dexSol) stableQuotes.push({ assetId: leg.asset.id, source: "dexscreener", solPerUnit: leg.dex / dexSol, usd: leg.dex, atMs: nowMs });
      if (leg.gecko && jupSol && jupSol > 0) stableQuotes.push({ assetId: leg.asset.id, source: "geckoterminal", solPerUnit: leg.gecko / jupSol, usd: leg.gecko, atMs: nowMs });
    }
    const value = { quotes, stableQuotes };
    cache = { at: nowMs, value }; // negative results cached too
    return value;
  })();
  try { return await inFlight; } finally { inFlight = null; }
}
