// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Read-only Gift Check. One item address in, a plain-English report out.
 * Toncenter only, sequential, no retries, no metadata URL fetches, no logs.
 * Pasted item arrives in a POST body, is never cached, stored, or logged.
 */
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import {
  buildGiftCheck,
  parseCollectionContentName,
  parseFullContent,
  parseGetNftData,
  parseGiftListing,
  parseIndexerItem,
  parseNftAddressByIndex,
  parseRoyaltyParams,
  type GiftCheck,
  type GiftListing,
  type ParsedContent,
  type Royalty,
  type StackEntry,
} from "@/lib/vela/ton-gift-check";

export type GiftDeps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; timeoutMs?: number };
type Read = { ok: true; json: unknown } | { ok: false };

async function read(deps: GiftDeps, url: string, init: RequestInit, headers: Record<string, string>): Promise<Read> {
  if (!url.startsWith("https://toncenter.com/")) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 4000);
  try {
    const response = await (deps.fetch ?? fetch)(url, {
      ...init,
      headers: { accept: "application/json", ...headers, ...init.headers },
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok || !response.body) return { ok: false };
    // Stream with a hard cap: one item row or one get-method cell.
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 262144) { await reader.cancel(); return { ok: false }; } chunks.push(value); }
    const raw = new TextDecoder().decode(Buffer.concat(chunks));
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
  let fullContent: ParsedContent | null = null;
  let listing: GiftListing | null = null;
  let readFailed = !indexerRead.ok || !chainRead.ok || (indexerRead.ok && !indexerParsed);
  if (initialized?.collection) {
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
    if (!backRead.ok) readFailed = true;
    const backStack = backRead.ok ? methodStack(backRead.json) : null;
    pointsBack = backStack ? parseNftAddressByIndex(backStack, item) : null;
    if (pointsBack === true) {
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
      if (!royaltyRead.ok || !collectionRead.ok) readFailed = true;
      const royaltyStack = royaltyRead.ok ? methodStack(royaltyRead.json) : null;
      royalty = royaltyStack ? parseRoyaltyParams(royaltyStack) : null;
      const collectionStack = collectionRead.ok ? methodStack(collectionRead.json) : null;
      collectionName = collectionStack ? parseCollectionContentName(collectionStack) : null;
      // Complete unreadable/incomplete on-chain content through the proven
      // collection only. An off-chain link stays unfetched, so composing a
      // longer link would prove nothing and is not worth a Toncenter call.
      const individual = initialized.content;
      if (initialized.contentCell && (individual.kind === "unreadable" || (individual.kind === "on-chain" && (!individual.name || !individual.image)))) {
        const fullRead = await read(
          deps,
          "https://toncenter.com/api/v3/runGetMethod",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              address: initialized.collection,
              method: "get_nft_content",
              stack: [{ type: "num", value: index }, { type: "cell", value: initialized.contentCell }],
            }),
          },
          headers,
        );
        if (!fullRead.ok) readFailed = true;
        const fullStack = fullRead.ok ? methodStack(fullRead.json) : null;
        fullContent = fullStack ? parseFullContent(fullStack) : null;
      }
      // One exact sale contract, only when the indexer names one for this
      // item. Auctions are never fetched or priced here.
      const saleContract = indexerParsed?.row?.saleContract ?? null;
      if (saleContract && !indexerParsed?.row?.scam) {
        const saleRead = await read(
          deps,
          `https://toncenter.com/api/v3/nft/sales?address=${encodeURIComponent(saleContract)}&limit=1&offset=0`,
          { method: "GET" },
          headers,
        );
        if (!saleRead.ok) readFailed = true;
        listing = saleRead.ok ? parseGiftListing(saleRead.json, item, saleContract) : null;
      }
    }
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
    fullContent,
    listing,
  });
}

export async function handleTonGiftCheck(request: Request, deps: GiftDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  if (request.method !== "POST") return json({ error: "Paste a full TON item address." }, 400);
  const read = await readBoundedBody(request, 512);
  const parsed = read.ok ? (() => { try { return JSON.parse(read.text) as { check?: unknown; address?: unknown }; } catch { return null; } })() : null;
  if (parsed?.check !== "item" || typeof parsed.address !== "string") return json({ error: "Paste a full TON item address." }, 400);
  const check = validateTonAddress(parsed.address);
  if (!check.ok || check.address.length !== 48) return json({ error: "Paste a full TON item address." }, 400);
  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "tongift:global", limit: 120, windowMs: 60000 },
    { key: `tongift:${ip}`, limit: 10, windowMs: 60000 },
    ...toncenterBudgetOps("read", TONCENTER_COST.giftCheck, process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const body = await fetchGiftCheck(check.address, { ...deps, now });
  if (!body) return json({ error: "Gift Check is unavailable right now. Nothing was proven." }, 502);
  return json(body);
}
