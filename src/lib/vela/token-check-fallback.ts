// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * CoinGecko backup, pure parsers (2026-12-29). CoinGecko stays FIRST; these
 * run only when its info/pools answer failed. DexScreener supplies exact-mint
 * pairs, Jupiter an exact-mint spot price, Birdeye (optional env key only)
 * OHLCV candles when GeckoTerminal cannot. Identity is exact mints only:
 * a counterparty is credited ONLY when it is an exact known mint
 * (wSOL / Circle USDC / USDT) — a symbol, name or DexScreener listing never
 * credits, so a spoof "USDC" pool is unverified depth at best. The existing
 * reserve filter (`creditedPools`) still decides what may carry a verdict.
 * Missing fields stay null/unknown; nothing here invents a zero, a honeypot
 * answer, holders or a trust score.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import {
  TOKEN_CHECK_KNOWN_MINTS,
  creditedPools,
  tokenCheckPoolKind,
  type TokenCheckPool,
} from "@/lib/vela/token-check";
import type { CoinCandle } from "@/lib/telegram/coin-chart";

export const DEXSCREENER_ATTRIBUTION = { text: "Pool data provided by DexScreener", url: "https://dexscreener.com" } as const;
export const JUPITER_ATTRIBUTION = { text: "Price provided by Jupiter", url: "https://jup.ag" } as const;
export const GECKOTERMINAL_ATTRIBUTION = { text: "Chart data provided by GeckoTerminal", url: "https://www.geckoterminal.com" } as const;
export const BIRDEYE_ATTRIBUTION = { text: "Chart data provided by Birdeye", url: "https://birdeye.so" } as const;
export type SourceAttribution = { text: string; url: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v.trim())) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
const positive = (v: number | null) => (v !== null && v > 0 ? v : null);
const httpsImage = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? s : null;
  } catch {
    return null;
  }
};

export type DexFallback = {
  pools: TokenCheckPool[];
  name: string | null;
  symbol: string | null;
  imageUrl: string | null;
  /** Price/FDV/MC from the deepest CREDITED pair only; unverified pairs set none. */
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
};

/** DexScreener dexIds -> the venue class Token Check already trusts. Unknown stays unknown. */
function dexPoolKind(dexId: string | null): TokenCheckPool["poolKind"] {
  const id = (dexId ?? "").toLowerCase();
  if (id === "raydium-clmm" || id === "orca" || id === "meteora" || id === "meteora-dlmm") return "concentrated";
  if (id === "raydium" || id === "pumpswap" || id === "saros") return "simple";
  return tokenCheckPoolKind(id || null, null);
}

/**
 * DexScreener `GET /tokens/v1/solana/{mint}` pair list. A pair counts only
 * when chainId is exactly solana, both token addresses are valid distinct
 * mints and exactly one side is the checked mint. Buys/sells and price
 * change describe the base token, so they flip/null when we are the quote.
 * Credited pairs sort first so spoof rows cannot crowd credited depth out
 * of the 20-pool cap.
 */
