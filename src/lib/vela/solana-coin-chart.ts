// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana coin-sheet chart rules, pure: Token Check proposes, GeckoTerminal
 * only confirms (revised pool design + gate, 2026-12-16).
 *
 * The server derives the credited set itself (`creditedPools()`, reserve
 * filter included) and asks GeckoTerminal about exactly those addresses.
 * This file is the intersection: a confirmation row can only subtract from
 * the requested set, never add to it, and the choice among confirmed pools
 * is deterministic. No top pool, no token pool listing, no client pool,
 * no symbol, no special case for any coin. A chart is evidence about one
 * credited pool, never endorsement of a coin: wash trading inside a
 * credited pool remains a known limit, which is why the sheet keeps the
 * exact mint and the Token Check verdict beside it.
 */
import { cleanCoinCandles, parseCoinCandles, type CoinCandle, type CoinTimeframe } from "@/lib/telegram/coin-chart";
import { isSolanaAddress } from "@/lib/vela/address";
import type { TokenCheckPool } from "@/lib/vela/token-check";

export type { CoinCandle, CoinTimeframe };

/** The route's answer. `retryMs` 0 is definitive; > 0 is transient/busy and never CDN-cached. */
export type SolanaCoinChart = {
  mint: string;
  tf: CoinTimeframe;
  candles: CoinCandle[];
  pool: string | null;
  side: "base" | "quote" | null;
  /** CoinGecko-reported for that one pool, from the credited snapshot. Reported numbers rank; they never become a depth claim. */
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  /** When the credited set behind this answer was generated. */
  generatedAt: number | null;
  stale: boolean;
  /** Fetch time of a stale last-good chart; null when fresh or absent. */
  asOf: number | null;
  retryMs: number;
  unavailable: "no-credited-pool" | "no-candles" | null;
  /** Candle provider when candles are present. Absent = GeckoTerminal (legacy). */
  candleSource?: "geckoterminal" | "birdeye";
  /** Provider that reported pool liquidity/volume. Absent = CoinGecko (legacy). */
  poolSource?: "coingecko" | "dexscreener";
};

export type ConfirmedPool = { pool: TokenCheckPool; side: "base" | "quote"; counterpartyMint: string };

/** Credited snapshot lifetime: covers Token Check's 120s memory + CDN stale window, no longer. */
export const CREDITED_SNAPSHOT_TTL_MS = 15 * 60_000;
export const CHART_SELECTION_TTL_MS = 60 * 60_000;
/**
 * Bounded-stale bound (Joe, 2026-12-22): a persisted proven chart may
 * serve labelled-delayed for at most 6h while live legs are busy, then
 * it dashes. Candles and the selection hint both die at this bound.
 */
