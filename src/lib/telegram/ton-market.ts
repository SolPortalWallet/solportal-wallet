// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Expanded TON Market list for Telegram only.
 *
 * The web/dApp Market keeps its existing rule (lib/vela/market-feed.server.ts):
 * off Solana a coin only shows when Instaswap can swap to it, because a web tap
 * opens the cross-chain sheet. Telegram jettons are read-only prices, so that
 * filter only made the TON list short for no safety gain. This module parses the
 * same GeckoTerminal TON pools without the Instaswap filter and applies its own
 * quality floor instead. It is only reachable through /api/telegram-ton-market;
 * nothing here is imported by the web Market, the dApp, or the extension.
 *
 * Identity is network + contract, never symbol. One row per contract, from its
 * most liquid pool. No row is marked verified, no cross-chain target is ever set,
 * and each row carries the exact pool it was priced from, so its chart is that pool's real OHLCV.
 */
import { asArray, asNumber, asRecord, asString, httpImageUrl } from "@/lib/vela/helius-parse";
import type { MarketCoin } from "@/lib/vela/market-coins";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";

/** Quality floor so dead or dust pools do not flood the list. Prices only, so the bar is about a real market existing, not about safety. */
export const TON_MARKET_MIN_LIQUIDITY_USD = 1_000;
export const TON_MARKET_MIN_VOLUME_24H_USD = 100;
/** Sanity bounds: a pool quoting past these is broken data, not a coin. */
export const TON_MARKET_MAX_PRICE_USD = 1_000_000_000;
export const TON_MARKET_MAX_CHANGE_24H_PCT = 10_000;
/** Hard cap on rows one feed answer carries (native TON plus jettons). */
export const TON_MARKET_LIMIT = 60;

/**
 * GeckoTerminal represents the native coin in TON pools with the zero address
 * (EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c), not a jetton master.
 * Telegram already gets its one native row from the shared feed, so that exact
 * canonical identity is dropped here. Every other contract stays, including
 * liquid-staking TON and TON-symbol copycats: identity, never symbol.
 */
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

function txnCount(node: Record<string, unknown> | null): number | null {
  if (!node) return null;
  const buys = asNumber(node.buys);
  const sells = asNumber(node.sells);
  if (buys === null && sells === null) return null;
  return (buys ?? 0) + (sells ?? 0);
}

type PoolRow = { coin: MarketCoin; liquidityUsd: number; identity: string };

/** One GeckoTerminal pools page (`include=base_token`) as quality-checked TON rows, before de-duplication. */
function parseTonPoolsPage(payload: unknown, rankOffset: number): PoolRow[] {
  const root = asRecord(payload);
  const tokens = new Map<string, Record<string, unknown>>();
  for (const item of asArray(root?.included)) {
    const rec = asRecord(item);
    if (asString(rec?.type) !== "token") continue;
    const id = asString(rec?.id);
    const attrs = asRecord(rec?.attributes);
    if (id && attrs) tokens.set(id, attrs);
  }
  const rows: PoolRow[] = [];
  let rank = rankOffset;
  for (const item of asArray(root?.data)) {
    const attrs = asRecord(asRecord(item)?.attributes);
    const rel = asRecord(asRecord(item)?.relationships);
    rank += 1;
    if (!attrs) continue;
    const baseId = asString(asRecord(asRecord(rel?.base_token)?.data)?.id);
    const token = baseId ? tokens.get(baseId) : undefined;
    const address = asString(token?.address);
    if (!address) continue;
    // GeckoTerminal lists one contract in more than one encoding (EQ... in one pool,
    // UQ... or raw in another), which put FISH, ATF and PX on the phone twice. Identity
    // is the canonical workchain + hash; an address that does not parse keeps its own
    // lowercased string, so nothing is ever merged by symbol.
    const identity = tonAddressIdentity(address) ?? address.toLowerCase();
    const priceUsd = num(attrs.base_token_price_usd);
    const liquidityUsd = num(attrs.reserve_in_usd);
    const vol = asRecord(attrs.volume_usd);
    const volume24hUsd = num(vol?.h24);
    const change = asRecord(attrs.price_change_percentage);
    const change24hPct = num(change?.h24);
    if (priceUsd === null || priceUsd <= 0 || priceUsd > TON_MARKET_MAX_PRICE_USD) continue;
    if (liquidityUsd === null || liquidityUsd < TON_MARKET_MIN_LIQUIDITY_USD) continue;
    if (volume24hUsd === null || volume24hUsd < TON_MARKET_MIN_VOLUME_24H_USD) continue;
    if (change24hPct !== null && Math.abs(change24hPct) > TON_MARKET_MAX_CHANGE_24H_PCT) continue;
    const symbol = telegramTonSymbol(identity, (asString(token?.symbol) ?? "?").toUpperCase());
    const tx = asRecord(attrs.transactions);
    const poolId = asString(asRecord(item)?.id);
    const poolAddress = asString(attrs.address) ?? (poolId?.startsWith("ton_") ? poolId.slice(4) : null);
    rows.push({
      liquidityUsd,
      identity,
      coin: {
        id: `ton:${identity}`,
        network: "ton",
        address,
        symbol,
        name: asString(token?.name) ?? symbol,
        image: httpImageUrl(token?.image_url),
        decimals: num(token?.decimals),
        verified: false,
        priceUsd,
        change1hPct: num(change?.h1),
        change24hPct,
        volume1hUsd: num(vol?.h1),
        volume24hUsd,
        marketCapUsd: num(attrs.market_cap_usd) ?? num(attrs.fdv_usd),
        txns1h: txnCount(asRecord(tx?.h1)),
        txns24h: txnCount(asRecord(tx?.h24)),
        xchainTarget: null,
        native: false,
        rank: rank - 1,
        poolAddress: poolAddress && tonAddressIdentity(poolAddress) ? poolAddress : null,
      },
    });
  }
  return rows;
}

