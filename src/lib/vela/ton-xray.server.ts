// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/ton-xray?address=… (+ &detail=activity): read-only TON X-ray for
 * any TON address, Toncenter only. Core is exactly two charged calls with
 * zero retries (v2 getAddressInformation, v3 jetton/wallets limit=100),
 * paced sequential; activity is one tap-only call. No prices, no USD total,
 * no other provider, no logs or tracking: the address lives only in a
 * short in-memory cache keyed by account identity (EQ/UQ/raw are one entry).
 * A failed part is null (Unknown), never zero. The pinned parser below is
 * display-only and local to X-ray: it includes USDT from the indexer, while
 * Home's sendable USDT stays contract-read; no send/trade path imports it.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { PINNED_JETTONS, formatPinnedUnits } from "@/lib/vela/ton-jetton-registry";
import { parseOtherJettons } from "@/lib/vela/ton-jettons";
import { friendlyTonAddress, parseToncenterTransactions, tonAddressIdentity, type TonTx } from "@/lib/vela/ton-parse";
import { parseTonAccount, type TonXrayJettons, type TonXrayKnown, type TonXrayReply } from "@/lib/vela/ton-xray";

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };
const CACHE_MS = 120_000;
const PARTIAL_MS = 10_000;
const DIGITS = /^\d{1,40}$/;
const coreCache = new Map<string, { until: number; body: TonXrayReply }>();
const activityCache = new Map<string, { until: number; txs: TonTx[] | null; at: number }>();
export function clearTonXrayCache(): void { coreCache.clear(); activityCache.clear(); }

/** X-ray-only pinned display rows (USDT included), by master identity only. */
export function parseXrayPinned(json: unknown, owner: string): TonXrayKnown[] | null {
  const j = json as { jetton_wallets?: unknown } | null;
  const ownerId = tonAddressIdentity(owner);
  if (!j || !Array.isArray(j.jetton_wallets) || !ownerId) return null;
  const byMaster = new Map(PINNED_JETTONS.map((e) => [tonAddressIdentity(e.master), e]));
  const units = new Map<string, string>();
  const conflicted = new Set<string>();
  for (const raw of j.jetton_wallets.slice(0, 200)) {
    const w = raw as { balance?: unknown; owner?: unknown; jetton?: unknown } | null;
    const entry = w && typeof w.jetton === "string" ? byMaster.get(tonAddressIdentity(w.jetton) ?? "") : undefined;
    if (!w || !entry || typeof w.owner !== "string" || tonAddressIdentity(w.owner) !== ownerId) continue;
    if (typeof w.balance !== "string" || !DIGITS.test(w.balance) || BigInt(w.balance) === 0n) continue;
    const prior = units.get(entry.id);
    if (prior !== undefined && prior !== w.balance) conflicted.add(entry.id);
    else units.set(entry.id, w.balance);
  }
  return PINNED_JETTONS.flatMap((e) => {
    const u = units.get(e.id);
    return u && !conflicted.has(e.id)
      ? [{ id: e.id, symbol: e.symbol, name: e.name, master: e.master, amount: formatPinnedUnits(u, e.decimals), units: u }]
      : [];
  });
}

function jettonsOf(json: unknown, address: string): TonXrayJettons | null {
  const known = parseXrayPinned(json, address);
  const other = parseOtherJettons(json, address, 100);
  if (!known || !other) return null;
  const rows = (json as { jetton_wallets: unknown[] }).jetton_wallets;
  return {
    known,
    other: other.slice(0, 25).map((r) => ({ ...r, master: friendlyTonAddress(tonAddressIdentity(r.master) ?? r.master) ?? r.master })),
    otherTotal: other.length,
    scamFlagged: other.filter((r) => r.indexerScam).length,
    truncated: rows.length >= 100,
  };
}

async function toncenter(deps: Deps, url: string): Promise<unknown | null> {
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      headers: { accept: "application/json", ...(key ? { "X-API-Key": key } : {}) },
      signal: AbortSignal.timeout(8_000),
    });
    return res.ok ? await res.json().catch(() => null) : null;
  } catch { return null; }
}

export async function handleTonXray(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (b: unknown, s = 200) => Response.json(b, { status: s, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const url = new URL(request.url);
  const detail = url.searchParams.get("detail");
  if (detail !== null && detail !== "activity") return json({ error: "Unknown detail." }, 400);
  const check = validateTonAddress(url.searchParams.get("address"));
  if (!check.ok) return json({ error: check.error }, 400);
  const identity = tonAddressIdentity(check.address);
  const address = identity ? friendlyTonAddress(identity) : null;
  if (!identity || !address) return json({ error: "That isn't a valid TON address." }, 400);
  const now = deps.now ?? Date.now();
  const activity = detail === "activity";
  if (activity) { const hit = activityCache.get(identity); if (hit && now < hit.until) return json({ txs: hit.txs, at: hit.at }); }
  else { const hit = coreCache.get(identity); if (hit && now < hit.until) return json(hit.body); }
  const ip = clientIp(request);
  const env = deps.env ?? process.env;
  const cost = activity ? TONCENTER_COST.tonXrayActivity : TONCENTER_COST.tonXrayCore;
  const rate = await getRateStore().consume(now, [
    { key: "tonxray:global", limit: 120, windowMs: 60_000 },
    { key: `tonxray:${ip}`, limit: 10, windowMs: 60_000 },
    ...toncenterBudgetOps("read", cost, env, ip),
  ]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const live: Deps = { ...deps, fetch: pacedToncenterFetch(deps, Date.now() + 24_000, { retries: 0 }) };
  const a = encodeURIComponent(address);
  if (activity) {
    const data = await toncenter(live, `https://toncenter.com/api/v2/getTransactions?address=${a}&limit=20&archival=false`);
    const txs = data === null ? null : parseToncenterTransactions(data, 20);
    activityCache.set(identity, { until: now + (txs ? CACHE_MS : PARTIAL_MS), txs, at: now });
    if (activityCache.size > 1_000) activityCache.delete(activityCache.keys().next().value!);
    return json({ txs, at: now });
  }
  const accountData = await toncenter(live, `https://toncenter.com/api/v2/getAddressInformation?address=${a}`);
  const wallets = await toncenter(live, `https://toncenter.com/api/v3/jetton/wallets?owner_address=${a}&exclude_zero_balance=true&limit=100&offset=0`);
  const body: TonXrayReply = {
    address,
    account: accountData === null ? null : parseTonAccount(accountData),
    jettons: wallets === null ? null : jettonsOf(wallets, address),
    at: now,
  };
  coreCache.set(identity, { until: now + (body.account && body.jettons ? CACHE_MS : PARTIAL_MS), body });
  if (coreCache.size > 1_000) coreCache.delete(coreCache.keys().next().value!);
  return json(body);
}
