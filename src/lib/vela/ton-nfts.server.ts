// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Read-only TON Collectibles: one Toncenter v3 call, cached, rate-limited. No signing, transfers or tracking. */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { parseTonNfts, type TonNfts } from "@/lib/vela/ton-nfts";
export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };
const LIMIT = 100;
const cache = new Map<string, { at: number; body: TonNfts }>();
export async function handleTonNfts(request: Request, deps: Deps = {}) {
  const json = (b: unknown, s = 200) => Response.json(b, { status: s, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const check = validateTonAddress(new URL(request.url).searchParams.get("address"));
  if (!check.ok || check.address.length !== 48) return json({ error: "Paste a full TON wallet address." }, 400);
  const now = deps.now ?? Date.now(), hit = cache.get(check.address);
  if (hit && now - hit.at < 120000) return json(hit.body);
  const ip = clientIp(request), rate = await getRateStore().consume(now, [{ key: "tonnfts:global", limit: 120, windowMs: 60000 }, { key: `tonnfts:${ip}`, limit: 10, windowMs: 60000 }, ...toncenterBudgetOps("read", TONCENTER_COST.nfts, process.env, ip)]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  let data: unknown = null;
  try {
    const r = await (deps.fetch ?? fetch)(`https://toncenter.com/api/v3/nft/items?owner_address=${encodeURIComponent(check.address)}&limit=${LIMIT}&offset=0`, { headers: { accept: "application/json", ...(key ? { "X-API-Key": key } : {}) }, signal: AbortSignal.timeout(8000) });
    if (r.ok) data = await r.json().catch(() => null);
  } catch { /* unavailable below */ }
  const items = data ? parseTonNfts(data, check.address, LIMIT) : null;
  if (!items) return json({ error: "Collectibles are unavailable right now. Your NFTs are still in your wallet." }, 502);
  const body: TonNfts = { owner: check.address, items, truncated: items.length >= LIMIT, at: now };
  cache.set(check.address, { at: now, body }); if (cache.size > 1000) cache.delete(cache.keys().next().value!);
  return json(body);
}
