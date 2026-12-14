// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Read-only Gift Check. One item address in, a plain-English report out.
 * Toncenter only, sequential, no retries, no metadata URL fetches, no logs.
 * The in-memory cache matches Jetton Check: 120 seconds, not a database.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import {
  buildGiftCheck,
  parseCollectionContentName,
  parseGetNftData,
  parseIndexerItem,
  parseNftAddressByIndex,
  parseRoyaltyParams,
  type GiftCheck,
  type Royalty,
  type StackEntry,
} from "@/lib/vela/ton-gift-check";

export type GiftDeps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; timeoutMs?: number };
type Read = { ok: true; json: unknown } | { ok: false };

const cache = new Map<string, { at: number; body: GiftCheck }>();

export function clearGiftCheckCache(): void {
  cache.clear();
}

async function read(deps: GiftDeps, url: string, init: RequestInit, headers: Record<string, string>): Promise<Read> {
  if (!url.startsWith("https://toncenter.com/")) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 7000);
  try {
    const response = await (deps.fetch ?? fetch)(url, {
      ...init,
      headers: { accept: "application/json", ...headers, ...init.headers },
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false };
    const raw = await response.text();
    // One item row or one get-method cell. A larger body is not parsed.
    if (raw.length > 262144) return { ok: false };
    const json = JSON.parse(raw) as unknown;
    return json === null ? { ok: false } : { ok: true, json };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

function methodStack(json: unknown): StackEntry[] | null {
  const body = json as { exit_code?: unknown; stack?: unknown } | null;
  return body?.exit_code === 0 && Array.isArray(body.stack) ? (body.stack as StackEntry[]) : null;
}

export async function fetchGiftCheck(item: string, deps: GiftDeps = {}): Promise<GiftCheck | null> {
  const at = deps.now ?? Date.now();
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  const headers: Record<string, string> = key ? { "X-API-Key": key } : {};
  const indexerRead = await read(
    deps,
    `https://toncenter.com/api/v3/nft/items?address=${encodeURIComponent(item)}&limit=1&offset=0`,
    { method: "GET" },
    headers,
  );
  const chainRead = await read(
    deps,
    "https://toncenter.com/api/v3/runGetMethod",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: item, method: "get_nft_data", stack: [] }),
    },
    headers,
  );
  if (!indexerRead.ok && !chainRead.ok) return null;
  const indexerParsed = indexerRead.ok ? parseIndexerItem(indexerRead.json, item) : null;
  const chainStack = chainRead.ok ? methodStack(chainRead.json) : null;
  const chain = chainStack ? parseGetNftData(chainStack) : null;
  const initialized = chain?.status === "initialized" ? chain : null;
  let pointsBack: boolean | null = null;
  let royalty: Royalty | null = null;
  let collectionName: string | null = null;
  let readFailed = !indexerRead.ok || !chainRead.ok || (indexerRead.ok && !indexerParsed);
  if (initialized) {
    const index = `0x${BigInt(initialized.index).toString(16)}`;
    const backRead = await read(
      deps,
      "https://toncenter.com/api/v3/runGetMethod",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address: initialized.collection,
          method: "get_nft_address_by_index",
          stack: [{ type: "num", value: index }],
        }),
      },
      headers,
    );
    const royaltyRead = await read(
      deps,
      "https://toncenter.com/api/v3/runGetMethod",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: initialized.collection, method: "royalty_params", stack: [] }),
      },
      headers,
    );
    const collectionRead = await read(
      deps,
      "https://toncenter.com/api/v3/runGetMethod",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: initialized.collection, method: "get_collection_data", stack: [] }),
      },
      headers,
    );
    if (!backRead.ok || !royaltyRead.ok || !collectionRead.ok) readFailed = true;
    const backStack = backRead.ok ? methodStack(backRead.json) : null;
    pointsBack = backStack ? parseNftAddressByIndex(backStack, item) : null;
    const royaltyStack = royaltyRead.ok ? methodStack(royaltyRead.json) : null;
    royalty = royaltyStack ? parseRoyaltyParams(royaltyStack) : null;
    const collectionStack = collectionRead.ok ? methodStack(collectionRead.json) : null;
    collectionName = collectionStack ? parseCollectionContentName(collectionStack) : null;
  }
  return buildGiftCheck({
    item,
    at,
    indexer: indexerParsed?.row ?? null,
    chain,
    pointsBack,
    royalty,
    collectionName,
    readFailed,
  });
}

export async function handleTonGiftCheck(request: Request, deps: GiftDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const check = validateTonAddress(new URL(request.url).searchParams.get("address"));
  if (!check.ok || check.address.length !== 48) return json({ error: "Paste a full TON item address." }, 400);
  const now = deps.now ?? Date.now();
  const hit = cache.get(check.address);
  if (hit && now - hit.at < 120000) return json(hit.body);
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "tongift:global", limit: 120, windowMs: 60000 },
    { key: `tongift:${ip}`, limit: 10, windowMs: 60000 },
    ...toncenterBudgetOps("read", TONCENTER_COST.giftCheck, process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const body = await fetchGiftCheck(check.address, { ...deps, now });
  if (!body) return json({ error: "Gift Check is unavailable right now. Nothing was proven." }, 502);
  if (!body.upstreamIncomplete) {
    cache.set(check.address, { at: now, body });
    if (cache.size > 1000) cache.delete(cache.keys().next().value!);
  }
  return json(body);
}
