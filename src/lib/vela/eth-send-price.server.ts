// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Two-source SOL prices for the PR3/PR4 Ethereum send value caps:
 * SOL-per-ETH and SOL-per-stable (pinned USDC/USDT contracts).
 * (1) DexScreener exact contract on Ethereum vs exact wSOL mint,
 * (2) GeckoTerminal exact contract simple price vs Jupiter wSOL.
 * WETH is wrapped native (price == ETH); stables are priced, never
 * assumed $1. Pinned by contract, never symbol. A quote is never
 * authorization: the signer re-checks freshness, divergence and
 * cap at sign time. 429 = hard stop for that leg. PR5 adds the BNB
 * Chain twin (WBNB + pinned BEP-20 stables on BSC) below.
 */
import { fetchJupiterPrices } from "@/lib/vela/helius.server";
import { WSOL_MINT } from "@/lib/vela/mainnet-swap";
import { parseGeckoSimplePrice } from "@/lib/vela/native-prices";
import { spendUpstream } from "@/lib/upstream-budget.server";
import { readBoundedResponseText } from "@/lib/vela/bounded-body.server";
import type { Bep20SendAssetId, Erc20SendAssetId } from "@/lib/vela/eth-send"; // type-only: eth-send is keystore-grouped

export const WETH_CONTRACT = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
/** Wrapped BNB on BNB Chain (pinned in native-prices.ts; price == BNB). */
export const WBNB_CONTRACT = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
export type EthSendPriceQuote = { source: "dexscreener" | "geckoterminal"; solPerEth: number; ethUsd: number; atMs: number };
export type Erc20SendPriceQuote = { assetId: Erc20SendAssetId; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number };
export type EthSendPrices = { quotes: EthSendPriceQuote[]; stableQuotes: Erc20SendPriceQuote[] };
export type BnbSendPriceQuote = { source: "dexscreener" | "geckoterminal"; solPerBnb: number; bnbUsd: number; atMs: number };
export type Bep20SendPriceQuote = { assetId: Bep20SendAssetId; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number };
export type BnbSendPrices = { quotes: BnbSendPriceQuote[]; stableQuotes: Bep20SendPriceQuote[] };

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

async function geckoTokenUsd(contract: string, network = "eth"): Promise<number | null> {
  const url = `https://api.geckoterminal.com/api/v2/simple/networks/${network}/token_price/${contract}`;
  try {
    if (!(await spendUpstream(url))) return null;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null; // includes 429: hard stop, no retry
    const text = await readBoundedResponseText(res, 65_536);
    if (!text) return null;
    return parseGeckoSimplePrice(JSON.parse(text) as unknown, contract).priceUsd;
  } catch { return null; }
}

type SendPriceChainConfig<A extends string> = {
  /** DexScreener + GeckoTerminal network id ("ethereum"/"eth", "bsc"/"bsc"). */
  dexChain: string;
  geckoNetwork: string;
  wrappedNative: string;
  /** Pinned stable assets for this chain, from eth-send.ts (dynamic import). */
  loadAssets: () => Promise<ReadonlyArray<{ id: A; contract: string }>>;
};

type SendPriceState<P> = {
  cache: { at: number; value: P } | null;
  inFlight: Promise<P> | null;
  windowStart: number;
  windowCount: number;
};
const GLOBAL_PER_MINUTE = 30;

