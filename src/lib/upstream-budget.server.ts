// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { getRateStore, type RateConsume, type RateStore } from "@/lib/rate-store";

/**
 * One shared per-minute budget per paid upstream (Helius, Jupiter), across every route that
 * spends it: rpc proxy, swap-build, quotes, prices, activity, incinerator, explore. Per-IP limits
 * stay on each route; this is the ceiling the whole app can't go over. Override with
 * UPSTREAM_HELIUS_PER_MIN / UPSTREAM_JUPITER_PER_MIN.
 */
export type Upstream = "helius" | "jupiter" | "geckoterminal" | "dexscreener" | "birdeye";

// DexScreener self-cap 60/min (their pairs limit is 300/min; backup only).
// Birdeye units are compute units: one OHLCV call costs ~25 CU, so 50/min,
// 200/hour and 800/day bound the free 30k CU/month tier with headroom.
const DEFAULTS: Record<Upstream, number> = { helius: 1_500, jupiter: 600, geckoterminal: 180, dexscreener: 60, birdeye: 50 };
/**
 * Sustained-burn ceilings (audit 2026-12-11 C-M4): minute limits alone let a
 * distributed caller sit at the ceiling all day. These hour/day defaults are
 * far above beta use (hundreds of visitors in two weeks) but cut worst-case
 * sustained spend by roughly 7-10x. They are spend ceilings, not plan facts:
 * tune with UPSTREAM_<NAME>_PER_HOUR / _PER_DAY when the real plan is known.
 * Counters are shared only when Redis/KV is configured (rate-store.ts);
 * without it they are per-instance, which is a documented residual.
 */
const HOUR_DEFAULTS: Record<Upstream, number> = { helius: 30_000, jupiter: 12_000, geckoterminal: 3_000, dexscreener: 1_800, birdeye: 200 };
const DAY_DEFAULTS: Record<Upstream, number> = { helius: 300_000, jupiter: 120_000, geckoterminal: 30_000, dexscreener: 20_000, birdeye: 800 };
export const UPSTREAM_HOUR_MS = 60 * 60_000;
export const UPSTREAM_DAY_MS = 24 * UPSTREAM_HOUR_MS;

function envLimit(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function upstreamOf(url: string): Upstream | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (host.endsWith("helius-rpc.com") || host.endsWith("helius.xyz") || host.endsWith("helius.dev")) return "helius";
  if (host === "jup.ag" || host.endsWith(".jup.ag")) return "jupiter";
  if (host === "api.geckoterminal.com") return "geckoterminal";
  if (host === "api.dexscreener.com") return "dexscreener";
  if (host === "public-api.birdeye.so") return "birdeye";
  return null;
}

export function upstreamLimit(u: Upstream, env: Record<string, string | undefined> = process.env): number {
  return envLimit(env[`UPSTREAM_${u.toUpperCase()}_PER_MIN`], DEFAULTS[u]);
}

/** Minute + hour + day ops for one paid upstream, for one atomic rate-store consume. */
export function upstreamBudgetOps(u: Upstream, n = 1, env: Record<string, string | undefined> = process.env): RateConsume[] {
  const name = u.toUpperCase();
  return [
    { key: `upstream:${u}`, limit: upstreamLimit(u, env), windowMs: 60_000, n },
    { key: `upstream:hour:${u}`, limit: envLimit(env[`UPSTREAM_${name}_PER_HOUR`], HOUR_DEFAULTS[u]), windowMs: UPSTREAM_HOUR_MS, n },
    { key: `upstream:day:${u}`, limit: envLimit(env[`UPSTREAM_${name}_PER_DAY`], DAY_DEFAULTS[u]), windowMs: UPSTREAM_DAY_MS, n },
  ];
}

