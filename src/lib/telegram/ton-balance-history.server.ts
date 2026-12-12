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
 * more is an explicit too_many, never a silently truncated line. A busy
 * wallet under those caps can still sample past the client's 1,000-point
 * limit (a before/after pair per event plus price samples), so points are
 * downsampled server-side: first/last always, the largest jumps next, then
 * an even spread. The whole request works inside a 24 s budget (the route's
 * function gets 30 s in vite.config.ts): past it the answer is unavailable,
 * never a function timeout. No address
 * cache, logging, tracking or retention; only public prices are cached.
 * Other jettons are not included. YTD starts Jan 1 00:00 UTC.
 *
 * A successful 1d answer also carries `newWallet: true` when the wallet is
 * PROVEN new on-chain — no TON transaction and no official-USDT transfer at
 * all, or the first of either less than 7 days ago (one bounded limit=1
 * earliest-row probe each, the USDT one skipped when TON already answers
 * older or unknown). The client then draws that one real day series under
 * every pill instead of spending a fresh set of paced Toncenter calls per tap
 * on a wallet with nothing older to show (phone, 2026-12-11: an empty
 * wallet's 1D loaded, then 1M hit "Graph unavailable"). Anything unproven —
 * a probe that fails, rate-limits, or answers a malformed row — is treated as
 * older, so a wallet is never falsely claimed new; the day series itself
 * still answers. On-chain first activity, not a local creation date, so an
 * imported old wallet is older and a zero-now wallet with old history too.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { sleepMs } from "@/lib/retry-429.server";
import { coingeckoBudgetOps, noteBudgetDenial, toncenterBudgetOps } from "@/lib/upstream-budget.server";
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
/** The client parser rejects more; buildPoints downsamples to this. */
const MAX_POINTS = 1_000;
/** Whole-request budget: paced Toncenter calls, retries and prices. Under the route's 30 s function limit. */
export const TON_BALANCE_BUDGET_MS = 24_000;
const PRICE_TTL_MS = 60 * 60_000;
const DIGITS = /^\d{1,40}$/;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = {
  fetch?: typeof fetch;
  now?: number;
  env?: NodeJS.Dict<string>;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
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

/**
 * Deterministic cap at MAX_POINTS. First and last always survive (the big
 * number and the change line read them), then both sides of the largest
 * jumps — deposits and withdrawals are the story of this line — up to
 * three quarters of the budget, then an even spread of what is left so
 * quiet stretches keep their price shape. Values are never averaged or
 * invented: every kept point is a real sampled point.
 */
export function downsamplePoints(points: BalancePoint[], max = MAX_POINTS): BalancePoint[] {
  if (points.length <= max) return points;
  const keep = new Set([0, points.length - 1]);
  const jumps = points
    .slice(1)
    .map((p, i) => ({ i: i + 1, size: Math.abs(p.v - points[i]!.v) }))
    .filter((j) => j.size > 0)
    .sort((a, b) => b.size - a.size || a.i - b.i);
  for (const j of jumps) {
    if (keep.size >= Math.floor(max * 0.75)) break;
    keep.add(j.i - 1);
    keep.add(j.i);
  }
  const rest = points.map((_, i) => i).filter((i) => !keep.has(i));
  const room = max - keep.size;
  for (let j = 0; j < room; j++) keep.add(rest[Math.floor(((j + 0.5) * rest.length) / room)]!);
  return [...keep].sort((a, b) => a - b).map((i) => points[i]!);
}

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
  return points.length >= 2 ? downsamplePoints(points) : null;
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
    const cfg = coingeckoConfig();
    const rate = await getRateStore().consume(now, [
      { key: "cg:balgraph", limit: 8, windowMs: 60_000 },
      { key: "cg:balgraph:day", limit: 96, windowMs: DAY },
      ...coingeckoBudgetOps(1, cfg.plan),
    ]);
    if (!rate.ok) { noteBudgetDenial("coingecko", now); return hit?.points ?? null; }
    try {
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

/** Wait for a shared price load only until the deadline; the load itself keeps running and caches. */
async function byDeadline<T>(job: Promise<T>, deadlineAt: number): Promise<T | null> {
  const ms = deadlineAt - Date.now();
  if (ms <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([job, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally { clearTimeout(timer); }
}

/**
 * One paced, bounded-retry fetch for EVERY Toncenter call this route makes
 * (phone, 2026-12-11: an empty 0 TON / 0 USDT wallet showed "Graph
 * unavailable"). Live checks that day proved every shape the parsers expect
 * — v3 transactions/jetton transfers for an uninitialized account are
 * `{transactions: [], address_book: {}}` / `{jetton_transfers: [], …}`,
 * v2 balance is `{ok: true, result: "0"}`, the derived USDT wallet is
 * `state: "uninitialized"`, and funded rows carry raw `0:<hex>` accounts,
 * string lt/amount/balances and numeric times — but only when the calls
 * were spaced out. As shipped, the two v3 calls retried once while the TON
 * balance (chain-balance) and the USDT contract reads (ton-send) had no
 * retry and nothing paced the 5-6 sequential calls, each answering in
 * ~0.2-0.8 s, against anonymous Toncenter's ~1 rps tier on shared
 * serverless egress, with Home's balance/history/jetton reads in the same
 * second. ton-history.server.ts records the same failure: "one unretried
 * call routinely lost to a 429". Any one 429 here made the whole graph
 * unavailable, empty wallet included.
 *
 * So: without an API key, Toncenter call starts are spaced past the
 * 1-second window; 429/5xx/network answers retry with a backoff that
 * clears it (a Retry-After over 3 s is respected by not retrying), at most
 * 3 attempts per call and at most 6 retries across the whole request, so
 * the worst case is the base calls (6, or 8 on a 1d request with its two
 * new-wallet probes) + 6 retries = the 12 or 14 units charged below.
 * Read-only GETs and get-methods only — nothing here can send.
 * Each attempt gets a fresh timeout signal (a caller's signal that already
 * timed out would abort every retry instantly). Non-Toncenter URLs
 * (CoinGecko prices) pass through untouched.
 */
export function pacedToncenterFetch(deps: Deps, deadlineAt = Number.POSITIVE_INFINITY): typeof fetch {
  const base = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? sleepMs;
  const keyed = Boolean((deps.env ?? process.env).TONCENTER_API_KEY?.trim());
  let lastStart = 0;
  let retriesLeft = 6;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://toncenter.com/")) return base(input as never, init);
    for (let attempt = 0; ; attempt++) {
      if (!keyed && lastStart) {
        const wait = lastStart + 1_100 - Date.now();
        // Never sleep or start a call the budget cannot finish: the callers
        // all read a throw as unavailable, which beats a function timeout.
        if (wait > 0) {
          if (Date.now() + wait >= deadlineAt) throw new Error("ton balance budget");
          await sleep(wait);
        }
      }
      const remaining = deadlineAt - Date.now();
      if (remaining <= 0) throw new Error("ton balance budget");
      lastStart = Date.now();
      let res: Response;
      try {
        res = await base(input as never, { ...init, signal: AbortSignal.timeout(Math.min(8_000, remaining)) });
      } catch (e) {
        const backoff = attempt ? 1_800 : 1_200;
        if (attempt >= 2 || retriesLeft <= 0 || Date.now() + backoff >= deadlineAt) throw e;
        retriesLeft--;
        await sleep(backoff);
        continue;
      }
      if (res.status !== 429 && res.status < 500) return res;
      const retryAfter = Number(res.headers.get("retry-after"));
      if (Number.isFinite(retryAfter) && retryAfter > 3) return res;
      const backoff = Math.max(attempt ? 1_800 : 1_200, Number.isFinite(retryAfter) ? retryAfter * 1_000 : 0);
      if (attempt >= 2 || retriesLeft <= 0 || Date.now() + backoff >= deadlineAt) return res;
      retriesLeft--;
      await sleep(backoff);
    }
  }) as typeof fetch;
}

async function toncenter(deps: Deps, path: string): Promise<unknown | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  try {
    const res = await f(`https://toncenter.com/api/v3/${path}`, { ...(key ? { headers: { "X-API-Key": key } } : {}), signal: AbortSignal.timeout(8_000) });
    return res.ok ? await res.json().catch(() => null) : null;
  } catch { return null; }
}

/** Earliest activity in ms, null for provably none, "unknown" for anything unproven. */
export type FirstActivity = number | null | "unknown";

/** One earliest-row (sort=asc, limit=1) transactions answer, parsed as strictly as the range rows. */
export function parseFirstTonActivity(json: unknown, owner: string): FirstActivity {
  const txs = parseTonBalanceTxs(json, owner);
  if (!txs || txs === "too_many" || txs.length > 1) return "unknown";
  return txs[0]?.t ?? null;
}

/**
 * One earliest-row pinned-USDT transfers answer. An aborted transfer moved
 * nothing, but as the earliest row it still counts here: counting it can only
 * make a wallet look older, and older is the safe direction. Identity, pinned
 * master and time are checked; a row for anyone else proves nothing.
 */
export function parseFirstUsdtActivity(json: unknown, owner: string): FirstActivity {
  const rows = (json as { jetton_transfers?: unknown } | null)?.jetton_transfers;
  const ownerId = tonAddressIdentity(owner);
  const masterId = tonAddressIdentity(PINNED_JETTONS[0]!.master);
  if (!Array.isArray(rows) || !ownerId || !masterId || rows.length > 1) return "unknown";
  if (!rows.length) return null;
  const t = rows[0] as Record<string, unknown> | null;
  const source = typeof t?.source === "string" ? tonAddressIdentity(t.source) : null;
  const dest = typeof t?.destination === "string" ? tonAddressIdentity(t.destination) : null;
  if (!t || typeof t.jetton_master !== "string" || tonAddressIdentity(t.jetton_master) !== masterId) return "unknown";
  if (!source || !dest || (source !== ownerId && dest !== ownerId)) return "unknown";
  if (typeof t.transaction_now !== "number" || !Number.isSafeInteger(t.transaction_now) || t.transaction_now <= 0) return "unknown";
  return t.transaction_now * 1000;
}

/** New only when both histories are proven absent or first seen under 7 days ago. Exactly 7 days is older. */
export function isProvenNewWallet(firstTon: FirstActivity, firstUsdt: FirstActivity, now: number): boolean {
  return [firstTon, firstUsdt].every((t) => t === null || (typeof t === "number" && t > now - 7 * DAY));
}

/**
 * The two bounded probes, through the same paced, retrying, budget-charged
 * fetch as everything else. The USDT probe is skipped when TON alone already
 * rules new out (older, or unknown), so an established wallet pays one extra
 * call on its day request and only a possibly-new one pays two. A probe that
 * fails or runs out of request budget answers unknown, never an error: the
 * day series is already proven and must not be lost to the age check.
 */
async function provenNewWallet(live: Deps, address: string, now: number): Promise<{ newWallet: boolean; noHistory: boolean }> {
  const txJson = await toncenter(live, `transactions?account=${encodeURIComponent(address)}&limit=1&offset=0&sort=asc`);
  const firstTon = txJson === null ? "unknown" : parseFirstTonActivity(txJson, address);
  if (!isProvenNewWallet(firstTon, null, now)) return { newWallet: false, noHistory: false };
  const moveJson = await toncenter(live, `jetton/transfers?owner_address=${encodeURIComponent(address)}&jetton_master=${encodeURIComponent(PINNED_JETTONS[0]!.master)}&limit=1&offset=0&sort=asc`);
  const firstUsdt = moveJson === null ? "unknown" : parseFirstUsdtActivity(moveJson, address);
  return { newWallet: isProvenNewWallet(firstTon, firstUsdt, now), noHistory: firstTon === null && firstUsdt === null };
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
  const reply = (status: BalanceHistoryReply["status"], points: BalancePoint[] = [], priceAtMs: number | null = null, newWallet = false) =>
    json({ range, status, points, at: now, priceAt: priceAtMs, ...(newWallet ? { newWallet: true as const } : {}) } satisfies BalanceHistoryReply);
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "tonbalhist:global", limit: 120, windowMs: 60_000 },
    { key: `tonbalhist:${ip}`, limit: 20, windowMs: 60_000 },
    // Worst case: txs + transfers + TON balance + USDT contract (3) = 6 base
    // calls, plus on 1d the two earliest-row new-wallet probes, plus the paced
    // fetch's request-wide cap of 6 retries either way. The IP is passed so
    // this route also spends the shared per-IP Toncenter counters (#187), like
    // every other Toncenter route.
    ...toncenterBudgetOps("read", range === "1d" ? 14 : 12, process.env, ip),
  ]);
  if (!rate.ok) return reply("unavailable");

  const address = check.address;
  const startSec = Math.floor(start / 1000);
  const endSec = Math.floor(now / 1000);
  // Sequential, and every Toncenter call — the balance and USDT contract
  // reads included — goes through the one paced, retrying fetch.
  const deadlineAt = Date.now() + (deps.budgetMs ?? TON_BALANCE_BUDGET_MS);
  const live: Deps = { ...deps, fetch: pacedToncenterFetch(deps, deadlineAt) };
  const txJson = await toncenter(live, `transactions?account=${encodeURIComponent(address)}&start_utime=${startSec}&end_utime=${endSec}&limit=${MAX_ROWS}&offset=0&sort=asc`);
  const txs = txJson === null ? null : parseTonBalanceTxs(txJson, address);
  if (txs === "too_many") return reply("too_many");
  if (!txs) return reply("unavailable");
  const moveJson = await toncenter(live, `jetton/transfers?owner_address=${encodeURIComponent(address)}&jetton_master=${encodeURIComponent(PINNED_JETTONS[0]!.master)}&start_utime=${startSec}&end_utime=${endSec}&limit=${MAX_ROWS}&offset=0&sort=asc`);
  const moves = moveJson === null ? null : parseUsdtMoves(moveJson, address);
  if (moves === "too_many") return reply("too_many");
  if (!moves) return reply("unavailable");
  // Quiet day: age BEFORE the balance reads (phone, 2026-12-11: an empty
  // wallet sat on "Loading chart…" over a minute). The old order spent seven
  // sequential paced Toncenter calls on a brand-new wallet — day rows, TON
  // balance, USDT contract derive + state, then the two probes — each spaced
  // past the anonymous 1 s window and retrying 429s against Home's own reads,
  // so the commonest wallet was also the slowest and the likeliest to run the
  // request budget out. No TON transaction and no official-USDT transfer
  // EVER already proves both balances zero, so that wallet answers flat $0
  // in four calls and never touches the contract reads. Anything unproven
  // (a probe that failed or rate-limited) falls through to the full reads
  // below, exactly as before; a busy day still probes last, so a slow probe
  // can never blank a proven series.
  const age = range === "1d" && !txs.length && !moves.length ? await provenNewWallet(live, address, now) : null;
  if (age?.noHistory) return reply("empty", [{ t: start, v: 0 }, { t: now, v: 0 }], null, true);
  const tonCurrent = deps.tonUnits ? await deps.tonUnits() : await fetchNativeUnits("ton", address, live);
  if (tonCurrent === null) return reply("unavailable");
  const usdtCurrent = deps.usdtUnits ? await deps.usdtUnits() : await readUsdtWallet(live, address).then((w) => (w ? BigInt(w.units) : null));
  if (usdtCurrent === null) return reply("unavailable");
  if (tonCurrent === 0n && usdtCurrent === 0n && !txs.length && !moves.length)
    return reply("empty", [{ t: start, v: 0 }, { t: now, v: 0 }], null, age?.newWallet ?? false);

  const tonZero = tonCurrent === 0n && txs.every((t) => t.before === 0n && t.after === 0n);
  const usdtZero = usdtCurrent === 0n && !moves.length;
  if (Date.now() >= deadlineAt) return reply("unavailable");
  const tonPrices = tonZero ? null : await byDeadline(series("the-open-network", range, deps, now), deadlineAt);
  if (!tonZero && !tonPrices) return reply("unavailable");
  const usdtPrices = usdtZero || Date.now() >= deadlineAt ? null : await byDeadline(series("tether", range, deps, now), deadlineAt);
  if (!usdtZero && !usdtPrices) return reply("unavailable");
  const points = buildPoints({ start, now, tonCurrent, usdtCurrent, txs, moves, tonPrices, usdtPrices });
  if (!points) return reply("unavailable");
  const fresh = [tonPrices, usdtPrices].filter((p): p is BalancePoint[] => Boolean(p)).map((p) => p[p.length - 1]!.t);
  // A busy day probes last, only on a proven series: a slow or rate-limited
  // probe can only leave the wallet unproven (real per-range fetches), never
  // blank it. A quiet day already probed above and reuses that answer.
  return reply("ok", points, fresh.length ? Math.min(...fresh) : null, age?.newWallet ?? (range === "1d" && (await provenNewWallet(live, address, now)).newWallet));
}
