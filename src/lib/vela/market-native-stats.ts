// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Real price / MC / volume / change for the big-four native Market rows
 * (ETH, BNB, BTC, GRAM). Their Instaswap catalog rows carry price only, and
 * the catalog is cached an hour, so that price lags the market (Joe,
 * 2026-12-22: ETH $1,463.55 / BTC $45,067 with fresh MC beside them, change
 * dashed on ETH/BNB — mainnet and Practice, same feed).
 *
 * Two honest sources, never mixed up:
 * - Volume + change: GeckoTerminal token stats for the pinned wrapped
 *   contract (WETH/WBNB/WBTC, GRAM's TON native placeholder) — the same
 *   DEX-volume definition every other Market row shows. Change only from a
 *   top pool where the pinned contract is the proven base side; a quote-side
 *   pool's price_change_percentage is the other coin's move.
 * - Price + market cap (+ 24h change fallback): CoinGecko coins/markets, the
 *   same one budgeted call that already supplied MC (simple/price stopped
 *   returning usd_24h_change — field absent live 2027-01-02 — so the
 *   change fallback was dead and quote-side-pool rows dashed change). A proven fresh quote's
 *   price replaces the catalog-lagged price; its 24h change fills only when
 *   GeckoTerminal change dashes. The wrapped token's own fdv/market_cap
 *   (WETH ~$3B) must never pose as ETH's MC (~$180B), so GeckoTerminal cap
 *   fields are never read here, and a CoinGecko quote must pass an
 *   implied-supply guard (cap / its own price inside the coin's real supply
 *   range) plus a cross-check against the catalog price and freshness.
 * Anything malformed, stale or unproven is null — price falls back to the
 * catalog, other fields keep their dash. Never a faked number.
 *
 * Mixed definitions, disclosed: MC is the coin's true global market cap,
 * while Vol is the pinned wrapped contract's DEX volume (the same volume
 * definition every other Market row shows), NOT global spot volume. The two
 * fields come from different sources by design; neither poses as the other.
 */
import { asArray, asRecord, asString } from "@/lib/vela/helius-parse";
import { geckoPoolDisplayStats } from "@/lib/vela/token-check";
import { NATIVE_PRICE_SOURCES } from "@/lib/vela/native-prices";
import type { MarketCoin } from "@/lib/vela/market-coins";

export type BigNativeStatSource = {
  /** GeckoTerminal network slug for the pinned identity. */
  geckoNetwork: string;
  /** Pinned wrapped contract (or TON native placeholder). Identity, never symbol. */
  address: string;
  /** CoinGecko coin id for the true global market cap. */
  coinGeckoId: string;
  /** Exact pool liquidity/txns/volume must come from, when pinned (GRAM). */
  pinnedPoolAddress?: string;
  pinnedPoolBaseAddress?: string;
  pinnedPoolQuoteAddress?: string;
  /** Real circulating-supply range; cap/price outside it is a wrapped pose or junk. */
  supplyMin: number;
  supplyMax: number;
  /**
   * The pinned contract IS the coin (ETH Market 5 ERC-20s; BNB Market
   * 5 ASTER/CAKE/TWT), so the GeckoTerminal token-level
   * market_cap_usd may fill MC under the implied-supply guard.
   * Wrapped natives never set this: WETH/WBNB cap is not ETH/BNB's.
   * FDV is never read either way.
   */
  tokenCap?: boolean;
  /**
   * MC is the proven CoinGecko coin-level quote or dash — a feed pool
   * row's cap/FDV and a peg token's own cap (Binance-Peg USDT/USDC
   * supply is a fraction of the global coin) never pose as market cap.
   */
  quoteCapOnly?: boolean;
};

const ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", // WETH, pinned for Home graphs in sparklines.server.ts
  coinGeckoId: "ethereum",
  supplyMin: 50_000_000,
  supplyMax: 300_000_000,
};
const BNB: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: NATIVE_PRICE_SOURCES.bnb.address, // WBNB
  coinGeckoId: "binancecoin",
  supplyMin: 50_000_000,
  supplyMax: 500_000_000,
};
const BTC: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", // WBTC, pinned for Home graphs in sparklines.server.ts
  coinGeckoId: "bitcoin",
  supplyMin: 10_000_000,
  supplyMax: 22_000_000,
};
const GRAM: BigNativeStatSource = {
  geckoNetwork: "ton",
  address: NATIVE_PRICE_SOURCES.gram.address, // GeckoTerminal TON native placeholder
  coinGeckoId: "the-open-network",
  // SolPortal's pinned DeDust GRAM/USDT pool (mainnet-core DEDUST_POOL;
  // a test pins this literal to that constant so they cannot drift).
  pinnedPoolAddress: "EQA-X_yo3fzzbDbJ_0bzFWKqtRuZFIRa1sJsveZJ1YpViO3r",
  pinnedPoolBaseAddress: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", // official USDT master
  pinnedPoolQuoteAddress: NATIVE_PRICE_SOURCES.gram.address,
  supplyMin: 1_000_000_000,
  supplyMax: 20_000_000_000,
};

const USDT_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  coinGeckoId: "tether",
  supplyMin: 10_000_000_000,
  supplyMax: 500_000_000_000,
};
const USDC_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  coinGeckoId: "usd-coin",
  supplyMin: 5_000_000_000,
  supplyMax: 300_000_000_000,
};

/**
 * ETH Market 5 (Joe, 2027-01-01 polish): the pinned ERC-20 contracts
 * themselves are the identity — GeckoTerminal token stats for the
 * exact contract (volume/change/txns/one proven pool, spoof-guarded)
 * and CoinGecko's coin-level market cap under the same implied-supply
 * guard. A pool's cap field is never read as market cap, and a
 * same-symbol copycat contract enriches nothing (exact address gate
 * in enrichBigNativeCoins + the feed caller). Supply ranges are the
 * coins' real circulating ranges, wide enough for issuance drift,
 * narrow enough to refuse a wrong-coin quote.
 */
const LINK_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x514910771AF9Ca656af840dff83E8264EcF986CA",
  coinGeckoId: "chainlink",
  tokenCap: true,
  supplyMin: 100_000_000,
  supplyMax: 1_100_000_000,
};
const UNI_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984",
  coinGeckoId: "uniswap",
  tokenCap: true,
  supplyMin: 100_000_000,
  supplyMax: 1_100_000_000,
};
const PEPE_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x6982508145454Ce325dDbE47a25d4ec3d2311933",
  coinGeckoId: "pepe",
  tokenCap: true,
  supplyMin: 100_000_000_000_000,
  supplyMax: 500_000_000_000_000,
};
const AAVE_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9",
  coinGeckoId: "aave",
  tokenCap: true,
  supplyMin: 1_000_000,
  supplyMax: 20_000_000,
};
const SHIB_ETH: BigNativeStatSource = {
  geckoNetwork: "eth",
  address: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE",
  coinGeckoId: "shiba-inu",
  tokenCap: true,
  supplyMin: 100_000_000_000_000,
  supplyMax: 1_100_000_000_000_000,
};

/**
 * BNB Market 5 (Joe, 2027-01-01 polish): the pinned BEP-20 contracts
 * themselves are the identity — GeckoTerminal token stats for the
 * exact contract (volume/change/txns/one proven pool, spoof-guarded)
 * and CoinGecko's coin-level market cap under the same implied-supply
 * guard. ASTER/CAKE/TWT may fall back to the supply-guarded token
 * cap; Binance-Peg USDT/USDC may not (peg supply != global supply),
 * so their MC is quote-or-dash. A pool's cap field is never read as
 * market cap, and a same-symbol copycat contract enriches nothing
 * (exact network+address gate in enrichBigNativeCoins + feed caller).
 * Supply ranges are the coins' real circulating ranges, wide enough
 * for issuance drift, narrow enough to refuse a wrong-coin quote.
 */
const USDT_BSC: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: "0x55d398326f99059fF775485246999027B3197955",
  coinGeckoId: "tether",
  quoteCapOnly: true,
  supplyMin: 10_000_000_000,
  supplyMax: 500_000_000_000,
};
const USDC_BSC: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
  coinGeckoId: "usd-coin",
  quoteCapOnly: true,
  supplyMin: 5_000_000_000,
  supplyMax: 300_000_000_000,
};
const ASTER_BSC: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: "0x000ae314e2a2172a039b26378814c252734f556a",
  coinGeckoId: "aster-2",
  tokenCap: true,
  supplyMin: 500_000_000,
  supplyMax: 8_500_000_000,
};
const CAKE_BSC: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
  coinGeckoId: "pancakeswap-token",
  tokenCap: true,
  supplyMin: 50_000_000,
  supplyMax: 500_000_000,
};
const TWT_BSC: BigNativeStatSource = {
  geckoNetwork: "bsc",
  address: "0x4b0f1812e5df2a09796481ff14017e6005508003",
  coinGeckoId: "trust-wallet-token",
  tokenCap: true,
  // Circulating ~417M of 1B total (2027-01-02): the old 1B floor was
  // total supply, so cap/price implied ~417M and both MC legs dashed.
  supplyMin: 200_000_000,
  supplyMax: 1_050_000_000,
};

