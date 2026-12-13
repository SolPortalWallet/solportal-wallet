// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram TON Market prices: the eleven pinned pools (DeDust + STON.fi), nothing else.
 *
 * The list was already pinned-only, but prices came from GeckoTerminal's
 * 1h trending discovery pages, so a pinned coin only priced when one of its
 * pools happened to trend (phone 2026-12-13: USDT/FISH/UTYA/Yoda blank, and
 * NOT silently priced from a different NOT/USD₮ pool). Now the server asks
 * for exactly the pools in TRADABLE_JETTONS in one pools/multi call and this
 * parser validates every returned pool before use, fail closed per coin:
 * pool identity == pinned pool AND base identity == pinned master AND quote
 * identity == the zero-address native. Copycat, swapped, substituted or
 * extra pools are dropped and that coin shows an honest dash. Identity is
 * the canonical workchain + hash, never symbol, name or response order.
 *
 * There is deliberately no discovery quality floor: the pin is the quality
 * decision, and a $1k/$100 floor would blank a pinned coin on a quiet day.
 * Sanity bounds stay. Identity fields (master, symbol, name, decimals) come
 * from the local table, so the feed can never rename a pin; it supplies only
 * price, changes, volume, liquidity and the validated base token's picture.
 * The web/dApp Market is untouched and never imports this.
 */
import { asArray, asNumber, asRecord, asString, httpImageUrl } from "@/lib/vela/helius-parse";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { TRADABLE_JETTONS } from "@/lib/vela/mainnet-core";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";

/** Sanity bounds: a pool quoting past these is broken data, not a coin. */
export const TON_MARKET_MAX_PRICE_USD = 1_000_000_000;
export const TON_MARKET_MAX_CHANGE_24H_PCT = 10_000;
export const TON_MARKET_MAX_USD = 1_000_000_000_000;
/** Hard cap on rows one feed answer carries (native GRAM plus the eleven pins). */
export const TON_MARKET_LIMIT = 12;

/** GeckoTerminal represents native GRAM in TON pools with the zero address. */
const TON_NATIVE_PLACEHOLDER_IDENTITY = `0:${"0".repeat(64)}`;
/** Official Tether USD jetton master on TON (docs.ton.org). Its on-chain symbol is USD₮. */
export const TON_USDT_MASTER = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
const TON_USDT_IDENTITY = tonAddressIdentity(TON_USDT_MASTER);

/** Display symbol by verified contract: only the official USDT master is renamed from USD₮. */
function telegramTonSymbol(identity: string | null, symbol: string): string {
  return identity !== null && identity === TON_USDT_IDENTITY ? "USDT" : symbol;
}

