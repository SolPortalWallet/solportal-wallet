// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Read-only Jetton Check: Toncenter v3 master/holders + GeckoTerminal TON
 * pools. Cached, rate-limited, no wallet data/tracking.
 *
 * A usable GeckoTerminal token-pool list is authoritative, empty included:
 * no fallback may resurrect a pool that list did not retain. Only when the
 * list itself is unusable (non-2xx, timeout, network, unparseable) AND the
 * master identity is an exact local MARKET_JETTONS pin may the budgeted
 * Telegram pinned feed stand in with that one pinned pool, re-validated
 * here and labelled pinned-pool-only (other pools and pool age unknown).
 * An unpinned or copycat master never reaches the feed.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps, upstreamBudgetOps } from "@/lib/upstream-budget.server";
import { loadTelegramTonMarket } from "@/lib/telegram/ton-market.server";
import { TON_MARKET_LAST_GOOD_MAX_AGE_MS } from "@/lib/telegram/ton-market";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { MARKET_JETTONS } from "@/lib/vela/mainnet-core";
import type { MarketCoinFeed } from "@/lib/vela/market-feed.server";
import { isReserveSupportedByTrading } from "@/lib/vela/token-check";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";
import { jettonVerdict, parseJettonHolders, parseJettonMaster, parseJettonPools, type JettonCheck, type JettonPool } from "@/lib/vela/jetton-check";

/** Bounded GeckoTerminal failure classes; nothing from the response rides along. */
export type GeckoTerminalFailure =
  | "upstream-404" | "upstream-429" | "upstream-4xx" | "upstream-5xx"
  | "upstream-other" | "upstream-timeout" | "upstream-network" | "upstream-parse";
export type Deps = {
  fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>;
  pinnedFeed?: () => Promise<MarketCoinFeed>;
  noteGeckoFailure?: (failure: GeckoTerminalFailure) => void;
};
const cache = new Map<string, { at: number; body: JettonCheck }>();

async function getJson(deps: Deps, url: string, headers: Record<string, string> = {}) { try { const r = await (deps.fetch ?? fetch)(url, { headers: { accept: "application/json", ...headers }, signal: AbortSignal.timeout(7000) }); return r.ok ? await r.json().catch(() => null) : null } catch { return null } }

/** One throttled fixed line per failure class: never an address, URL or body. */
const geckoLoggedAt = new Map<GeckoTerminalFailure, number>();
function logGeckoFailure(failure: GeckoTerminalFailure): void {
  const now = Date.now();
  if (now - (geckoLoggedAt.get(failure) ?? 0) < 60_000) return;
  geckoLoggedAt.set(failure, now);
  console.warn(`[solportal] jetton-check geckoterminal failure=${failure}`);
}
const noteGecko = (deps: Deps, failure: GeckoTerminalFailure) => (deps.noteGeckoFailure ?? logGeckoFailure)(failure);
const errorName = (e: unknown) => (e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "");

/**
 * GeckoTerminal only, where getJson used to collapse every failure to null:
 * the failure class is noted (bounded enum above) so a 429 is told from a
 * 404 in the logs, and a non-2xx body is never read at all.
 */
async function getGeckoJson(deps: Deps, url: string): Promise<{ ok: true; json: unknown } | { ok: false }> {
  let r: Response;
  try {
    r = await (deps.fetch ?? fetch)(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(7000) });
  } catch (e) {
    const name = errorName(e);
    noteGecko(deps, name === "TimeoutError" || name === "AbortError" ? "upstream-timeout" : "upstream-network");
    return { ok: false };
  }
  if (!r.ok) {
    noteGecko(deps, r.status === 404 ? "upstream-404"
      : r.status === 429 ? "upstream-429"
      : r.status >= 400 && r.status < 500 ? "upstream-4xx"
      : r.status >= 500 && r.status < 600 ? "upstream-5xx" : "upstream-other");
    return { ok: false };
  }
  try {
    return { ok: true, json: await r.json() };
  } catch (e) {
    const name = errorName(e);
    noteGecko(deps, name === "TimeoutError" || name === "AbortError" ? "upstream-timeout" : "upstream-parse");
    return { ok: false };
  }
}

/**
 * The exact pinned pool from the Telegram pinned feed, or null. The feed
 * already validates its rows; this trusts none of that: TON feed whose
 * data time is inside the feed's own last-good age bound (never a
 * future or day-old reading dressed as current), a TON non-native coin whose master AND pool identities
 * are exactly the local pin, and liquidity/volume inside the same bounds
 * and reserve-vs-trading floors as the token-pool parser. Identity fields
 * (pool address, pair name, DEX) are rebuilt from the local pin, so a feed
 * row can supply only the two figures; pool age is not in the feed, so
 * createdAt stays null and nothing was excluded here.
 */