export const CHART_STALE_MAX_MS = 6 * 60 * 60_000;
export const CHART_CANDLE_RETENTION_MS = CHART_STALE_MAX_MS;
export const CHART_EMPTY_TTL_MS = 10 * 60_000;
/** Memory-only confirmed-none / definitive-refusal memory: short, exact-credit bound, never Redis. */
export const CHART_REFUSAL_TTL_MS = 5 * 60_000;
/** Clock skew only. A candle stamped further ahead is broken upstream data, dropped never drawn. */
export const CHART_FUTURE_ALLOWANCE_MS = 5 * 60_000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const finiteOrNull = (v: unknown): number | null | undefined => (v === null ? null : typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** `solana_<valid mint>` exactly. A suffix, another network or a symbol is not a mint. */
function solanaIdMint(id: unknown): string | null {
  if (typeof id !== "string" || !id.startsWith("solana_")) return null;
  const mint = id.slice("solana_".length);
  return isSolanaAddress(mint) && mint === mint.trim() ? mint : null;
}

/**
 * Strict `pools/multi` confirmation, as strict as Token Check's
 * `parsePools`, never the row sparkline's lenient suffix fallback. Per row:
 * id exactly `solana_<address>`, address exactly one requested address
 * (a second row claiming it poisons it), relationships exactly
 * `solana_<valid mint>`, an included token row must agree with its id or
 * it poisons that id, exactly one side is the checked mint, and the other
 * side exactly equals that pool's credited counterparty. Anything else
 * drops the pool. Null only when the body is not this shape at all (a
 * transient upstream answer, not "no pool"); an empty data array is a
 * real answer confirming nothing.
 */
export function confirmCreditedPools(body: unknown, mint: string, credited: readonly TokenCheckPool[]): ConfirmedPool[] | null {
  const root = rec(body);
  if (!root || !Array.isArray(root.data)) return null;
  if (root.included !== undefined && !Array.isArray(root.included)) return null;
  const included = new Map<string, string | null>();
  for (const item of (root.included as unknown[] | undefined) ?? []) {
    const row = rec(item);
    if (!row || row.type !== "token" || typeof row.id !== "string") continue;
    const idMint = solanaIdMint(row.id);
    // Duplicate, invalid or address-mismatched included rows are not identity evidence.
    included.set(row.id, included.has(row.id) || !idMint || rec(row.attributes)?.address !== idMint ? null : idMint);
  }
  const tokenOf = (id: unknown): string | null => {
    const idMint = solanaIdMint(id);
    if (!idMint) return null;
    return included.has(id as string) ? (included.get(id as string) ?? null) : idMint;
  };
  const requested = new Map(credited.map((p) => [p.address, p]));
  const claimed = new Set<string>();
  const poisoned = new Set<string>();
  const out: ConfirmedPool[] = [];
  for (const item of root.data.slice(0, 100)) {
    const row = rec(item);
    const address = rec(row?.attributes)?.address;
    if (typeof address !== "string" || !requested.has(address)) continue; // Gecko can only subtract, never add
    if (claimed.has(address)) {
      poisoned.add(address);
      continue;
    }
    claimed.add(address);
    const pool = requested.get(address)!;
    if (!row || row.type !== "pool" || row.id !== `solana_${address}`) continue;
    const relationships = rec(row.relationships);
    const base = tokenOf(rec(rec(relationships?.base_token)?.data)?.id);
    const quote = tokenOf(rec(rec(relationships?.quote_token)?.data)?.id);
    if (!base || !quote || base === quote) continue;
    const side = base === mint ? "base" : quote === mint ? "quote" : null;
    if (!side) continue;
    const other = side === "base" ? quote : base;
    if (other !== pool.counterpartyMint) continue;
    out.push({ pool, side, counterpartyMint: other });
  }
  return rankConfirmedPools(out.filter((c) => !poisoned.has(c.pool.address)));
}

/**
 * Deterministic choice: CoinGecko-reported liquidity desc, then 24h volume
 * desc, then address asc. In the normal case this is the same pool Token
 * Check calls its biggest credited pool, so chart, trades sample and stats
 * tell one story.
 */
export function rankConfirmedPools(confirmed: readonly ConfirmedPool[]): ConfirmedPool[] {
  return [...confirmed].sort(
    (a, b) =>
      (b.pool.liquidityUsd ?? 0) - (a.pool.liquidityUsd ?? 0) ||
      (b.pool.volume24hUsd ?? 0) - (a.pool.volume24hUsd ?? 0) ||
      (a.pool.address < b.pool.address ? -1 : a.pool.address > b.pool.address ? 1 : 0),
  );
}

/**
 * Real USD candles for the proven side. The shared TON parser drops broken
 * rows (never repairs them); this loader also drops future candles beyond
 * a small clock allowance, which that parser alone allows. Null when the
 * body is not an OHLCV answer at all, so a broken 200 stays transient
 * instead of becoming a remembered "no chart".
 */
export function parseSolanaCoinCandles(body: unknown, limit: number, now: number): CoinCandle[] | null {
  const list = rec(rec(rec(body)?.data)?.attributes)?.ohlcv_list;
  if (!Array.isArray(list)) return null;
  const candles = parseCoinCandles(body, 365)
    .filter((c) => c.t <= now + CHART_FUTURE_ALLOWANCE_MS)
    .slice(-Math.max(1, limit));
  // A nonempty list in which nothing survives is a broken answer, not a
  // genuine empty 200: transient, so it is never remembered as no chart.
  return list.length && !candles.length ? null : candles;
}

// ---------- credited snapshot (server-written, client can never write it) ----------

/** Minimal pool fields: everything `creditedPools()` re-filters on, plus the reported stats. Nothing about a user. */
export function creditedSnapshotOf(mint: string, generatedAt: number, pools: readonly TokenCheckPool[]): unknown {
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    mint,
    generatedAt,
    pools: pools.slice(0, 20).map((p) => ({
      address: p.address,
      liquidityUsd: num(p.liquidityUsd),
      volume24hUsd: num(p.volume24hUsd),
      buys24h: num(p.buys24h),
      sells24h: num(p.sells24h),
      poolKind: p.poolKind ?? null,
      bothTokensCoinGeckoListed: p.bothTokensCoinGeckoListed === true,
      counterpartyMint: p.counterpartyMint ?? null,
      namesCheckedMint: p.namesCheckedMint === true,
      counterpartyCoinGeckoListed: p.counterpartyCoinGeckoListed === true,
      source: p.source === "dexscreener" ? "dexscreener" : "coingecko",
    })),
  };
}

