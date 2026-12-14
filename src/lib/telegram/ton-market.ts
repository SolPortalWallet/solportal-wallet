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
/**
 * How long a last-good pinned answer may stand in, said stale out loud.
 * 24h covers a cold instance meeting a transient upstream failure or a
 * spent daily budget window; older than that, an honest unavailable beats
 * yesterday's prices. Native GRAM is never stored: its catalog price is
 * read on every build, and dashes if the catalog misses.
 */
export const TON_MARKET_LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60_000;
/**
 * Per-instance origin cooldown after a degraded pinned answer (nothing,
 * or fewer than all eleven pins). Degraded answers are no-store so no CDN
 * copy can outlive the failure, and this is the shield that replaces that
 * cache: for 30s the instance re-serves the same last-good / partial /
 * unavailable answer with no GeckoTerminal call at all, however many
 * clients ask or retry. The client's auto-retries are derived from this
 * constant (lib/telegram/market.ts), so they always land past it.
 * Per-instance by design: another cold instance may spend its own one
 * call, and the shared upstream budget still caps the total.
 */
export const TON_MARKET_FAILURE_COOLDOWN_MS = 30_000;

/** One validated pinned answer and when upstream actually gave it. */
export type TonMarketLastGood = { at: number; jettons: MarketCoin[] };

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

/**
 * A stored last-good answer (shared Redis/KV, or this instance's memory),
 * re-validated before use: storage is never trusted blind. The fetch time
 * must be sane and inside the age bound, and every row must name an exact
 * pinned master priced from that pin's exact pool, with a real positive
 * price and every other number inside the same sanity bounds the live
 * parser enforces (numbers only — a stored string is junk, not a price).
 * Copycat, wrong-pool, native, duplicate and broken rows are dropped, and
 * identity (master, symbol, name, decimals, pool, rank) is rebuilt from
 * the local table, so a poisoned copy can neither rename a pin nor dress
 * one up as verified or swappable. Only the validated row's market data
 * and picture ride along. Nothing usable left is null, never an empty
 * answer dressed as last-good.
 */
export function cleanTonMarketLastGood(value: unknown, now: number): TonMarketLastGood | null {
  const root = asRecord(value);
  const at = typeof root?.at === "number" && Number.isFinite(root.at) ? root.at : null;
  if (!root || at === null || at > now + 5 * 60_000 || now - at > TON_MARKET_LAST_GOOD_MAX_AGE_MS) return null;
  if (!Array.isArray(root.jettons) || root.jettons.length > TRADABLE_JETTONS.length) return null;
  const stored = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const storedPct = (v: unknown) => { const n = stored(v); return n !== null && Math.abs(n) <= TON_MARKET_MAX_CHANGE_24H_PCT ? n : null; };
  const storedAmount = (v: unknown) => { const n = stored(v); return n !== null && n >= 0 && n <= TON_MARKET_MAX_USD ? n : null; };
  const byId = new Map<string, MarketCoin>();
  for (const item of root.jettons) {
    const rec = asRecord(item);
    if (!rec || rec.network !== "ton" || rec.native !== false) continue;
    const address = asString(rec.address);
    const identity = address ? tonAddressIdentity(address) : null;
    const entry = identity ? TRADABLE_JETTONS.find((e) => tonAddressIdentity(e.master) === identity) : undefined;
    if (!entry || byId.has(entry.id)) continue; // unpinned/copycat or duplicate: first valid row wins
    const pool = asString(rec.poolAddress);
    if (!pool || tonAddressIdentity(pool) !== tonAddressIdentity(entry.pool)) continue;
    const priceUsd = stored(rec.priceUsd);
    if (priceUsd === null || priceUsd <= 0 || priceUsd > TON_MARKET_MAX_PRICE_USD) continue;
    const change24hPct = storedPct(rec.change24hPct);
    if (rec.change24hPct !== undefined && rec.change24hPct !== null && change24hPct === null) continue;
    byId.set(entry.id, {
      id: `ton:${tonAddressIdentity(entry.master)}`,
      network: "ton",
      address: entry.master,
      symbol: entry.symbol,
      name: entry.name,
      image: httpImageUrl(rec.image),
      decimals: entry.decimals,
      verified: false,
      priceUsd,
      change1hPct: storedPct(rec.change1hPct),
      change24hPct,
      volume1hUsd: storedAmount(rec.volume1hUsd),
      volume24hUsd: storedAmount(rec.volume24hUsd),
      marketCapUsd: storedAmount(rec.marketCapUsd),
      txns1h: storedAmount(rec.txns1h),
      txns24h: storedAmount(rec.txns24h),
      xchainTarget: null,
      native: false,
      rank: TRADABLE_JETTONS.indexOf(entry),
      poolAddress: entry.pool,
      liquidityUsd: storedAmount(rec.liquidityUsd),
    });
  }
  const jettons = TRADABLE_JETTONS.flatMap((e) => byId.get(e.id) ?? []);
  return jettons.length ? { at, jettons } : null;
}

/**
 * Route cache policy: only a fresh full answer (all eleven pins) may be
 * shared briefly. Anything degraded — unavailable, stale last-good, or a
 * thin partial — is no-store: a CDN copy of a blank Market is what kept
 * Joe's phone blank after upstream had already recovered (2026-12-13),
 * and a shared stale/partial copy would block recovery the same way for
 * its s-maxage plus stale-while-revalidate. The origin's per-instance
 * failure cooldown, not a CDN copy, is what protects the GeckoTerminal
 * budget while degraded, so the first ask past the cooldown really can
 * recover.
 */
export function telegramTonMarketCacheControl(feed: { unavailable: boolean; stale?: boolean; coins?: readonly { native: boolean }[] }): string {
  const jettons = (feed.coins ?? []).filter((c) => !c.native).length;
  return feed.unavailable || feed.stale || jettons < TRADABLE_JETTONS.length
    ? "no-store"
    : "public, max-age=30, s-maxage=60, stale-while-revalidate=120";
}
