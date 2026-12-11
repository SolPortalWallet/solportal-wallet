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

const TIMEOUT_MS = 6_000;
const CACHE_MS = 30_000;
const LIMIT = 20;
const NO_STORE = { "cache-control": "no-store" } as const;

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };
export type TonHistoryReply = { txs: TonTx[] | null; at: number };

export async function fetchTonHistory(address: string, deps: Deps = {}): Promise<TonTx[] | null> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  try {
    const key = env.TONCENTER_API_KEY?.trim();
    const url = `https://toncenter.com/api/v2/getTransactions?address=${encodeURIComponent(address)}&limit=${LIMIT}&archival=false`;
    const res = await f(url, { ...(key ? { headers: { "X-API-Key": key } } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) });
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
  const rate = await getRateStore().consume(now, [
    { key: `tonhist:global`, limit: 300, windowMs: 60_000 },
    { key: `tonhist:${clientIp(request)}`, limit: 20, windowMs: 60_000 },
  ]);
  if (!rate.ok) return json({ txs: null, at: now } satisfies TonHistoryReply);
  const txs = await fetchTonHistory(address, deps);
  // Cache failures briefly too, so a flaky upstream isn't hammered by retries.
  cache.set(address, { at: txs === null ? now - CACHE_MS + 10_000 : now, txs });
  if (cache.size > 2_000) cache.delete(cache.keys().next().value!);
  return json({ txs, at: now } satisfies TonHistoryReply);
}