/** Keyed by Instaswap target id; ton.ton is the same native coin as ton.gram. */
export const BIG_NATIVE_STAT_SOURCES: Record<string, BigNativeStatSource> = {
  "eth.eth": ETH,
  "bsc.bnb": BNB,
  "btc.btc": BTC,
  "ton.gram": GRAM,
  "ton.ton": GRAM,
  "eth.usdt": USDT_ETH,
  "eth.usdc": USDC_ETH,
  "eth.link": LINK_ETH,
  "eth.uni": UNI_ETH,
  "eth.pepe": PEPE_ETH,
  "eth.aave": AAVE_ETH,
  "eth.shib": SHIB_ETH,
  "bsc.usdt": USDT_BSC,
  "bsc.usdc": USDC_BSC,
  "bsc.aster": ASTER_BSC,
  "bsc.cake": CAKE_BSC,
  "bsc.twt": TWT_BSC,
};

export type BigNativeStats = {
  volume1hUsd: number | null;
  volume24hUsd: number | null;
  change1hPct: number | null;
  change24hPct: number | null;
  /** Buys+sells past 24h in the one proven top pool; null = dash. */
  txns24h: number | null;
  /** That one pool's reserve in USD, spoof-guarded; null = dash. Never a total. */
  poolLiquidityUsd: number | null;
  /** The exact pool those two numbers came from, for the explain sheet. */
  poolName: string | null;
  poolAddress: string | null;
  /** Token-level MC (tokenCap sources only, supply-guarded); absent/null = dash. */
  tokenMarketCapUsd?: number | null;
  /**
   * The exact pinned contract's GeckoTerminal price_usd. Display
   * fallback only, behind the proven CoinGecko quote and ratio-guarded
   * against the catalog row in enrichBigNativeCoins — never a swap
   * quote, never another token's price.
   */
  priceUsd?: number | null;
};

export const NO_BIG_NATIVE_STATS: BigNativeStats = {
  volume1hUsd: null,
  volume24hUsd: null,
  change1hPct: null,
  change24hPct: null,
  txns24h: null,
  poolLiquidityUsd: null,
  poolName: null,
  poolAddress: null,
};

/** Sanity bounds: past these the upstream answer is broken data, not a big coin. */
const MAX_VOLUME_USD = 1e13;
const MAX_CHANGE_PCT = 1_000;
// Sanity floor only — the implied-supply guard is the pose protection.
// $10M, not $100M: TWT's real cap is ~$92M (2027-01-02) and dashed
// under the old floor beside a correct price.
const MIN_MARKET_CAP_USD = 1e7;
const MAX_MARKET_CAP_USD = 5e13;
/** CoinGecko's own timestamp may lag the fetch a little, never an hour.
 * Judged at serve time for price, MC and change alike (the #442 bound), so
 * fetch lag + stale serving together can never display an older quote. The
 * payload cache TTL is 10m, so a healthy quote is normally far fresher. */
const MAX_QUOTE_AGE_MS = 60 * 60_000;
const MAX_QUOTE_FUTURE_MS = 5 * 60_000;

