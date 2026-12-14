// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Read-only wallet gift inventory: one bounded Toncenter items page plus at
 * most one batch sale-contract read for that page. The pasted wallet arrives
 * in a POST body and is never cached, stored, or logged. No signing,
 * transfers, listing, buying, or tracking.
 *
 * Last sold stays unknown: Toncenter /nft/sales is keyed by sale contract
 * (and is_complete also covers cancellations), while /actions is filtered
 * by one account. There is no bounded batch exact-item completed-sale read,
 * and a transfer is not a sale.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { parseGiftListing } from "@/lib/vela/ton-gift-check";
import { handleTonGiftCheck } from "@/lib/vela/ton-gift-check.server";
import { parseTonNfts, type TonNfts } from "@/lib/vela/ton-nfts";
import { tonAddressIdentity } from "@/lib/vela/ton-parse";

export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };
export const TON_NFT_PAGE = 24;
const MAX_OFFSET = 2400;
type Body = { check?: unknown; address?: unknown; offset?: unknown };

async function readJson(deps: Deps, url: string, key?: string): Promise<unknown | null> {
  if (!url.startsWith("https://toncenter.com/")) return null;
  try {
    const r = await (deps.fetch ?? fetch)(url, {
      headers: { accept: "application/json", ...(key ? { "X-API-Key": key } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok || !r.body) return null; // 429/403 included: no retry
    const reader = r.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1_048_576) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown;
  } catch { return null; }
}

async function readBody(request: Request): Promise<Body | null> {
  if (Number(request.headers.get("content-length") ?? 0) > 512 || !request.body) return null;
  try {
    const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 512) { await reader.cancel(); return null; } chunks.push(value); }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as Body;
  } catch { return null; }
}

export async function handleTonNfts(request: Request, deps: Deps = {}, parsed?: Body | null) {
  const json = (b: unknown, s = 200) => Response.json(b, { status: s, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  if (request.method !== "POST") return json({ error: "Paste a full TON wallet address." }, 400);
  const body = parsed ?? await readBody(request);
  if (body?.check !== "wallet" || typeof body.address !== "string") return json({ error: "Paste a full TON wallet address." }, 400);
  const offset = body.offset === undefined ? 0 : body.offset;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET || offset % TON_NFT_PAGE !== 0) {
    return json({ error: "That page is not available." }, 400);
  }
  const check = validateTonAddress(body.address);
  if (!check.ok || check.address.length !== 48) return json({ error: "Paste a full TON wallet address." }, 400);
  const now = deps.now ?? Date.now(), ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: "tonnfts:global", limit: 120, windowMs: 60000 },
    { key: `tonnfts:${ip}`, limit: 10, windowMs: 60000 },
    ...toncenterBudgetOps("read", TONCENTER_COST.nfts, process.env, ip),
  ]);
  if (!rate.ok) return json({ error: "Busy. Try again in a minute." }, 429);
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim() || undefined;
  const data = await readJson(deps,
    `https://toncenter.com/api/v3/nft/items?owner_address=${encodeURIComponent(check.address)}&include_on_sale=true&limit=${TON_NFT_PAGE}&offset=${offset}`, key);
  const items = data ? parseTonNfts(data, check.address, TON_NFT_PAGE) : null;
  if (!items) return json({ error: "Gifts are unavailable right now. They are still in the wallet." }, 502);
  const rawRows = Array.isArray((data as { nft_items?: unknown }).nft_items) ? (data as { nft_items: unknown[] }).nft_items.length : 0;

  // One batch read for every fixed-price sale contract on this page only.
  // parseGiftListing refuses auctions, completed/cancelled rows, duplicates,
  // jetton-priced rows and mismatches; the parser already pinned the item's
  // current owner to that contract and real_owner to this wallet.
  const contracts = [...new Set(items.flatMap((n) => n.saleContract && !n.scam && !n.nsfw ? [n.saleContract] : []))].slice(0, TON_NFT_PAGE);
  if (contracts.length) {
    const query = contracts.map((a) => `address=${encodeURIComponent(a)}`).join("&");
    const sales = await readJson(deps, `https://toncenter.com/api/v3/nft/sales?${query}&limit=128&offset=0`, key);
    const saleRows = sales && Array.isArray((sales as { nft_sales?: unknown }).nft_sales) ? (sales as { nft_sales: unknown[] }).nft_sales.length : 128;
    if (sales && saleRows < 128) {
      for (const item of items) {
        if (!item.saleContract || item.scam || item.nsfw) continue;
        const listing = parseGiftListing(sales, item.address, item.saleContract);
        if (listing && tonAddressIdentity(listing.seller) === tonAddressIdentity(check.address)) item.listedGram = listing.priceGram;
      }
    }
  }
  for (const item of items) item.saleContract = null; // server-only binding, not UI data
  const out: TonNfts = {
    owner: check.address, items, offset,
    nextOffset: rawRows >= TON_NFT_PAGE && offset + TON_NFT_PAGE <= MAX_OFFSET ? offset + TON_NFT_PAGE : null,
    truncated: rawRows >= TON_NFT_PAGE,
    at: now,
  };
  return json(out);
}

/** One POST route, two read-only checks. Addresses never ride in a query. */
export async function handleTonNftsPost(request: Request, deps: Deps = {}) {
  if (!isFirstPartyBrowserRequest(request)) return Response.json({ error: "This endpoint is only for the SolPortal app." }, { status: 403, headers: { "cache-control": "no-store" } });
  const parsed = await readBody(request.clone());
  return parsed?.check === "wallet" ? handleTonNfts(request, deps, parsed) : handleTonGiftCheck(request, deps);
}