/**
 * Shared CoinGecko hour/day ceiling (audit 2026-12-12 M3). Route minute
 * limits stay (they know cold-check shape), but Token Check, Survival Radar
 * and balance-graph prices now spend actual upstream-call costs from ONE
 * counter, so switching routes buys nothing and a script cannot sit at a
 * minute ceiling all day. Defaults are beta spend ceilings, not plan facts:
 * Demo is kept near a ~10k/month key, Pro leaves ample beta headroom while
 * bounding a 36-call Radar rebuild loop. Tune with
 * UPSTREAM_COINGECKO_PER_HOUR / _PER_DAY. Cached answers never charge.
 */
export function coingeckoBudgetOps(cost: number, plan: string, env: Record<string, string | undefined> = process.env): RateConsume[] {
  return [
    { key: "upstream:hour:coingecko", limit: envLimit(env.UPSTREAM_COINGECKO_PER_HOUR, plan === "pro" ? 5_000 : 300), windowMs: UPSTREAM_HOUR_MS, n: cost },
    { key: "upstream:day:coingecko", limit: envLimit(env.UPSTREAM_COINGECKO_PER_DAY, plan === "pro" ? 30_000 : 600), windowMs: UPSTREAM_DAY_MS, n: cost },
  ];
}

const denialLoggedAt = new Map<string, number>();
/** Throttled operator signal for a spent shared budget. Name only: never an IP, address or key. */
export function noteBudgetDenial(name: string, now = Date.now()): void {
  const safe = /^[a-z-]+$/.test(name) ? name : "upstream";
  if (now - (denialLoggedAt.get(safe) ?? 0) < 60_000) return;
  denialLoggedAt.set(safe, now);
  console.warn(`[solportal] shared ${safe} budget denied a request; check upstream plan/usage`);
}

/**
 * Shared Toncenter budget (audit 2026-12-11 C-M1). Every Toncenter route used
 * to carry only its own 300-600/min global against an anonymous ~1 rps tier,
 * so one script could keep Toncenter 429ing for everyone, send reads included.
 * Now all routes spend cost-weighted units (about one per upstream call,
 * retries included) from ONE minute and ONE day counter. The same counter is
 * consumed with a lower limit by lower tiers, which reserves headroom:
 * "optional" (DeDust quotes, tap-only, no polling) may use the first third, "read"
 * (history/jettons/checks) the first two thirds, "balance" (native GRAM only,
 * 2026-12-13: "— GRAM" while every other read had spent the same tier) up to
 * five sixths, and only "send"
 * (state/fee/broadcast/confirm/USDT) may use the whole budget. So at the
 * defaults reads stop at 120/min and 40k/day, balance keeps 30/min and
 * 10k/day of its own, and send keeps the last 30/min and 10k/day — same
 * 180/min and 60k/day ceilings keyed or keyless, nothing raised. Defaults stay
 * above a single anonymous IP's 60/min because serverless egress and an
 * optional API key are not one IP, and a hard 60 would deny real beta users
 * while Toncenter itself would have answered; tune with
 * UPSTREAM_TONCENTER_PER_MIN / _PER_DAY. No address or user data is in a key.
 *
 * Per-IP bound (re-audit 2026-12-11 M1): the tiers alone still let one IP on
 * the send route (60 req/min at cost up to 3) spend the whole 180/min, and a
 * few IPs the whole day. When the caller passes its normalised client IP,
 * the same cost is also charged to ONE per-IP minute and day counter shared
 * by every Toncenter route, so switching routes or tiers buys nothing. The
 * defaults are fractions of the shared budget, not new upstream facts: a third
 * of the minute (60 of 180, audit 2026-12-12: two IPs could spend the old
 * half-share minute; review 2026-12-13: an uncached cold Home is 13 units since the wallet graph (14) was removed from Home,
 * with pinned display balances riding the jettons read and history capped at three coins, and cold Home + trade prepare +
 * execute + one charged retry is 45 of 60 since the 2026-12-16 contract-code
 * calls (prepare 17, execute 14), tested against TONCENTER_COST — one
 * person fits with room, and no ceiling was raised for them) and a sixth of the day (10,000 of 60,000).
 * The day was a twentieth (3,000; lowered 2026-12-12 from #187's 6,000 so
 * sustained burn needed twenty IPs) until production proved it locks a real
 * wallet out (2026-12-13: budget-ip-day on balance/history/jettons after a
 * night of testing). Units are worst case — balance and history charge 3
 * for usually one call, failures charge and are uncached, success caches
 * are 30 s per instance — so 3,000 was only about 110 old cold Homes (27
 * with the graph) or 230 now (13), before quotes, checks or a shared
 * CGNAT/household IP. Toncenter's own published limit is per second only
 * (1 rps keyless, 10 rps free key, docs.ton.org/api/rate-limit; no daily
 * quota), so the day counters are our spend ceiling, not a plan fact: the
 * per-minute bound (60/IP, 180 shared) still does the real abuse work, the
 * shared tiers still reserve balance and send, and one IP can still take
 * at most a sixth of the shared day (sustained burn needs six IPs at the
 * minute cap for hours; distributed abuse remains bounded by the shared
 * ceilings, not solved). Keyed and keyless stay the same: the shared
 * ceilings were already set for either, and env presence is not proof a
 * key is valid. The daily window is first-hit 24 h (rate-store.ts), so
 * raising the limit also unblocks a counter already spent under the old
 * one — at most 3,000 could be charged, leaving at least 6,000 read units.
 * The per-IP counter is tiered the same way (2026-12-13), gentler so normal
 * flows still fit: optional 48, read 54, balance 57, send 60 of the minute
 * (four cold Homes are 52; a read-maxed IP still has exactly one 3-unit
 * balance read, and send the last 3), and 8,000/9,000/9,500/10,000 of the
 * day (about 690 uncached cold Homes before reads stop, balance and send
 * later still). Unparseable IPs share one "unknown" bucket at the same
 * bound; Vercel's x-vercel-forwarded-for is read first, so that bucket
 * should stay near-empty in production. Tune with
 * UPSTREAM_TONCENTER_PER_IP_PER_MIN / _PER_IP_PER_DAY. The key carries only
 * the normalised IP the route limits already use — no address, no tracking.
 */