async function loadSendPrices<A extends string>(
  state: SendPriceState<{ quotes: Array<{ source: "dexscreener" | "geckoterminal"; solPerNative: number; nativeUsd: number; atMs: number }>; stableQuotes: Array<{ assetId: A; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number }> }>,
  cfg: SendPriceChainConfig<A>,
  nowMs: number,
) {
  type P = typeof state.cache extends { value: infer V } | null ? V : never;
  if (state.cache && nowMs - state.cache.at < 10_000) return state.cache.value;
  if (nowMs - state.windowStart >= 60_000) { state.windowStart = nowMs; state.windowCount = 0; }
  if (state.windowCount >= GLOBAL_PER_MINUTE) return state.cache?.value ?? { quotes: [], stableQuotes: [] };
  if (state.inFlight) return state.inFlight;
  state.windowCount++;
  state.inFlight = (async (): Promise<P> => {
    const [dexNative, dexSol, geckoNative, jup, stableLegs] = await Promise.all([
      dexUsd(cfg.dexChain, cfg.wrappedNative, (a) => a.toLowerCase() === cfg.wrappedNative.toLowerCase()),
      dexUsd("solana", WSOL_MINT, (a) => a === WSOL_MINT),
      geckoTokenUsd(cfg.wrappedNative, cfg.geckoNetwork),
      fetchJupiterPrices([WSOL_MINT]).catch(() => []),
      cfg.loadAssets().then((assets) =>
        Promise.all(assets.map(async (asset) => ({
          asset,
          dex: await dexUsd(cfg.dexChain, asset.contract, (a) => a.toLowerCase() === asset.contract.toLowerCase()),
          gecko: await geckoTokenUsd(asset.contract, cfg.geckoNetwork),
        })))),
    ]);
    const quotes: P["quotes"] = [];
    if (dexNative && dexSol) quotes.push({ source: "dexscreener", solPerNative: dexNative / dexSol, nativeUsd: dexNative, atMs: nowMs });
    const jupSol = jup.find((q) => q.mint === WSOL_MINT)?.priceUsd;
    if (geckoNative && jupSol && jupSol > 0)
      quotes.push({ source: "geckoterminal", solPerNative: geckoNative / jupSol, nativeUsd: geckoNative, atMs: nowMs });
    const stableQuotes: P["stableQuotes"] = [];
    for (const leg of stableLegs) {
      if (leg.dex && dexSol) stableQuotes.push({ assetId: leg.asset.id, source: "dexscreener", solPerUnit: leg.dex / dexSol, usd: leg.dex, atMs: nowMs });
      if (leg.gecko && jupSol && jupSol > 0) stableQuotes.push({ assetId: leg.asset.id, source: "geckoterminal", solPerUnit: leg.gecko / jupSol, usd: leg.gecko, atMs: nowMs });
    }
    const value = { quotes, stableQuotes } as P;
    state.cache = { at: nowMs, value }; // negative results cached too
    return value;
  })();
  try { return await state.inFlight; } finally { state.inFlight = null; }
}

/**
 * The ONLY asset ids this price leg will ever price: the seven pinned
 * ERC-20s in eth-send.ts ERC20_SEND_ASSETS (test-pinned equal, in
 * order). A literal list, not a static import — eth-send.ts is
 * keystore-grouped and must stay out of the server startup graph;
 * contracts still resolve from ERC20_SEND_ASSETS by exact id below.
 * Anything else (unknown, copycat, malformed) is refused before any
 * state is created or any upstream call is spent.
 */
export const ETH_SEND_PRICE_ASSET_IDS = [
  "eth.usdc", "eth.usdt", "eth.link", "eth.uni", "eth.pepe", "eth.aave", "eth.shib",
] as const satisfies readonly Erc20SendAssetId[];
const ETH_SEND_PRICE_ASSET_ID_SET: ReadonlySet<string> = new Set(ETH_SEND_PRICE_ASSET_IDS);
export function isEthSendPriceAssetId(v: unknown): v is Erc20SendAssetId {
  return typeof v === "string" && ETH_SEND_PRICE_ASSET_ID_SET.has(v);
}

/**
 * Shared native leg + ONE global window for every Ethereum send
 * price: the WETH/wSOL quotes are identical whichever coin is being
 * sent, so they are fetched once per cache window, and every
 * upstream-spending leg load (native or one pinned asset) counts
 * against the same per-minute ceiling — cycling asset ids, known
 * or unknown, buys no extra upstream budget. Per-asset state holds
 * only that coin's quotes and can only be created for an allowlisted
 * id, so the map is bounded at seven entries.
 */
type EthNativeLeg = { quotes: EthSendPriceQuote[]; dexSol: number | null; jupSol: number | null; atMs: number };
const ethNativeState: { cache: { at: number; value: EthNativeLeg } | null; inFlight: Promise<EthNativeLeg> | null } =
  { cache: null, inFlight: null };
const ethGlobalWindow = { windowStart: 0, windowCount: 0 };
const ethAssetStates = new Map<Erc20SendAssetId, {
  cache: { at: number; value: Erc20SendPriceQuote[] } | null;
  inFlight: Promise<Erc20SendPriceQuote[]> | null;
}>();