function num(value: unknown): number | null {
  const n = asNumber(value);
  return n !== null && Number.isFinite(n) ? n : null;
}
/** A non-negative USD amount inside sanity bounds, or null (never a fake zero for junk). */
function usd(value: unknown): number | null {
  const n = num(value);
  return n !== null && n >= 0 && n <= TON_MARKET_MAX_USD ? n : null;
}
function pct(value: unknown): number | null {
  const n = num(value);
  return n !== null && Math.abs(n) <= TON_MARKET_MAX_CHANGE_24H_PCT ? n : null;
}
function txnCount(node: Record<string, unknown> | null): number | null {
  if (!node) return null;
  const buys = asNumber(node.buys);
  const sells = asNumber(node.sells);
  if (buys === null && sells === null) return null;
  const total = (buys ?? 0) + (sells ?? 0);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

/**
 * Validated pinned-pool rows from one GeckoTerminal pools/multi answer
 * (`include=base_token,quote_token`), in local table order. A coin whose pool
 * is missing, substituted, copycat-based, swapped or quoting broken data is
 * simply absent — the client already renders that as an honest dash, never
 * another pool's price. Duplicates of one pinned pool: the first valid row
 * wins, later ones cannot overwrite it.
 */
export function pinnedTonJettons(payload: unknown): MarketCoin[] {
  const root = asRecord(payload);
  const tokens = new Map<string, Record<string, unknown>>();
  for (const item of asArray(root?.included)) {
    const rec = asRecord(item);
    if (asString(rec?.type) !== "token") continue;
    const id = asString(rec?.id);
    const attrs = asRecord(rec?.attributes);
    if (id && attrs && !tokens.has(id)) tokens.set(id, attrs);
  }
  const byPool = new Map<string, MarketCoin>();
  for (const item of asArray(root?.data)) {
    const rec = asRecord(item);
    const attrs = asRecord(rec?.attributes);
    const rel = asRecord(rec?.relationships);
    if (!attrs) continue;
    const poolId = asString(rec?.id);
    const poolAddress = asString(attrs.address) ?? (poolId?.startsWith("ton_") ? poolId.slice(4) : null);
    const poolIdentity = poolAddress ? tonAddressIdentity(poolAddress) : null;
    const entry = poolIdentity ? TRADABLE_JETTONS.find((e) => tonAddressIdentity(e.pool) === poolIdentity) : undefined;
    if (!entry || byPool.has(entry.id)) continue; // extra/unpinned pool: dropped
    const tokenOf = (key: string) => {
      const id = asString(asRecord(asRecord(rel?.[key])?.data)?.id);
      return id ? tokens.get(id) : undefined;
    };
    const base = tokenOf("base_token");
    const quote = tokenOf("quote_token");
    const baseAddress = asString(base?.address);
    const quoteAddress = asString(quote?.address);
    if (!baseAddress || tonAddressIdentity(baseAddress) !== tonAddressIdentity(entry.master)) continue;
    if (!quoteAddress || tonAddressIdentity(quoteAddress) !== TON_NATIVE_PLACEHOLDER_IDENTITY) continue;
    const priceUsd = num(attrs.base_token_price_usd);
    if (priceUsd === null || priceUsd <= 0 || priceUsd > TON_MARKET_MAX_PRICE_USD) continue;
    const change24hPct = pct(asRecord(attrs.price_change_percentage)?.h24);
    if (asRecord(attrs.price_change_percentage)?.h24 !== undefined && asRecord(attrs.price_change_percentage)?.h24 !== null && change24hPct === null) continue;
    const vol = asRecord(attrs.volume_usd);
    const tx = asRecord(attrs.transactions);
    byPool.set(entry.id, {
      id: `ton:${tonAddressIdentity(entry.master)}`,
      network: "ton",
      address: entry.master,
      symbol: entry.symbol,
      name: entry.name,
      image: httpImageUrl(base?.image_url),
      decimals: entry.decimals,
      verified: false, // an identity pin, not a safe or audited token
      priceUsd,
      change1hPct: pct(asRecord(attrs.price_change_percentage)?.h1),
      change24hPct,
      volume1hUsd: usd(vol?.h1),
      volume24hUsd: usd(vol?.h24),
      marketCapUsd: usd(attrs.market_cap_usd) ?? usd(attrs.fdv_usd),
      txns1h: txnCount(asRecord(tx?.h1)),
      txns24h: txnCount(asRecord(tx?.h24)),
      xchainTarget: null,
      native: false,
      rank: TRADABLE_JETTONS.indexOf(entry),
      poolAddress: entry.pool,
      liquidityUsd: usd(attrs.reserve_in_usd),
    });
  }
  return TRADABLE_JETTONS.flatMap((e) => byPool.get(e.id) ?? []);
}

/**
 * The one native row Telegram may show. The Instaswap catalog can carry two
 * TON natives (ton.gram and ton.ton); Telegram's rule is ton.ton only, so
 * select exactly that target. With no ton.ton row there is no native row.
 */
export function telegramNativeTon(coins: readonly MarketCoin[]): MarketCoin | null {
  return coins.find((coin) => coin.network === "ton" && coin.native && coin.xchainTarget === "ton.ton") ?? null;
}

/**
 * The Telegram TON list: native GRAM first when the catalog has it (its
 * cross-chain target stripped, no pool and no invented 24h — neither source
 * checked carries an honest native 24h), then the validated pinned rows.
 */
export function telegramTonMarketCoins(native: MarketCoin | null, jettons: readonly MarketCoin[]): MarketCoin[] {
  const rows = jettons.flatMap((coin) => {
    if (coin.network !== "ton" || coin.native || !coin.address) return [];
    const identity = tonAddressIdentity(coin.address);
    if (identity === TON_NATIVE_PLACEHOLDER_IDENTITY) return [];
    return [{ ...coin, symbol: telegramTonSymbol(identity, coin.symbol), xchainTarget: null }];
  });
  const head =
    native && native.network === "ton" && native.native && native.xchainTarget === "ton.ton"
      ? [{ ...native, symbol: "GRAM", name: "Gram", xchainTarget: null, poolAddress: null, change24hPct: null, change1hPct: null }]
      : [];
  return [...head, ...rows].slice(0, TON_MARKET_LIMIT);
}
