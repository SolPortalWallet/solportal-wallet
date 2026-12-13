// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * GET /api/ton-history?address=…: the latest TON transactions of the wallet's own TON address, read-only,
 * through toncenter v2 GET /api/v2/getTransactions (anonymous tier, 1 rps; TONCENTER_API_KEY optional,
 * same as /api/chain-balance). Proxied so the page CSP stays as it is and one cache serves everyone.
 * A slow or broken upstream is never an error for the screen: the answer is 200 with txs null.
 * Nothing is signed or sent; addresses are not logged.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { parseToncenterTransactions, type TonTx } from "@/lib/vela/ton-parse";
import { withTransientRetry } from "@/lib/retry-429.server";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { noteToncenterFailure, observeToncenterFetch, toncenterBudgetFailure } from "@/lib/toncenter-diagnostics.server";

const TIMEOUT_MS = 4_000; // per attempt; bounded retries below
const CACHE_MS = 30_000;
const LIMIT = 20;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };
export type TonHistoryReply = { txs: TonTx[] | null; at: number };

export async function fetchTonHistory(address: string, deps: Deps = {}): Promise<TonTx[] | null> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  try {
    const key = env.TONCENTER_API_KEY?.trim();
    const url = `https://toncenter.com/api/v2/getTransactions?address=${encodeURIComponent(address)}&limit=${LIMIT}&archival=false`;
    // Home fires balance + USDT + history at once against toncenter's 1 rps anonymous
    // tier, so one unretried call routinely lost to a 429 (phone, 2026-12-11). Read-only,
    // so a bounded 429/5xx/network retry is safe; backoff clears the 1-second window.
    const res = await withTransientRetry(
      () => f(url, { ...(key ? { headers: { "X-API-Key": key } } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) }),
      { backoffMs: [700, 1_600], sleep: deps.sleep },
    );
    if (!res.ok) return null;
    return parseToncenterTransactions(await res.json(), LIMIT);
  } catch {
    return null;
  }
}

const cache = new Map<string, { at: number; txs: TonTx[] | null }>();
export function clearTonHistoryCache(): void {
  cache.clear();
}

export async function handleTonHistory(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const check = validateTonAddress(new URL(request.url).searchParams.get("address"));
  if (!check.ok) return json({ error: "Bad address." }, 400);
  const address = check.address;
  const now = deps.now ?? Date.now();
  const hit = cache.get(address);
  if (hit && now - hit.at < CACHE_MS) return json({ txs: hit.txs, at: hit.at } satisfies TonHistoryReply);
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: `tonhist:global`, limit: 300, windowMs: 60_000 },
    { key: `tonhist:${ip}`, limit: 20, windowMs: 60_000 },
    ...toncenterBudgetOps("read", TONCENTER_COST.history, process.env, ip),
  ]);
  if (!rate.ok) { noteToncenterFailure("ton-history", toncenterBudgetFailure(rate.failedKey), now); return json({ txs: null, at: now } satisfies TonHistoryReply); }
  const seen = observeToncenterFetch(deps.fetch ?? fetch);
  const txs = await fetchTonHistory(address, { ...deps, fetch: seen.fetch });
  if (txs === null) noteToncenterFailure("ton-history", seen.failure(), now);
  // Failures are not cached: "tap refresh to try again" must really try again. The
  // bounded retry above plus the per-IP/global rate limits keep upstream load in check,
  // and no long-lived address-keyed last-good copy is kept either.
  if (txs !== null) cache.set(address, { at: now, txs });
  if (cache.size > 2_000) cache.delete(cache.keys().next().value!);
  return json({ txs, at: now } satisfies TonHistoryReply);
}