/** Synchronous check-and-count: true only when this leg load may spend upstream. */
function spendEthGlobalWindow(nowMs: number): boolean {
  if (nowMs - ethGlobalWindow.windowStart >= 60_000) {
    ethGlobalWindow.windowStart = nowMs;
    ethGlobalWindow.windowCount = 0;
  }
  if (ethGlobalWindow.windowCount >= GLOBAL_PER_MINUTE) return false;
  ethGlobalWindow.windowCount++;
  return true;
}

async function loadEthNativeLeg(nowMs: number): Promise<EthNativeLeg> {
  if (ethNativeState.cache && nowMs - ethNativeState.cache.at < 10_000) return ethNativeState.cache.value;
  if (ethNativeState.inFlight) return ethNativeState.inFlight;
  if (!spendEthGlobalWindow(nowMs))
    return ethNativeState.cache?.value ?? { quotes: [], dexSol: null, jupSol: null, atMs: nowMs };
  ethNativeState.inFlight = (async (): Promise<EthNativeLeg> => {
    const [dexNative, dexSol, geckoNative, jup] = await Promise.all([
      dexUsd("ethereum", WETH_CONTRACT, (a) => a.toLowerCase() === WETH_CONTRACT.toLowerCase()),
      dexUsd("solana", WSOL_MINT, (a) => a === WSOL_MINT),
      geckoTokenUsd(WETH_CONTRACT, "eth"),
      fetchJupiterPrices([WSOL_MINT]).catch(() => []),
    ]);
    const quotes: EthSendPriceQuote[] = [];
    if (dexNative && dexSol) quotes.push({ source: "dexscreener", solPerEth: dexNative / dexSol, ethUsd: dexNative, atMs: nowMs });
    const jupSol = jup.find((q) => q.mint === WSOL_MINT)?.priceUsd;
    if (geckoNative && jupSol && jupSol > 0)
      quotes.push({ source: "geckoterminal", solPerEth: geckoNative / jupSol, ethUsd: geckoNative, atMs: nowMs });
    const value: EthNativeLeg = { quotes, dexSol, jupSol: jupSol && jupSol > 0 ? jupSol : null, atMs: nowMs };
    ethNativeState.cache = { at: nowMs, value }; // negative results cached too
    return value;
  })();
  try { return await ethNativeState.inFlight; } finally { ethNativeState.inFlight = null; }
}

async function loadEthAssetLeg(assetId: Erc20SendAssetId, native: EthNativeLeg, nowMs: number): Promise<Erc20SendPriceQuote[]> {
  let state = ethAssetStates.get(assetId);
  if (!state) { state = { cache: null, inFlight: null }; ethAssetStates.set(assetId, state); }
  if (state.cache && nowMs - state.cache.at < 10_000) return state.cache.value;
  if (state.inFlight) return state.inFlight;
  // No SOL denominator from either source: the coin leg could not
  // produce a quote, so it spends nothing.
  if (!native.dexSol && !native.jupSol) return state.cache?.value ?? [];
  if (!spendEthGlobalWindow(nowMs)) return state.cache?.value ?? [];
  state.inFlight = (async (): Promise<Erc20SendPriceQuote[]> => {
    // Dynamic import: eth-send.ts is keystore-grouped; a static
    // server import would pull it into the startup graph. The id is
    // allowlisted and test-pinned to ERC20_SEND_ASSETS, so the exact
    // pinned contract always resolves; if it ever did not, refuse
    // with no coin-leg upstream spend.
    const { ERC20_SEND_ASSETS } = await import("@/lib/vela/eth-send");
    const asset = ERC20_SEND_ASSETS.find((a) => a.id === assetId);
    if (!asset) return [];
    const [dex, gecko] = await Promise.all([
      dexUsd("ethereum", asset.contract, (a) => a.toLowerCase() === asset.contract.toLowerCase()),
      geckoTokenUsd(asset.contract, "eth"),
    ]);
    // solPerUnit divides by a SOL price read at native.atMs, so the
    // quote is stamped with the older of the two reads, never newer
    // than its inputs.
    const atMs = Math.min(nowMs, native.atMs);
    const quotes: Erc20SendPriceQuote[] = [];
    if (dex && native.dexSol) quotes.push({ assetId, source: "dexscreener", solPerUnit: dex / native.dexSol, usd: dex, atMs });
    if (gecko && native.jupSol) quotes.push({ assetId, source: "geckoterminal", solPerUnit: gecko / native.jupSol, usd: gecko, atMs });
    state.cache = { at: nowMs, value: quotes }; // negative results cached too
    return quotes;
  })();
  try { return await state.inFlight; } finally { state.inFlight = null; }
}