/**
 * Jettons from one or more GeckoTerminal TON pages: quality floor applied, one row
 * per contract from its most liquid pool (the earlier source rank is kept, so
 * Trending/Top/Surge ordering still comes from the source list).
 */
export function expandedTonJettons(payloads: readonly unknown[]): MarketCoin[] {
  const best = new Map<string, PoolRow>();
  payloads.forEach((payload, page) => {
    for (const row of parseTonPoolsPage(payload, page * 100)) {
      if (row.identity === TON_NATIVE_PLACEHOLDER_IDENTITY) continue;
      const prev = best.get(row.coin.id);
      if (!prev) best.set(row.coin.id, row);
      else if (row.liquidityUsd > prev.liquidityUsd) {
        best.set(row.coin.id, { ...row, coin: { ...row.coin, rank: Math.min(prev.coin.rank, row.coin.rank) } });
      }
    }
  });
  return [...best.values()].map((row) => row.coin).sort((a, b) => a.rank - b.rank);
}

/** Most liquid pool where GeckoTerminal's zero-address native TON is the base token, if the pages carry one. */
export function nativeTonPoolAddress(payloads: readonly unknown[]): string | null {
  let best: PoolRow | null = null;
  payloads.forEach((payload, page) => {
    for (const row of parseTonPoolsPage(payload, page * 100)) {
      if (row.identity === TON_NATIVE_PLACEHOLDER_IDENTITY && row.coin.poolAddress && (!best || row.liquidityUsd > best.liquidityUsd)) best = row;
    }
  });
  return (best as PoolRow | null)?.coin.poolAddress ?? null;
}

/**
 * The one native row Telegram may show. The shared feed can carry two TON natives
 * (Instaswap lists ton.gram and ton.ton), and taking the first put GRAM at the top of
 * a TON wallet. Telegram's own rule is ton.ton only (TON_ONLY_XCHAIN_ID), so select
 * exactly that target; GRAM is never renamed to TON, and with no ton.ton row there is
 * simply no native row.
 */
export function telegramNativeTon(coins: readonly MarketCoin[]): MarketCoin | null {
  return coins.find((coin) => coin.network === "ton" && coin.native && coin.xchainTarget === "ton.ton") ?? null;
}

/**
 * The Telegram TON list: native TON first when the shared feed has it (its
 * cross-chain target stripped, like every Telegram row), then the expanded
 * jettons. A jetton can never take the native slot, whatever its symbol says.
 */
export function telegramTonMarketCoins(native: MarketCoin | null, jettons: readonly MarketCoin[], nativePoolAddress: string | null = null): MarketCoin[] {
  // Same contract rules for any source, so the shared fallback cannot re-add the
  // native placeholder or the USD₮ spelling either.
  const rows = jettons.flatMap((coin) => {
    if (coin.network !== "ton" || coin.native || !coin.address) return [];
    const identity = tonAddressIdentity(coin.address);
    if (identity === TON_NATIVE_PLACEHOLDER_IDENTITY) return [];
    return [{ ...coin, symbol: telegramTonSymbol(identity, coin.symbol), xchainTarget: null }];
  });
  const head =
    native && native.network === "ton" && native.native && native.xchainTarget === "ton.ton"
      ? [{ ...native, symbol: "GRAM", name: "Gram", xchainTarget: null, poolAddress: nativePoolAddress }] // native identity only; jettons keep feed symbol
      : [];
  return [...head, ...rows].slice(0, TON_MARKET_LIMIT);
}
