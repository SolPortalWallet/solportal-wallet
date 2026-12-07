/**
 * Match a market coin to Instaswap by network + contract, never by symbol alone.
 * Native coins (no contract) match a native Instaswap token on that same network
 * whose symbol is the native symbol. A USDT lookalike with a different contract
 * does not match, even on the right network.
 *
 * GET /tokens-lite does not include contract addresses. GET /tokens on the same
 * host does (`contract_address`), so the server caches that list. This parser
 * also accepts an address under the names tokens-lite might grow later.
 */
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { XCHAIN_TARGETS, type XchainTargetId } from "@/lib/vela/xchain-targets";

export type InstaswapToken = {
  /** Instaswap shortname: eth, bsc, sol, ton, btc, base, ... */
  network: string;
  networkName: string;
  symbol: string;
  name: string;
  /** Lowercased contract, or null when the coin is native. */
  contract: string | null;
  native: boolean;
  usdPrice: number | null;
  decimals: number | null;
};

const ZERO_ADDRESS = /^0x0{40}$/;

/** Lowercase a contract. Null, blank, and the 0x00..00 placeholder are native, not a contract. */
export function normalizeContract(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (ZERO_ADDRESS.test(lower)) return null;
  return lower;
}

function contractOf(rec: Record<string, unknown>): string | null {
  return normalizeContract(
    rec.contract_address ?? rec.contractAddress ?? rec.contract ?? rec.tokenAddress ?? rec.address ?? rec.mint,
  );
}

export function parseInstaswapTokens(payload: unknown): InstaswapToken[] {
  const root = asRecord(payload);
  const list = asArray(root?.tokens ?? payload);
  const out: InstaswapToken[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const network = (asString(rec.network_shortname) ?? asString(rec.network) ?? "").toLowerCase();
    const symbolRaw = asString(rec.symbol);
    if (!network || !symbolRaw) continue;
    const symbol = symbolRaw.toUpperCase();
    const contract = contractOf(rec);
    const key = contract ? `${network}:${contract}` : `${network}:native:${symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      network,
      networkName: asString(rec.network_display_name) ?? asString(rec.networkName) ?? network,
      symbol,
      name: asString(rec.name) ?? symbol,
      contract,
      native: contract === null,
      usdPrice: asNumber(rec.usd_price ?? rec.usdPrice),
      decimals: asNumber(rec.decimals),
    });
  }
  return out;
}

export type InstaswapIndex = {
  tokens: InstaswapToken[];
  /** `${network}:${contract}` -> token. Contract matches only. */
  byContract: Map<string, InstaswapToken>;
  /** `${network}:${SYMBOL}` -> native token (no contract) on that network. */
  natives: Map<string, InstaswapToken>;
};

export function indexInstaswap(tokens: InstaswapToken[]): InstaswapIndex {
  const byContract = new Map<string, InstaswapToken>();
  const natives = new Map<string, InstaswapToken>();
  for (const token of tokens) {
    if (token.contract) byContract.set(`${token.network}:${token.contract}`, token);
    else natives.set(`${token.network}:${token.symbol}`, token);
  }
  return { tokens, byContract, natives };
}

export type CoinMatchRef = {
  network: string;
  contract: string | null;
  symbol: string;
};

/**
 * Contract present: same network + same contract, symbol ignored.
 * No contract: same network + native Instaswap token with that symbol.
 * Never matches a different network, and never matches a token that has a
 * contract just because the symbols look the same.
 */
export function matchInstaswapCoin(coin: CoinMatchRef, index: InstaswapIndex): InstaswapToken | null {
  const network = coin.network.trim().toLowerCase();
  if (!network) return null;
  const contract = normalizeContract(coin.contract);
  if (contract) return index.byContract.get(`${network}:${contract}`) ?? null;
  const symbol = coin.symbol.trim().toUpperCase();
  if (!symbol) return null;
  return index.natives.get(`${network}:${symbol}`) ?? null;
}

/**
 * Whitelist ids the existing Swap-to-other-chains sheet can open.
 * Contract targets are keyed by address, so a symbol lookalike cannot select them.
 */
const CONTRACT_TARGETS: Record<string, XchainTargetId> = {
  "eth:0xdac17f958d2ee523a2206206994597c13d831ec7": "eth.usdt",
  "eth:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "eth.usdc",
  "bsc:0x55d398326f99059ff775485246999027b3197955": "bsc.usdt",
  "bsc:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d": "bsc.usdc",
  "ton:eqcxe6mutqjkfngfarotkot1lzbdiix1kcixrv7nw2id_sds": "ton.usdt",
};

const NATIVE_TARGETS: Record<string, XchainTargetId> = {
  "eth:ETH": "eth.eth",
  "bsc:BNB": "bsc.bnb",
  "btc:BTC": "btc.btc",
  "base:ETH": "base.eth",
  "ton:TON": "ton.ton",
  "ton:GRAM": "ton.gram",
};

export function xchainTargetFor(token: InstaswapToken | null): XchainTargetId | null {
  if (!token) return null;
  if (token.contract) return CONTRACT_TARGETS[`${token.network}:${token.contract}`] ?? null;
  const id = NATIVE_TARGETS[`${token.network}:${token.symbol}`] ?? null;
  if (!id) return null;
  // Stay inside the sheet's whitelist even if this map drifts.
  return XCHAIN_TARGETS[id] ? id : null;
}