/**
 * Redis is not trusted blind: exact mint, sane age, at most one CoinGecko
 * page, every field the exact type the server wrote — one malformed row
 * refuses the whole snapshot and the caller falls back to a budgeted
 * check. The caller still re-runs `creditedPools()` on what this returns.
 */
export function parseCreditedSnapshot(value: unknown, mint: string, now: number): { generatedAt: number; pools: TokenCheckPool[] } | null {
  const root = rec(value);
  if (!root || root.mint !== mint || typeof root.generatedAt !== "number" || !Number.isFinite(root.generatedAt)) return null;
  if (root.generatedAt > now + CHART_FUTURE_ALLOWANCE_MS || now - root.generatedAt >= CREDITED_SNAPSHOT_TTL_MS) return null;
  if (!Array.isArray(root.pools) || root.pools.length > 20) return null;
  const pools: TokenCheckPool[] = [];
  for (const item of root.pools) {
    const p = rec(item);
    const liquidityUsd = finiteOrNull(p?.liquidityUsd);
    const volume24hUsd = finiteOrNull(p?.volume24hUsd);
    const buys24h = finiteOrNull(p?.buys24h);
    const sells24h = finiteOrNull(p?.sells24h);
    if (
      !p ||
      typeof p.address !== "string" || p.address.length > 64 ||
      liquidityUsd === undefined || volume24hUsd === undefined || buys24h === undefined || sells24h === undefined ||
      !(p.poolKind === null || p.poolKind === "concentrated" || p.poolKind === "simple" || p.poolKind === "unknown") ||
      typeof p.bothTokensCoinGeckoListed !== "boolean" ||
      !(p.counterpartyMint === null || (typeof p.counterpartyMint === "string" && p.counterpartyMint.length <= 64)) ||
      typeof p.namesCheckedMint !== "boolean" ||
      typeof p.counterpartyCoinGeckoListed !== "boolean" ||
      !(p.source === undefined || p.source === "coingecko" || p.source === "dexscreener")
    ) return null;
    pools.push({
      address: p.address, name: "Pool", dex: null, createdAt: null, priceChange24hPct: null,
      liquidityUsd, volume24hUsd, buys24h, sells24h,
      ...(p.poolKind ? { poolKind: p.poolKind } : {}),
      bothTokensCoinGeckoListed: p.bothTokensCoinGeckoListed,
      counterpartyMint: p.counterpartyMint,
      namesCheckedMint: p.namesCheckedMint,
      counterpartyCoinGeckoListed: p.counterpartyCoinGeckoListed,
      source: p.source === "dexscreener" ? "dexscreener" : "coingecko",
    });
  }
  return { generatedAt: root.generatedAt, pools };
}

// ---------- cached selection and candles ----------

export type StoredSelection = {
  at: number;
  requested: Array<{ pool: string; counterpartyMint: string }>;
  confirmed: Array<{
    pool: string;
    side: "base" | "quote";
    counterpartyMint: string;
    /** Reported stats at confirmation time, for the bounded-stale hint only. */
    liquidityUsd?: number | null;
    volume24hUsd?: number | null;
  }>;
};

export function selectionOf(at: number, credited: readonly TokenCheckPool[], confirmed: readonly ConfirmedPool[]): StoredSelection {
  return {
    at,
    requested: credited.map((p) => ({ pool: p.address, counterpartyMint: p.counterpartyMint! })),
    confirmed: confirmed.map((c) => ({
      pool: c.pool.address,
      side: c.side,
      counterpartyMint: c.counterpartyMint,
      liquidityUsd: c.pool.liquidityUsd,
      volume24hUsd: c.pool.volume24hUsd,
    })),
  };
}

/**
 * A cached selection can never outlive its credit. It is reused only when
 * the credited set it was confirmed against — every address with its exact
 * counterparty — is still exactly the current credited set; a pool that
 * left the set, a changed counterparty or a newly credited pool all mean
 * re-confirm. Ranking always uses the current reported stats.
 */