export type ToncenterTier = "send" | "balance" | "read" | "optional";
/**
 * The one cost table every Toncenter route charges from (about one unit per
 * upstream call, worst case per request; a charged retry is `retry` more).
 * Kept here, not as literals in each route, so the cold-Home-plus-trade
 * budget test (ton-liquid-jettons.test.ts) sums the real charges: raising
 * any route's cost without room under the per-IP minute fails that test
 * instead of silently starving a broadcast.
 */
export const TONCENTER_COST = {
  chainBalance: 3, // one call + up to two bounded retries (#218)
  history: 3, // one call + up to two bounded retries
  jettonsBase: 1, // + one transfer read per JETTON_HISTORY_IDS entry (not per pin)
  balanceGraphDay: 14,
  balanceGraph: 12,
  state: 2, // account + seqno
  stateWithDestination: 3,
  fee: 1,
  broadcast: 1,
  confirm: 3, // account + transactions + seqno
  jettonWallet: 3, // derive wallet + account (its code rides this answer) + wallet data
  dedustQuoteWarm: 7, // pool/native-vault/jetton-vault/master code + is_ready + reserves + estimate
  dedustQuoteCold: 12, // warm + 5 identity calls
  stonfiQuote: 5, // router/pool/master code + get_pool_type + get_pool_data (simulate is route-limited, not Toncenter)
  stonfiQuoteV21: 7, // v2.2 reads + router version + LP-disabled
  retry: 1,
  jettonCheck: 2,
  nfts: 2, // one items page + at most one batch sale-contract read; no retries
  giftCheck: 7, // item row, get_nft_data, address-by-index, royalty, collection, full content, one sale; no retries
  tonXrayCore: 2, // account + jetton wallets, 0 retries
  tonXrayActivity: 1, // tap-only
  gramStaking: 6, // pool+master accounts, pool data, wallet derive+account+data; zero retries
} as const;
export const TONCENTER_PER_MIN_DEFAULT = 180;
export const TONCENTER_PER_DAY_DEFAULT = 60_000;
const TONCENTER_SHARE: Record<ToncenterTier, number> = { send: 1, balance: 5 / 6, read: 2 / 3, optional: 1 / 3 };
const TONCENTER_IP_SHARE: Record<ToncenterTier, number> = { send: 1, balance: 19 / 20, read: 9 / 10, optional: 4 / 5 };