export function parseDexScreenerPairs(body: unknown, mint: string, now = Date.now()): DexFallback {
  const candidates: { pool: TokenCheckPool; priceUsd: number | null; fdvUsd: number | null; marketCapUsd: number | null }[] = [];
  let name: string | null = null;
  let symbol: string | null = null;
  let imageUrl: string | null = null;
  for (const item of arr(body).slice(0, 100)) {
    const p = obj(item);
    if (p.chainId !== "solana") continue;
    const base = obj(p.baseToken);
    const quote = obj(p.quoteToken);
    const baseMint = str(base.address);
    const quoteMint = str(quote.address);
    if (!baseMint || !quoteMint || baseMint === quoteMint) continue;
    if (!isSolanaAddress(baseMint) || !isSolanaAddress(quoteMint)) continue;
    if (baseMint !== mint && quoteMint !== mint) continue;
    const weAreBase = baseMint === mint;
    const counterpartyMint = weAreBase ? quoteMint : baseMint;
    const ours = weAreBase ? base : quote;
    const theirs = weAreBase ? quote : base;
    if (!name) name = str(ours.name);
    if (!symbol) symbol = str(ours.symbol);
    // info.imageUrl describes the base token only.
    if (!imageUrl && weAreBase) imageUrl = httpsImage(obj(p.info).imageUrl);
    const tx = obj(obj(p.txns).h24);
    const buys = num(tx.buys);
    const sells = num(tx.sells);
    const created = num(p.pairCreatedAt);
    const dexId = str(p.dexId);
    const pool: TokenCheckPool = {
      address: str(p.pairAddress) ?? "",
      name: `${str(base.symbol) ?? "?"} / ${str(quote.symbol) ?? "?"}`,
      dex: dexId,
      liquidityUsd: num(obj(p.liquidity).usd),
      // A future creation stamp is broken data, not a newborn pool.
      createdAt: created !== null && created > 0 && created <= now + 5 * 60_000 ? created : null,
      volume24hUsd: num(obj(p.volume).h24),
      buys24h: weAreBase ? buys : sells,
      sells24h: weAreBase ? sells : buys,
      priceChange24hPct: weAreBase ? num(obj(p.priceChange).h24) : null,
      poolKind: dexPoolKind(dexId),
      // Concentrated depth >=$100K needs BOTH sides exact known mints here;
      // there is no CoinGecko listing evidence in a DexScreener row.
      bothTokensCoinGeckoListed: TOKEN_CHECK_KNOWN_MINTS.has(baseMint) && TOKEN_CHECK_KNOWN_MINTS.has(quoteMint),
      counterpartyMint,
      namesCheckedMint: true,
      counterpartyCoinGeckoListed: false,
      source: "dexscreener",
    };
    void theirs;
    candidates.push({
      pool,
      // priceUsd is the base token's price; FDV/MC describe the base token.
      priceUsd: weAreBase ? positive(num(p.priceUsd)) : null,
      fdvUsd: weAreBase ? positive(num(p.fdv)) : null,
      marketCapUsd: weAreBase ? positive(num(p.marketCap)) : null,
    });
  }
  const credited = new Set(creditedPools(candidates.map((c) => c.pool)));
  const ordered = [...candidates].sort((a, b) => {
    const ac = credited.has(a.pool) ? 0 : 1;
    const bc = credited.has(b.pool) ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return (b.pool.liquidityUsd ?? 0) - (a.pool.liquidityUsd ?? 0);
  }).slice(0, 20);
  const usable = ordered.filter((c) => credited.has(c.pool));
  return {
    pools: ordered.map((c) => c.pool),
    name,
    symbol,
    imageUrl,
    priceUsd: usable.find((c) => c.priceUsd !== null)?.priceUsd ?? null,
    fdvUsd: usable.find((c) => c.fdvUsd !== null)?.fdvUsd ?? null,
    marketCapUsd: usable.find((c) => c.marketCapUsd !== null)?.marketCapUsd ?? null,
  };
}

/**
 * Jupiter Price v3 exact-mint quote. Omitted mint = unknown (not traded /
 * unreliable upstream), never zero. A quote with no positive liquidity is
 * not displayable price evidence either.
 */
export function parseJupiterPrice(body: unknown, mint: string): number | null {
  const root = obj(body);
  const row = obj(root[mint] ?? obj(root.data)[mint]);
  const price = positive(num(row.usdPrice) ?? num(row.price));
  if (price === null) return null;
  const liquidity = num(row.liquidity);
  if (liquidity !== null && liquidity <= 0) return null;
  return price;
}

/**
 * Jupiter price may lead only when it roughly agrees with the DexScreener
 * credited-pool price; a stale/manipulated outlier falls back to the pool
 * price. With no credited pool price, Jupiter stands alone for display
 * (it never feeds the verdict).
 */
export function pickFallbackPrice(jupiterUsd: number | null, dexCreditedUsd: number | null): { priceUsd: number | null; source: "jupiter" | "dexscreener" | null } {
  if (jupiterUsd !== null && dexCreditedUsd !== null) {
    const ratio = jupiterUsd / dexCreditedUsd;
    if (ratio < 0.5 || ratio > 2) return { priceUsd: dexCreditedUsd, source: "dexscreener" };
    return { priceUsd: jupiterUsd, source: "jupiter" };
  }
  if (jupiterUsd !== null) return { priceUsd: jupiterUsd, source: "jupiter" };
  if (dexCreditedUsd !== null) return { priceUsd: dexCreditedUsd, source: "dexscreener" };
  return { priceUsd: null, source: null };
}

/**
 * Birdeye OHLCV (`/defi/ohlcv`, data.items[] {unixTime,o,h,l,c,v}).
 * Future, duplicate, non-positive or incoherent candles drop; output is
 * oldest-first and capped. Empty = no candles, never a synthetic line.
 */
export function parseBirdeyeCandles(body: unknown, limit: number, now = Date.now()): CoinCandle[] {
  const items = arr(obj(obj(body).data).items);
  const byTime = new Map<number, CoinCandle>();
  for (const item of items.slice(0, 1000)) {
    const r = obj(item);
    const tSec = num(r.unixTime);
    const o = positive(num(r.o));
    const h = positive(num(r.h));
    const l = positive(num(r.l));
    const c = positive(num(r.c));
    if (tSec === null || o === null || h === null || l === null || c === null) continue;
    const t = Math.floor(tSec) * 1000;
    if (t <= 0 || t > now + 5 * 60_000) continue;
    if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) continue;
    const v = num(r.v);
    byTime.set(t, { t, o, h, l, c, v: v !== null && v >= 0 ? v : 0 });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t).slice(-Math.max(0, limit));
}