/** Test probe: prove an unknown id created no state and spent no window. */
export function ethSendPriceStateForTests(): { assetKeys: string[]; windowCount: number; nativeCached: boolean } {
  return {
    assetKeys: [...ethAssetStates.keys()],
    windowCount: ethGlobalWindow.windowCount,
    nativeCached: ethNativeState.cache !== null,
  };
}
export function resetEthSendPriceStateForTests(): void {
  ethNativeState.cache = null;
  ethNativeState.inFlight = null;
  ethGlobalWindow.windowStart = 0;
  ethGlobalWindow.windowCount = 0;
  ethAssetStates.clear();
}
const bnbPriceState: SendPriceState<{ quotes: Array<{ source: "dexscreener" | "geckoterminal"; solPerNative: number; nativeUsd: number; atMs: number }>; stableQuotes: Array<{ assetId: Bep20SendAssetId; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number }> }> =
  { cache: null, inFlight: null, windowStart: 0, windowCount: 0 };

export async function loadEthSendPrices(nowMs = Date.now(), assetId?: string): Promise<EthSendPrices> {
  // Unknown/malformed asset: empty answer, zero upstream calls, no
  // cache/window state created. Checked first, before anything else.
  if (assetId !== undefined && !isEthSendPriceAssetId(assetId)) return { quotes: [], stableQuotes: [] };
  const native = await loadEthNativeLeg(nowMs);
  // No asset = native ETH send: native quotes only, no coin legs.
  if (assetId === undefined) return { quotes: native.quotes, stableQuotes: [] };
  return { quotes: native.quotes, stableQuotes: await loadEthAssetLeg(assetId, native, nowMs) };
}

/**
 * PR5 twin: SOL-per-BNB (WBNB exact contract on BSC) + SOL-per-stable
 * for the pinned BEP-20 contracts, same two sources, own cache/budget
 * state so an Ethereum price drought never blanks BNB (or reverse).
 */
export async function loadBnbSendPrices(nowMs = Date.now()): Promise<BnbSendPrices> {
  const raw = await loadSendPrices(bnbPriceState, {
    dexChain: "bsc", geckoNetwork: "bsc", wrappedNative: WBNB_CONTRACT,
    loadAssets: () => import("@/lib/vela/eth-send").then(({ BEP20_SEND_ASSETS }) => BEP20_SEND_ASSETS),
  }, nowMs);
  return {
    quotes: raw.quotes.map((q) => ({ source: q.source, solPerBnb: q.solPerNative, bnbUsd: q.nativeUsd, atMs: q.atMs })),
    stableQuotes: raw.stableQuotes,
  };
}

/** Wrapped BTC on Ethereum (custodied wrapper; price == BTC for cap math). */
export const WBTC_CONTRACT = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599";
export type BtcSendPriceQuote = { source: "dexscreener" | "geckoterminal"; solPerBtc: number; btcUsd: number; atMs: number };
export type BtcSendPrices = { quotes: BtcSendPriceQuote[] };

const btcPriceState: SendPriceState<{ quotes: Array<{ source: "dexscreener" | "geckoterminal"; solPerNative: number; nativeUsd: number; atMs: number }>; stableQuotes: Array<{ assetId: string; source: "dexscreener" | "geckoterminal"; solPerUnit: number; usd: number; atMs: number }> }> =
  { cache: null, inFlight: null, windowStart: 0, windowCount: 0 };

/**
 * PR6 twin: SOL-per-BTC via exact WBTC contract on Ethereum, same
 * two sources, own cache/budget state. WBTC is a custodied wrapper;
 * its price tracks BTC and is used only for the value cap, never
 * as a claim about the native asset.
 */
export async function loadBtcSendPrices(nowMs = Date.now()): Promise<BtcSendPrices> {
  const raw = await loadSendPrices(btcPriceState, {
    dexChain: "ethereum", geckoNetwork: "eth", wrappedNative: WBTC_CONTRACT,
    loadAssets: async () => [],
  }, nowMs);
  return {
    quotes: raw.quotes.map((q) => ({ source: q.source, solPerBtc: q.solPerNative, btcUsd: q.nativeUsd, atMs: q.atMs })),
  };
}