export function toncenterBudgetOps(
  tier: ToncenterTier,
  cost: number,
  env: Record<string, string | undefined> = process.env,
  ip?: string,
): RateConsume[] {
  const perMin = envLimit(env.UPSTREAM_TONCENTER_PER_MIN, TONCENTER_PER_MIN_DEFAULT);
  const perDay = envLimit(env.UPSTREAM_TONCENTER_PER_DAY, TONCENTER_PER_DAY_DEFAULT);
  const share = TONCENTER_SHARE[tier];
  const ops: RateConsume[] = [
    { key: "upstream:toncenter", limit: Math.max(cost, Math.floor(perMin * share)), windowMs: 60_000, n: cost },
    { key: "upstream:day:toncenter", limit: Math.max(cost, Math.floor(perDay * share)), windowMs: UPSTREAM_DAY_MS, n: cost },
  ];
  if (ip) {
    const ipPerMin = envLimit(env.UPSTREAM_TONCENTER_PER_IP_PER_MIN, Math.max(1, Math.floor(perMin / 3)));
    const ipPerDay = envLimit(env.UPSTREAM_TONCENTER_PER_IP_PER_DAY, Math.max(1, Math.floor(perDay / 6)));
    const ipShare = TONCENTER_IP_SHARE[tier];
    ops.push(
      { key: `upstream:toncenter:ip:${ip}`, limit: Math.max(cost, Math.floor(ipPerMin * ipShare)), windowMs: 60_000, n: cost },
      { key: `upstream:day:toncenter:ip:${ip}`, limit: Math.max(cost, Math.floor(ipPerDay * ipShare)), windowMs: UPSTREAM_DAY_MS, n: cost },
    );
  }
  return ops;
}

export class UpstreamBusyError extends Error {
  readonly upstream: Upstream;
  constructor(upstream: Upstream) {
    super(`${upstream} budget exhausted, try again in a minute`);
    this.upstream = upstream;
  }
}

export type UpstreamVerdict = { ok: true } | { ok: false; failedKey?: string };

/**
 * spendUpstream with the denial named: failedKey is the budget key that
 * refused, or "redis-unavailable" when the store itself did not answer —
 * an outage is not a spent budget, and callers that can tell the user so
 * (RPC proxy) must not collapse the two into one 429.
 */
export async function spendUpstreamVerdict(
  url: string,
  n = 1,
  now = Date.now(),
  store: RateStore = getRateStore(),
): Promise<UpstreamVerdict> {
  const u = upstreamOf(url);
  if (!u) return { ok: true };
  const r = await store.consume(now, upstreamBudgetOps(u, n));
  if (!r.ok) {
    noteBudgetDenial(u, now);
    return { ok: false, failedKey: r.failedKey };
  }
  return { ok: true };
}

/** Spend `n` calls of the upstream this url belongs to. Resolves true when allowed (or not a paid upstream). */
export async function spendUpstream(url: string, n = 1, now = Date.now()): Promise<boolean> {
  return (await spendUpstreamVerdict(url, n, now)).ok;
}

/** spendUpstream, throwing UpstreamBusyError when denied. */
export async function requireUpstream(url: string, n = 1): Promise<void> {
  if (!(await spendUpstream(url, n))) throw new UpstreamBusyError(upstreamOf(url)!);
}