async function pinnedPoolFallback(master: string, deps: Deps, now: number): Promise<{ pool: JettonPool; at: number; stale: boolean } | null> {
  const id = tonAddressIdentity(master);
  const pin = id ? MARKET_JETTONS.find((e) => tonAddressIdentity(e.master) === id) : undefined;
  if (!pin) return null;
  let feed: MarketCoinFeed;
  try { feed = await (deps.pinnedFeed ?? (() => loadTelegramTonMarket("trending")))(); } catch { return null; }
  if (!feed || feed.network !== "ton" || typeof feed.updatedAt !== "number" || !Number.isFinite(feed.updatedAt) || feed.updatedAt > now + 5 * 60_000 || now - feed.updatedAt > TON_MARKET_LAST_GOOD_MAX_AGE_MS || !Array.isArray(feed.coins)) return null;
  for (const coin of feed.coins) {
    if (!coin || coin.network !== "ton" || coin.native !== false || typeof coin.address !== "string" || typeof coin.poolAddress !== "string") continue;
    if (tonAddressIdentity(coin.address) !== id || tonAddressIdentity(coin.poolAddress) !== tonAddressIdentity(pin.pool)) continue;
    const liq = coin.liquidityUsd, vol = coin.volume24hUsd;
    if (typeof liq !== "number" || !Number.isFinite(liq) || liq <= 0 || liq > 1_000_000_000) continue;
    if (typeof vol !== "number" || !Number.isFinite(vol) || vol < 0 || vol > liq * 100 + 100_000) continue;
    if (!isReserveSupportedByTrading({ liquidityUsd: liq, volume24hUsd: vol })) continue;
    return {
      pool: { address: pin.pool, name: `${pin.symbol} / GRAM`, dex: pin.venue === "stonfi" ? "STON.fi" : "DeDust", liquidityUsd: liq, volume24hUsd: vol, createdAt: null },
      at: feed.updatedAt, stale: feed.stale === true,
    };
  }
  return null;
}

export async function fetchJettonCheck(master: string, deps: Deps = {}): Promise<JettonCheck | null> {
  const at = deps.now ?? Date.now(), key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim(), h: Record<string, string> = key ? { "X-API-Key": key } : {};
  const m = encodeURIComponent(master);
  // Sequential Toncenter calls: anonymous tier is about 1 rps. 429 becomes unavailable, no retry loop.
  const masterJson = await getJson(deps, `https://toncenter.com/api/v3/jetton/masters?address=${m}&limit=1&offset=0`, h);
  const base = masterJson ? parseJettonMaster(masterJson, master) : null; if (!base) return null;
  const holdersJson = await getJson(deps, `https://toncenter.com/api/v3/jetton/wallets?jetton_address=${m}&exclude_zero_balance=true&limit=100&offset=0&sort=desc`, h);
  const gecko = await getGeckoJson(deps, `https://api.geckoterminal.com/api/v2/networks/ton/tokens/${m}/pools?include=dex,base_token,quote_token&page=1`);
  const parsedPools = gecko.ok ? parseJettonPools(gecko.json, master) : null;
  if (gecko.ok && !parsedPools) noteGecko(deps, "upstream-parse"); // 200, but not a token-pool list
  // A usable list — even [] or everything excluded — never falls back.
  const fallback = parsedPools ? null : await pinnedPoolFallback(master, deps, at);
  const partial = {
    master, ...base,
    holders: holdersJson ? parseJettonHolders(holdersJson, master, base.totalSupplyUnits) : null,
    pools: parsedPools?.pools ?? (fallback ? [fallback.pool] : null),
    excludedPools: parsedPools?.excluded ?? 0,
    poolScope: parsedPools ? "token-pools" as const : fallback ? "pinned-pool-only" as const : null,
    poolDataAt: parsedPools ? at : fallback?.at ?? null,
    poolDataStale: fallback?.stale ?? false,
    at,
  };
  return { ...partial, ...jettonVerdict(partial) };
}
export async function handleJettonCheck(request: Request, deps: Deps = {}) {
  const json = (b: unknown, s = 200) => Response.json(b, { status: s, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const check = validateTonAddress(new URL(request.url).searchParams.get("address"));
  if (!check.ok || check.address.length !== 48) return json({ error: "Paste a full TON jetton master address." }, 400);
  const now = deps.now ?? Date.now(), hit = cache.get(check.address);
  if (hit && now - hit.at < 120000) return json(hit.body);
  const ip = clientIp(request), rate = await getRateStore().consume(now, [{ key: "jettoncheck:global", limit: 120, windowMs: 60000 }, { key: `jettoncheck:${ip}`, limit: 10, windowMs: 60000 }, ...toncenterBudgetOps("read", TONCENTER_COST.jettonCheck, process.env, ip), ...upstreamBudgetOps("geckoterminal", 1)]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const body = await fetchJettonCheck(check.address, deps);
  if (!body) return json({ error: "No jetton master was returned for that address, or Toncenter is unavailable." }, 404);
  cache.set(check.address, { at: now, body }); if (cache.size > 1000) cache.delete(cache.keys().next().value!);
  return json(body);
}
