// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/ton-balance-history?address=…&range=1d|1w|1m|ytd
 *
 * Real Telegram TON wallet value (native TON + official USDT only), never
 * profit and never current-balance × old prices:
 * - TON: Toncenter v3 transactions carry account_state_before/after balances,
 *   so fees, bounces and contract calls are exact. Continuity and the latest
 *   balance are checked against the current balance; any gap is unavailable.
 * - USDT: pinned-contract current balance, walked backwards through Toncenter
 *   v3 pinned-master transfers. A negative reconstructed balance is
 *   unavailable. Residual: the transfer indexer can lag a very recent USDT
 *   transfer, which can briefly misplace that one jump.
 * - Prices: CoinGecko market_chart for TON and Tether (real USDT price, not an
 *   assumed $1), public series cached in memory for an hour under a shared
 *   cold-call budget. The final sample uses the latest available price;
 *   priceAt says how fresh it is. YTD over 90 days merges the cached 1-day
 *   series so daily candles do not leave today blank.
 *
 * Bounded at 1,000 TON transactions and 1,000 USDT transfers per range:
 * more is an explicit too_many, never a silently truncated line. No address
 * cache, logging, tracking or retention; only public prices are cached.
 * Other jettons are not included. YTD starts Jan 1 00:00 UTC.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { withTransientRetry } from "@/lib/retry-429.server";
import { toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { fetchNativeUnits } from "@/lib/vela/chain-balance.server";
import { base64ToHex, tonAddressIdentity } from "@/lib/vela/ton-parse";
import { PINNED_JETTONS } from "@/lib/vela/ton-jetton-registry";
import { readUsdtWallet } from "@/lib/vela/ton-send.server";
import { coingeckoConfig } from "@/lib/vela/token-check.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { BALANCE_RANGES, type BalanceHistoryReply, type BalancePoint, type BalanceRange } from "@/lib/telegram/ton-balance-graph";

const DAY = 86_400_000;
const MAX_ROWS = 1_000;
const PRICE_TTL_MS = 60 * 60_000;
const DIGITS = /^\d{1,40}$/;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = {
  fetch?: typeof fetch;
  now?: number;
  env?: NodeJS.Dict<string>;
  sleep?: (ms: number) => Promise<void>;
  tonUnits?: () => Promise<bigint | null>;
  usdtUnits?: () => Promise<bigint | null>;
};
export type TonBalanceTx = { lt: string; t: number; before: bigint; after: bigint };
export type UsdtMove = { t: number; delta: bigint };

export function rangeStart(range: BalanceRange, now: number): number {
  if (range === "ytd") return Date.UTC(new Date(now).getUTCFullYear(), 0, 1);
  return now - (range === "1d" ? DAY : range === "1w" ? 7 * DAY : 30 * DAY);
}
export function priceDays(range: BalanceRange, now: number): number {
  if (range === "1d") return 1;
  if (range === "1w") return 7;
  if (range === "1m") return 30;
  return Math.min(366, Math.ceil((now - rangeStart(range, now)) / DAY) + 1);
}

const digits = (v: unknown) => (typeof v === "string" && DIGITS.test(v) ? BigInt(v) : null);

/** Strict Toncenter v3 transactions parse: one malformed row poisons the answer. */
export function parseTonBalanceTxs(json: unknown, owner: string): TonBalanceTx[] | "too_many" | null {
  const rows = (json as { transactions?: unknown } | null)?.transactions;
  const ownerId = tonAddressIdentity(owner);
  if (!Array.isArray(rows) || !ownerId) return null;
  if (rows.length >= MAX_ROWS) return "too_many";
  const out: TonBalanceTx[] = [];
  for (const raw of rows) {
    const t = raw as Record<string, unknown> | null;
    const before = digits((t?.account_state_before as Record<string, unknown> | undefined)?.balance);
    const after = digits((t?.account_state_after as Record<string, unknown> | undefined)?.balance);
    if (!t || typeof t.account !== "string" || tonAddressIdentity(t.account) !== ownerId) return null;
    if (typeof t.lt !== "string" || !/^\d{1,30}$/.test(t.lt) || typeof t.now !== "number" || !Number.isSafeInteger(t.now) || t.now <= 0) return null;
    if (before === null || after === null) return null;
    out.push({ lt: t.lt, t: t.now * 1000, before, after });
  }
  out.sort((a, b) => (BigInt(a.lt) < BigInt(b.lt) ? -1 : BigInt(a.lt) > BigInt(b.lt) ? 1 : 0));
  for (let i = 1; i < out.length; i++) if (out[i]!.before !== out[i - 1]!.after) return null;
  return out;
}

/** Strict pinned-USDT transfers parse (aborted moved nothing). */
export function parseUsdtMoves(json: unknown, owner: string): UsdtMove[] | "too_many" | null {
  const rows = (json as { jetton_transfers?: unknown } | null)?.jetton_transfers;
  const ownerId = tonAddressIdentity(owner);
  const masterId = tonAddressIdentity(PINNED_JETTONS[0]!.master);
  if (!Array.isArray(rows) || !ownerId || !masterId) return null;
  if (rows.length >= MAX_ROWS) return "too_many";
  const seen = new Set<string>();
  const out: UsdtMove[] = [];
  for (const raw of rows) {
    const t = raw as Record<string, unknown> | null;
    if (!t) return null;
    if (t.transaction_aborted === true) continue;
    const source = typeof t.source === "string" ? tonAddressIdentity(t.source) : null;
    const dest = typeof t.destination === "string" ? tonAddressIdentity(t.destination) : null;
    const amount = digits(t.amount);
    const hash = typeof t.transaction_hash === "string" ? base64ToHex(t.transaction_hash) : null;
    if (typeof t.jetton_master !== "string" || tonAddressIdentity(t.jetton_master) !== masterId) return null;
    if (!source || !dest || (source !== ownerId && dest !== ownerId) || amount === null || !hash) return null;
    if (typeof t.transaction_lt !== "string" || !/^\d{1,30}$/.test(t.transaction_lt)) return null;
    if (typeof t.transaction_now !== "number" || !Number.isSafeInteger(t.transaction_now) || t.transaction_now <= 0) return null;
    const delta = source === ownerId && dest === ownerId ? 0n : source === ownerId ? -amount : amount;
    const dedupe = `${t.transaction_lt}|${hash}|${delta}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (delta !== 0n) out.push({ t: t.transaction_now * 1000, delta });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function parsePrices(json: unknown): BalancePoint[] | null {
  const rows = (json as { prices?: unknown } | null)?.prices;
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 5_000) return null;
  const out: BalancePoint[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "number" || typeof row[1] !== "number" || !Number.isFinite(row[0]) || !Number.isFinite(row[1]) || row[1] <= 0) return null;
    if (!out.length || row[0] > out[out.length - 1]!.t) out.push({ t: row[0], v: row[1] });
  }
  return out.length >= 2 ? out : null;
}

const priceAt = (prices: BalancePoint[] | null, t: number): number | null => {
  if (!prices) return 0;
  let v: number | null = null;
  for (const p of prices) { if (p.t > t) break; v = p.v; }
  return v;
};

/** Pure reconstruction + sampling. Null when balances cannot be proven. */
export function buildPoints(input: {
  start: number; now: number; tonCurrent: bigint; usdtCurrent: bigint;
  txs: TonBalanceTx[]; moves: UsdtMove[]; tonPrices: BalancePoint[] | null; usdtPrices: BalancePoint[] | null;
}): BalancePoint[] | null {
  const { start, now, txs, moves } = input;
  if (txs.length && txs[txs.length - 1]!.after !== input.tonCurrent) return null;
  const usdtInitial = input.usdtCurrent - moves.reduce((s, m) => s + m.delta, 0n);
  let check = usdtInitial;
  if (check < 0n) return null;
  for (const m of moves) { check += m.delta; if (check < 0n) return null; }
  const tonAt = (t: number) => {
    let v = txs.length ? txs[0]!.before : input.tonCurrent;
    for (const tx of txs) { if (tx.t > t) break; v = tx.after; }
    return v;
  };
  const usdtAt = (t: number) => moves.reduce((s, m) => (m.t <= t ? s + m.delta : s), usdtInitial);
  const priceTimes = [...(input.tonPrices ?? []), ...(input.usdtPrices ?? [])].map((p) => p.t).filter((t) => t >= start && t <= now);
  const unique = [...new Set(priceTimes)].sort((a, b) => a - b);
  const stride = Math.max(1, Math.ceil(unique.length / 360));
  const times = new Set<number>([start, now, ...unique.filter((_, i) => i % stride === 0)]);
  for (const e of [...txs.map((t) => t.t), ...moves.map((m) => m.t)]) {
    if (e >= start && e <= now) { times.add(e); if (e - 1 >= start) times.add(e - 1); }
  }
  const points: BalancePoint[] = [];
  for (const t of [...times].sort((a, b) => a - b)) {
    const tp = priceAt(input.tonPrices, t);
    const up = priceAt(input.usdtPrices, t);
    if (tp === null || up === null) continue;
    const v = (Number(tonAt(t)) / 1e9) * tp + (Number(usdtAt(t)) / 1e6) * up;
    if (!Number.isFinite(v) || v < 0) return null;
    points.push({ t, v });
  }
  return points.length >= 2 ? points : null;
}

const priceCache = new Map<string, { at: number; points: BalancePoint[] }>();
const priceInflight = new Map<string, Promise<BalancePoint[] | null>>();
export function clearBalancePriceCache(): void { priceCache.clear(); priceInflight.clear(); }

async function loadPrices(coin: string, days: number, deps: Deps, now: number): Promise<BalancePoint[] | null> {
  const key = `${coin}|${days}`;
  const hit = priceCache.get(key);
  if (hit && now - hit.at < PRICE_TTL_MS) return hit.points;
  const running = priceInflight.get(key);
  if (running) return running;
  const job = (async () => {
    // Shared cold budget: CoinGecko Demo is ~10k calls/month across the app.
    const rate = await getRateStore().consume(now, [
      { key: "cg:balgraph", limit: 8, windowMs: 60_000 },
      { key: "cg:balgraph:day", limit: 96, windowMs: DAY },
    ]);
    if (!rate.ok) return hit?.points ?? null;
    try {
      const cfg = coingeckoConfig();
      const res = await (deps.fetch ?? fetch)(`${cfg.baseUrl}/coins/${coin}/market_chart?vs_currency=usd&days=${days}`, { headers: cfg.headers, signal: AbortSignal.timeout(7_000) });
      if (!res.ok) return hit?.points ?? null;
      const points = parsePrices(await res.json().catch(() => null));
      if (points) priceCache.set(key, { at: now, points });
      return points ?? hit?.points ?? null;
    } catch { return hit?.points ?? null; }
  })().finally(() => priceInflight.delete(key));
  priceInflight.set(key, job);
  return job;
}

async function series(coin: string, range: BalanceRange, deps: Deps, now: number): Promise<BalancePoint[] | null> {
  const days = priceDays(range, now);
  const main = await loadPrices(coin, days, deps, now);
  if (!main || range !== "ytd" || days <= 90) return main;
  const today = await loadPrices(coin, 1, deps, now);
  if (!today) return main;
  const last = main[main.length - 1]!.t;
  return [...main, ...today.filter((p) => p.t > last)];
}

async function toncenter(deps: Deps, path: string): Promise<unknown | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  try {
    const res = await withTransientRetry(
      () => f(`https://toncenter.com/api/v3/${path}`, { ...(key ? { headers: { "X-API-Key": key } } : {}), signal: AbortSignal.timeout(8_000) }),
      { attempts: 2, backoffMs: [1_100], sleep: deps.sleep },
    );
    return res.ok ? await res.json().catch(() => null) : null;
  } catch { return null; }
}