export function reuseSelection(value: unknown, credited: readonly TokenCheckPool[], now: number): ConfirmedPool[] | null {
  const root = rec(value);
  if (!root || typeof root.at !== "number" || !Number.isFinite(root.at) || root.at > now + CHART_FUTURE_ALLOWANCE_MS || now - root.at >= CHART_SELECTION_TTL_MS) return null;
  if (!Array.isArray(root.requested) || !Array.isArray(root.confirmed) || root.requested.length > 20 || root.confirmed.length > 20) return null;
  const pair = (v: unknown): { pool: string; counterpartyMint: string } | null => {
    const r = rec(v);
    return r && typeof r.pool === "string" && typeof r.counterpartyMint === "string" ? { pool: r.pool, counterpartyMint: r.counterpartyMint } : null;
  };
  const requested = root.requested.map(pair);
  if (requested.some((p) => !p) || requested.length !== credited.length) return null;
  const current = new Map(credited.map((p) => [p.address, p]));
  if (new Set(requested.map((p) => p!.pool)).size !== requested.length) return null;
  for (const p of requested) if (current.get(p!.pool)?.counterpartyMint !== p!.counterpartyMint) return null;
  const out: ConfirmedPool[] = [];
  const seen = new Set<string>();
  for (const item of root.confirmed) {
    const p = pair(item);
    const side = rec(item)?.side;
    const pool = p ? current.get(p.pool) : undefined;
    if (!p || !pool || seen.has(p.pool) || pool.counterpartyMint !== p.counterpartyMint || (side !== "base" && side !== "quote")) return null;
    seen.add(p.pool);
    out.push({ pool, side, counterpartyMint: p.counterpartyMint });
  }
  return out.length ? rankConfirmedPools(out) : null;
}

/** Stored last-good candles, re-validated: sane fetch time inside retention, real rows only, no future candles. */
export function parseStoredCandles(value: unknown, limit: number, now: number): { at: number; candles: CoinCandle[] } | null {
  const root = rec(value);
  if (!root || typeof root.at !== "number" || !Number.isFinite(root.at) || root.at > now + CHART_FUTURE_ALLOWANCE_MS || now - root.at > CHART_CANDLE_RETENTION_MS) return null;
  if (!Array.isArray(root.candles) || !root.candles.length || root.candles.length > 500) return null;
  const candles = cleanCoinCandles(root.candles).filter((c) => c.t <= now + CHART_FUTURE_ALLOWANCE_MS).slice(-Math.max(1, limit));
  return candles.length ? { at: root.at, candles } : null;
}

/**
 * The persisted proven-pool hint, re-validated: a selection that was
 * credited + Gecko-confirmed when stored, still inside the 6h stale
 * bound, exact pool/counterparty/side shapes only. This is a HINT for
 * bounded labelled-stale serving while the credit check itself is busy —
 * it never substitutes for the credited-pool check: the moment a fresh
 * check answers, its credited set alone decides (a pool that lost credit
 * is never resurrected from here), and fresh candles are only ever
 * fetched for pools the current credited set confirms.
 */
export function persistedChartHint(
  value: unknown,
  mint: string,
  now: number,
): Array<{ pool: string; side: "base" | "quote"; counterpartyMint: string; liquidityUsd: number | null; volume24hUsd: number | null }> | null {
  const root = rec(value);
  if (!root || typeof root.at !== "number" || !Number.isFinite(root.at)) return null;
  if (root.at > now + CHART_FUTURE_ALLOWANCE_MS || now - root.at > CHART_STALE_MAX_MS) return null;
  if (!Array.isArray(root.confirmed) || !root.confirmed.length || root.confirmed.length > 20) return null;
  const out: Array<{ pool: string; side: "base" | "quote"; counterpartyMint: string; liquidityUsd: number | null; volume24hUsd: number | null }> = [];
  const seen = new Set<string>();
  for (const item of root.confirmed) {
    const r = rec(item);
    const pool = r && typeof r.pool === "string" && isSolanaAddress(r.pool) ? r.pool : null;
    const counterpartyMint =
      r && typeof r.counterpartyMint === "string" && isSolanaAddress(r.counterpartyMint) ? r.counterpartyMint : null;
    const side = r?.side === "base" || r?.side === "quote" ? r.side : null;
    if (!pool || !counterpartyMint || counterpartyMint === mint || !side || seen.has(pool)) return null;
    seen.add(pool);
    const stat = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    out.push({ pool, side, counterpartyMint, liquidityUsd: stat(r?.liquidityUsd), volume24hUsd: stat(r?.volume24hUsd) });
  }
  return out;
}