/** A plain decimal string or finite number; hex/exponent/comma junk is unknown. */
function decimal(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?\d+(\.\d+)?$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function volume(value: unknown): number | null {
  const n = decimal(value);
  return n !== null && n > 0 && n <= MAX_VOLUME_USD ? n : null;
}

function change(value: unknown): number | null {
  const n = decimal(value);
  return n !== null && Math.abs(n) <= MAX_CHANGE_PCT ? n : null;
}

const sameAddress = (a: string | null, b: string): boolean =>
  a !== null && (a === b || a.toLowerCase() === b.toLowerCase());

/**
 * GeckoTerminal `tokens/multi/{address}?include=top_pools` for one pinned
 * identity. 24h volume is the token's aggregate across its pools; 1h volume
 * and 1h/24h change come from the first top pool (GeckoTerminal order) where
 * the pinned contract is proven to be the base side. The token's own
 * fdv_usd/market_cap_usd are deliberately never read: that is the wrapped
 * supply's cap, not the native coin's.
 */
export function parseGeckoTokenStats(
  payload: unknown,
  address: string,
  capGuard?: { supplyMin: number; supplyMax: number },
): BigNativeStats {
  const root = asRecord(payload);
  const included = new Map<string, Record<string, unknown>>();
  for (const item of asArray(root?.included)) {
    const rec = asRecord(item);
    const id = asString(rec?.id);
    if (rec && id) included.set(id, rec);
  }
  let token: Record<string, unknown> | null = null;
  for (const item of asArray(root?.data)) {
    const rec = asRecord(item);
    if (rec && sameAddress(asString(asRecord(rec.attributes)?.address), address)) token = rec;
  }
  if (!token) return NO_BIG_NATIVE_STATS;
  const attrs = asRecord(token.attributes);
  const volume24hUsd = volume(asRecord(attrs?.volume_usd)?.h24);
  // Exact contract's own price (display fallback; enrich ratio-guards it
  // against the catalog row before it may replace the catalog price).
  const rawPrice = decimal(attrs?.price_usd);
  const priceUsd = rawPrice !== null && rawPrice > 0 && rawPrice <= 1_000_000 ? rawPrice : null;
  // Token-level market cap, tokenCap sources only (capGuard set): the
  // exact contract's own cap, accepted only when cap / its own price
  // implies the coin's real supply. fdv_usd is never read — FDV is
  // not market cap — and a pool's cap field never reaches here.
  let tokenMarketCapUsd: number | null = null;
  if (capGuard) {
    const cap = decimal(attrs?.market_cap_usd);
    const price = decimal(attrs?.price_usd);
    if (cap !== null && price !== null && price > 0 && cap >= MIN_MARKET_CAP_USD && cap <= MAX_MARKET_CAP_USD) {
      const impliedSupply = cap / price;
      if (impliedSupply >= capGuard.supplyMin && impliedSupply <= capGuard.supplyMax) tokenMarketCapUsd = cap;
    }
  }

  const sideAddress = (pool: Record<string, unknown>, key: string): string | null => {
    const id = asString(asRecord(asRecord(asRecord(pool.relationships)?.[key])?.data)?.id);
    if (!id) return null;
    return asString(asRecord(included.get(id)?.attributes)?.address) ?? (id.includes("_") ? id.slice(id.indexOf("_") + 1) || null : id);
  };
  let volume1hUsd: number | null = null;
  let change1hPct: number | null = null;
  let change24hPct: number | null = null;
  let txns24h: number | null = null;
  let poolLiquidityUsd: number | null = null;
  let poolName: string | null = null;
  let poolAddress: string | null = null;
  let changeDone = false;
  let poolDone = false;
  const topPools = asArray(asRecord(asRecord(token.relationships)?.top_pools)?.data).slice(0, 10);
  for (const entry of topPools) {
    if (changeDone && poolDone) break;
    const poolId = asString(asRecord(entry)?.id);
    const pool = poolId ? included.get(poolId) : undefined;
    if (!pool) continue;
    const isBase = sameAddress(sideAddress(pool, "base_token"), address);
    const isQuote = sameAddress(sideAddress(pool, "quote_token"), address);
    if (isBase === isQuote) continue; // neither side, or impossibly both: unproven pool
    const poolAttrs = asRecord(pool.attributes);
    if (!poolDone) {
      // First proven-side top pool = the chart pool class for this pinned
      // identity. Reserve/txns are that one pool's, either side; the
      // spoof guard dashes a claimed reserve real trading cannot support.
      poolDone = true;
      const tx = asRecord(asRecord(poolAttrs?.transactions)?.h24);
      const display = geckoPoolDisplayStats({
        reserveUsd: decimal(poolAttrs?.reserve_in_usd),
        volume24hUsd: volume(asRecord(poolAttrs?.volume_usd)?.h24),
        buys24h: decimal(tx?.buys),
        sells24h: decimal(tx?.sells),
      });
      poolLiquidityUsd = display.poolLiquidityUsd;
      txns24h = display.txns24h;
      if (poolLiquidityUsd !== null || txns24h !== null) {
        poolAddress = asString(poolAttrs?.address);
        // eslint-disable-next-line no-control-regex -- strip control chars from upstream pool names
        const name = asString(poolAttrs?.name)?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
        poolName = name ? name.slice(0, 64) : null;
      }
    }
    if (!changeDone && isBase) {
      // Quote-side change is the other coin's move; base side only.
      changeDone = true;
      volume1hUsd = volume(asRecord(poolAttrs?.volume_usd)?.h1);
      const pct = asRecord(poolAttrs?.price_change_percentage);
      change1hPct = change(pct?.h1);
      change24hPct = change(pct?.h24);
    }
  }
  if (volume1hUsd !== null && volume24hUsd !== null && volume1hUsd > volume24hUsd) volume1hUsd = null;
  return { volume1hUsd, volume24hUsd, change1hPct, change24hPct, txns24h, poolLiquidityUsd, poolName, poolAddress, priceUsd, ...(capGuard ? { tokenMarketCapUsd } : {}) };
}

/**
 * GeckoTerminal `pools/multi/{pool}?include=base_token,quote_token` for
 * one pinned pool (GRAM's DeDust GRAM/USDT pool is not reliably in the
 * native placeholder's top_pools). Pool, base and quote identities must
 * all match the pins exactly; anything else dashes. Volume, reserve and
 * transactions are that one pool's. Change dashes here — the pool's
 * price_change_percentage is the base (USDT) side's move, not GRAM's;
 * CoinGecko change remains the fallback.
 */
export function parseGeckoPinnedPoolStats(
  payload: unknown,
  pin: { poolAddress: string; baseAddress: string; quoteAddress: string },
): BigNativeStats {
  const root = asRecord(payload);
  const tokens = new Map<string, Record<string, unknown>>();
  for (const item of asArray(root?.included)) {
    const rec = asRecord(item);
    const id = asString(rec?.id);
    const attrs = asRecord(rec?.attributes);
    if (rec && id && attrs && !tokens.has(id)) tokens.set(id, attrs);
  }
  for (const item of asArray(root?.data)) {
    const rec = asRecord(item);
    const attrs = asRecord(rec?.attributes);
    if (!rec || !attrs || asString(attrs.address) !== pin.poolAddress) continue;
    const rel = asRecord(rec.relationships);
    const side = (key: string) => {
      const id = asString(asRecord(asRecord(rel?.[key])?.data)?.id);
      return id ? asString(tokens.get(id)?.address) : null;
    };
    if (side("base_token") !== pin.baseAddress) continue;
    if (side("quote_token") !== pin.quoteAddress) continue;
    const tx = asRecord(asRecord(attrs.transactions)?.h24);
    const display = geckoPoolDisplayStats({
      reserveUsd: decimal(attrs.reserve_in_usd),
      volume24hUsd: volume(asRecord(attrs.volume_usd)?.h24),
      buys24h: decimal(tx?.buys),
      sells24h: decimal(tx?.sells),
    });
    // eslint-disable-next-line no-control-regex -- strip control chars from upstream pool names
    const name = asString(attrs.name)?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    return {
      volume1hUsd: volume(asRecord(attrs.volume_usd)?.h1),
      volume24hUsd: volume(asRecord(attrs.volume_usd)?.h24),
      change1hPct: null,
      change24hPct: null,
      txns24h: display.txns24h,
      poolLiquidityUsd: display.poolLiquidityUsd,
      poolName: display.poolLiquidityUsd !== null || display.txns24h !== null ? (name ? name.slice(0, 64) : null) : null,
      poolAddress: display.poolLiquidityUsd !== null || display.txns24h !== null ? pin.poolAddress : null,
    };
  }
  return NO_BIG_NATIVE_STATS;
}

/** A CoinGecko quote that passed every guard: fresh price + true global MC,
 * plus its 24h change when that field alone is well-formed (else null). */
export type CoinGeckoNativeQuote = {
  priceUsd: number;
  marketCapUsd: number;
  change24hPct: number | null;
};

/**
 * CoinGecko `coins/markets?vs_currency=usd&ids=...&price_change_percentage=24h`
 * -> target id -> proven quote, or null. (simple/price stopped returning
 * usd_24h_change — field absent live 2027-01-02 despite
 * include_24h_change=true — which killed the change fallback; markets
 * rows still carry price_change_percentage_24h. Its total_volume is
 * global spot volume, a different scope from the rows' DEX Vol, and is
 * deliberately never read.)
 * A quote is accepted only when exactly one row carries the coin's
 * CoinGecko id (duplicates are ambiguous and dash), CoinGecko's price
 * agrees with the row's catalog price (same coin, catalog lag and all),
 * its timestamp is fresh at serve time, and cap / its own price implies
 * a supply inside the coin's real range — so a wrapped cap (WETH ~$3B
 * at ETH's price implies ~2M ETH) can never display as the native coin,
 * whoever sent it. No catalog price means no cross-check, so no quote:
 * the row keeps its dash, never a price proven against nothing. A
 * malformed/absurd 24h change nulls only itself; the proven price and
 * MC still stand.
 */
export function parseCoinGeckoNativeQuotes(
  payload: unknown,
  priceByTarget: Record<string, number | null | undefined>,
  now: number,
): Record<string, CoinGeckoNativeQuote | null> {
  const byId = new Map<string, Record<string, unknown> | null>();
  for (const item of asArray(payload)) {
    const row = asRecord(item);
    const id = asString(row?.id);
    if (!row || !id) continue;
    byId.set(id, byId.has(id) ? null : row); // duplicate id: ambiguous, dash
  }
  const out: Record<string, CoinGeckoNativeQuote | null> = {};
  for (const [target, source] of Object.entries(BIG_NATIVE_STAT_SOURCES)) {
    out[target] = null;
    const row = byId.get(source.coinGeckoId);
    const price = priceByTarget[target];
    const cgPrice = decimal(row?.current_price);
    const cap = decimal(row?.market_cap);
    const updatedAtMs = typeof row?.last_updated === "string" ? Date.parse(row.last_updated) : Number.NaN;
    if (!row || typeof price !== "number" || !Number.isFinite(price) || price <= 0) continue;
    if (cgPrice === null || cgPrice <= 0 || cap === null || !Number.isFinite(updatedAtMs)) continue;
    if (cap < MIN_MARKET_CAP_USD || cap > MAX_MARKET_CAP_USD) continue;
    const ageMs = now - updatedAtMs;
    if (ageMs > MAX_QUOTE_AGE_MS || ageMs < -MAX_QUOTE_FUTURE_MS) continue;
    const ratio = cgPrice / price;
    if (ratio < 0.8 || ratio > 1.25) continue; // not the same coin the row prices
    const impliedSupply = cap / cgPrice;
    if (impliedSupply < source.supplyMin || impliedSupply > source.supplyMax) continue;
    out[target] = { priceUsd: cgPrice, marketCapUsd: cap, change24hPct: change(row.price_change_percentage_24h) };
  }
  return out;
}

/**
 * Enrich big native rows: a proven fresh CoinGecko quote's price replaces
 * the catalog-lagged price and fills MC; volume/change fill from
 * GeckoTerminal, with the quote's 24h change only as fallback when
 * GeckoTerminal change dashes. No proven quote = catalog price untouched.
 * Solana rows, pool rows and non-big rows are returned untouched (same
 * object), as is a big native row nothing enriched.
 */
export function enrichBigNativeCoins(
  coins: MarketCoin[],
  statsByTarget: Record<string, BigNativeStats | undefined>,
  quoteByTarget: Record<string, CoinGeckoNativeQuote | null | undefined>,
): MarketCoin[] {
  return coins.map((coin) => {
    const target = coin.xchainTarget;
    const src = target ? BIG_NATIVE_STAT_SOURCES[target] : undefined;
    // Identity is network + exact address, never address alone: the same
    // 0x contract string on another chain (e.g. a BSC row carrying an
    // Identity is network + exact address, never address alone: the
    // same 0x contract string on another chain is a different coin
    // and enriches nothing. The target's prefix is the coin's network
    // for every source above (btc.btc's stats read WBTC on eth, but
    // the row itself is btc).
    const networkMatches = Boolean(target && coin.network === target.split(".")[0]);
    const exactRegistry = Boolean(src && !coin.native && coin.address && coin.address.toLowerCase() === src.address.toLowerCase());
    if (!target || !src || !networkMatches || (!coin.native && !exactRegistry)) return coin;
    const stats = statsByTarget[target];
    const quote = quoteByTarget[target] ?? null;
    // Pinned-pool stats (GRAM) overwrite, never fill-only: the explain
    // sheet names the pinned DeDust pool, so a pre-populated non-pinned
    // number must not survive under that label.
    const pinned = src.pinnedPoolAddress;
    const pinnedStats = pinned && stats?.poolAddress === pinned ? stats : null;
    // Price legs, freshest proven first: CoinGecko quote, then the exact
    // pinned contract's GeckoTerminal price ratio-guarded against the
    // catalog row (same 0.8–1.25 same-coin band as the quote guard; no
    // catalog price = no cross-check = no replacement). Only when both
    // miss does the hour-cached catalog price stand, labelled delayed —
    // it posed live at $1,511.72 beside Home's fresh $1,499.99 Portal
    // price (Joe, 2027-01-02). Display only; no swap quote reads this.
    const gtPrice = stats?.priceUsd ?? null;
    const gtPriceProven =
      gtPrice !== null && coin.priceUsd !== null && coin.priceUsd > 0 &&
      gtPrice / coin.priceUsd >= 0.8 && gtPrice / coin.priceUsd <= 1.25
        ? gtPrice
        : null;
    const freshPrice = quote?.priceUsd ?? gtPriceProven;
    const next: MarketCoin = {
      ...coin,
      priceUsd: freshPrice ?? coin.priceUsd,
      priceDelayed: freshPrice === null && coin.priceUsd !== null ? true : undefined,
      change1hPct: coin.change1hPct ?? stats?.change1hPct ?? null,
      change24hPct: coin.change24hPct ?? stats?.change24hPct ?? quote?.change24hPct ?? null,
      volume1hUsd: coin.volume1hUsd ?? stats?.volume1hUsd ?? null,
      // One Vol definition per list: the exact contract's aggregate DEX
      // volume overwrites a feed pool row's single-pool volume (USDT on
      // BNB Chain read $190M pool beside BNB's $250M aggregate while its
      // own aggregate was $6.38B). No stats answer keeps the pool row's
      // number; pinned-pool GRAM keeps its pinned overwrite.
      volume24hUsd: pinnedStats ? pinnedStats.volume24hUsd : stats?.volume24hUsd ?? coin.volume24hUsd ?? null,
      // ETH Market 5: MC is coin-level only — proven CoinGecko quote,
      // else the supply-guarded token cap, else dash. A feed pool
      // row's cap/FDV field never survives under the Market cap label.
      // ETH/BNB Market 5: MC is coin-level only — proven CoinGecko quote,
      // else (tokenCap coins) the supply-guarded token cap, else
      // dash. A feed pool row's cap/FDV or a peg cap never survives
      // under the Market cap label.
      marketCapUsd: src.tokenCap || src.quoteCapOnly
        ? quote?.marketCapUsd ?? (src.tokenCap ? stats?.tokenMarketCapUsd ?? null : null)
        : coin.marketCapUsd ?? quote?.marketCapUsd ?? null,
      txns24h: pinnedStats ? pinnedStats.txns24h : coin.txns24h ?? stats?.txns24h ?? null,
      liquidityUsd: pinnedStats ? pinnedStats.poolLiquidityUsd : coin.liquidityUsd ?? stats?.poolLiquidityUsd ?? null,
      poolAddress: pinnedStats ? pinnedStats.poolAddress : coin.poolAddress ?? stats?.poolAddress ?? null,
      poolName: pinnedStats ? pinnedStats.poolName : coin.poolName ?? stats?.poolName ?? null,
    };
    const changed =
      next.priceUsd !== coin.priceUsd ||
      (next.priceDelayed ?? false) !== (coin.priceDelayed ?? false) ||
      next.change1hPct !== coin.change1hPct || next.change24hPct !== coin.change24hPct ||
      next.volume1hUsd !== coin.volume1hUsd || next.volume24hUsd !== coin.volume24hUsd ||
      next.marketCapUsd !== coin.marketCapUsd || next.txns24h !== coin.txns24h ||
      next.liquidityUsd !== (coin.liquidityUsd ?? null) ||
      next.poolAddress !== (coin.poolAddress ?? null) || next.poolName !== (coin.poolName ?? null);
    return changed ? next : coin;
  });
}