export async function handleTonBalanceHistory(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const url = new URL(request.url);
  const check = validateTonAddress(url.searchParams.get("address"));
  const range = url.searchParams.get("range") as BalanceRange | null;
  if (!check.ok || check.address.length !== 48) return json({ error: "Bad address." }, 400);
  if (!range || !(BALANCE_RANGES as readonly string[]).includes(range)) return json({ error: "Bad range." }, 400);
  const now = deps.now ?? Date.now();
  const start = rangeStart(range, now);
  const reply = (status: BalanceHistoryReply["status"], points: BalancePoint[] = [], priceAtMs: number | null = null) =>
    json({ range, status, points, at: now, priceAt: priceAtMs } satisfies BalanceHistoryReply);
  const rate = await getRateStore().consume(now, [
    { key: "tonbalhist:global", limit: 120, windowMs: 60_000 },
    { key: `tonbalhist:${clientIp(request)}`, limit: 20, windowMs: 60_000 },
    ...toncenterBudgetOps("read", 8), // txs+transfers (2 tries each) + TON + USDT contract (3)
  ]);
  if (!rate.ok) return reply("unavailable");

  const address = check.address;
  const startSec = Math.floor(start / 1000);
  const endSec = Math.floor(now / 1000);
  // Sequential: anonymous Toncenter is about 1 rps.
  const txJson = await toncenter(deps, `transactions?account=${encodeURIComponent(address)}&start_utime=${startSec}&end_utime=${endSec}&limit=${MAX_ROWS}&offset=0&sort=asc`);
  const txs = txJson === null ? null : parseTonBalanceTxs(txJson, address);
  if (txs === "too_many") return reply("too_many");
  if (!txs) return reply("unavailable");
  const moveJson = await toncenter(deps, `jetton/transfers?owner_address=${encodeURIComponent(address)}&jetton_master=${encodeURIComponent(PINNED_JETTONS[0]!.master)}&start_utime=${startSec}&end_utime=${endSec}&limit=${MAX_ROWS}&offset=0&sort=asc`);
  const moves = moveJson === null ? null : parseUsdtMoves(moveJson, address);
  if (moves === "too_many") return reply("too_many");
  if (!moves) return reply("unavailable");
  const tonCurrent = deps.tonUnits ? await deps.tonUnits() : await fetchNativeUnits("ton", address, deps);
  if (tonCurrent === null) return reply("unavailable");
  const usdtCurrent = deps.usdtUnits ? await deps.usdtUnits() : await readUsdtWallet(deps, address).then((w) => (w ? BigInt(w.units) : null));
  if (usdtCurrent === null) return reply("unavailable");
  if (tonCurrent === 0n && usdtCurrent === 0n && !txs.length && !moves.length)
    return reply("empty", [{ t: start, v: 0 }, { t: now, v: 0 }]);

  const tonZero = tonCurrent === 0n && txs.every((t) => t.before === 0n && t.after === 0n);
  const usdtZero = usdtCurrent === 0n && !moves.length;
  const tonPrices = tonZero ? null : await series("the-open-network", range, deps, now);
  if (!tonZero && !tonPrices) return reply("unavailable");
  const usdtPrices = usdtZero ? null : await series("tether", range, deps, now);
  if (!usdtZero && !usdtPrices) return reply("unavailable");
  const points = buildPoints({ start, now, tonCurrent, usdtCurrent, txs, moves, tonPrices, usdtPrices });
  if (!points) return reply("unavailable");
  const fresh = [tonPrices, usdtPrices].filter((p): p is BalancePoint[] => Boolean(p)).map((p) => p[p.length - 1]!.t);
  return reply("ok", points, fresh.length ? Math.min(...fresh) : null);
}
