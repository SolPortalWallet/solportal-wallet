// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test"; import assert from "node:assert/strict";
import { Address } from "@ton/core";
import { cleanNftText, parseTonNfts, safeNftImage } from "./ton-nfts.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
const addr = (n: number) => new Address(0, Buffer.alloc(32, n)).toString();
const O = addr(1), A = addr(2), B = addr(3), C = addr(4);
describe("TON NFTs", () => {
  it("owner-pinned, spam last with no art or links", () => {
    const x = parseTonNfts({ nft_items: [
      { address: B, owner_address: O, index: "2", collection_address: C },
      { address: A, owner_address: O, index: "1", collection_address: C },
      { address: addr(9), owner_address: addr(8) },
    ], metadata: {
      [tonAddressIdentity(A)!]: { token_info: [{ type: "nft_items", name: "Real #1", image: "https://cdn.example.org/a.png" }] },
      [tonAddressIdentity(B)!]: { token_info: [{ type: "nft_items", name: "CLAIM https://evil.xyz @scammer", image: "https://cdn.example.org/b.png", is_scam: true }] },
      [tonAddressIdentity(C)!]: { token_info: [{ type: "nft_collections", name: "Collection" }] },
    } }, O)!;
    assert.equal(x.length, 2); assert.equal(x[0].name, "Real #1"); assert.equal(x[0].collectionName, "Collection");
    assert.equal(x[1].scam, true); assert.equal(x[1].image, null); assert.ok(!/evil|scammer/.test(x[1].name ?? ""));
  });
  it("image guard", () => {
    assert.equal(safeNftImage("http://x.org/a.png"), null);
    assert.equal(safeNftImage("https://u:p@x.org/a.png"), null);
    assert.equal(safeNftImage("https://x.org/a.svg"), null);
    assert.equal(safeNftImage("data:image/png;base64,AA"), null);
    assert.ok(safeNftImage("https://x.org/a.webp"));
    assert.equal(cleanNftText("go to free-ton.com now", 64), "go to now");
  });
});

import { beforeEach } from "node:test";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { handleTonNfts, handleTonNftsPost, TON_NFT_PAGE } from "./ton-nfts.server.ts";

describe("wallet gift inventory", () => {
  beforeEach(() => { resetRateStoreCache(); setRateStore(new MemoryRateStore()); });
  const SALE = addr(8), LISTED = addr(7);
  const walletReq = (offset = 0, ip = "203.0.113.20") => new Request("https://app.solportalwallet.com/api/ton-nfts", {
    method: "POST", headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": ip, "content-type": "application/json" },
    body: JSON.stringify({ check: "wallet", address: O, offset }),
  });
  const page = (extra: unknown[] = []) => ({ nft_items: [
    { address: LISTED, owner_address: SALE, real_owner: O, sale_contract_address: SALE, on_sale: true, collection_address: C },
    { address: A, owner_address: O, collection_address: C },
    // Loose listed rows must drop: wrong seller, and owner not the named contract.
    { address: addr(11), owner_address: SALE, real_owner: addr(12), sale_contract_address: SALE, on_sale: true },
    { address: addr(13), owner_address: addr(14), real_owner: O, sale_contract_address: SALE, on_sale: true },
    ...extra,
  ], metadata: {
    [tonAddressIdentity(LISTED)!]: { token_info: [{ type: "nft_items", name: "Lol Pop #1", image: "https://cdn.example.org/l.png", extra: { attributes: [{ trait_type: "Model", value: "Sweet" }] } }] },
    [tonAddressIdentity(A)!]: { token_info: [{ type: "nft_items", name: "Held" }] },
  } });

  it("one items page plus one batch sale read; exact ask only, last sold unknown", async () => {
    const calls: string[] = [];
    const f = (async (url: string | URL) => {
      const u = String(url); calls.push(u);
      if (u.includes("/nft/items")) return Response.json(page());
      return Response.json({ nft_sales: [{ type: "getgems_sale", address: SALE, nft_address: LISTED, nft_owner_address: O, details: { is_complete: false, full_price: "9200000000" } }] });
    }) as typeof fetch;
    const res = await handleTonNfts(walletReq(), { fetch: f, env: {}, now: 1 });
    assert.equal(res.status, 200);
    const body = await res.json() as { items: { name: string | null; listedGram: string | null; lastSoldGram: string | null; traits: unknown[] }[]; nextOffset: number | null };
    assert.equal(body.items.length, 2);
    assert.equal(body.items.find((n) => n.name === "Lol Pop #1")?.listedGram, "9.2");
    assert.equal(body.items.find((n) => n.name === "Held")?.listedGram, null);
    assert.ok(body.items.every((n) => n.lastSoldGram === null));
    assert.equal(body.items.find((n) => n.name === "Lol Pop #1")?.traits.length, 1);
    assert.equal(body.nextOffset, null);
    assert.equal(calls.length, 2);
    assert.match(calls[0]!, /include_on_sale=true&limit=24&offset=0/);
    assert.match(calls[1]!, /\/nft\/sales\?address=/);
  });

  it("completed, auction, duplicate and wrong-seller sales never price a card", async () => {
    for (const [i, sales] of [
      [{ type: "getgems_sale", address: SALE, nft_address: LISTED, nft_owner_address: O, details: { is_complete: true, full_price: "9200000000" } }],
      [{ type: "getgems_auction", address: SALE, nft_address: LISTED, nft_owner_address: O, details: { is_complete: false, full_price: "9200000000" } }],
      [{ type: "getgems_sale", address: SALE, nft_address: LISTED, nft_owner_address: addr(12), details: { is_complete: false, full_price: "9200000000" } }],
      [
        { type: "getgems_sale", address: SALE, nft_address: LISTED, nft_owner_address: O, details: { is_complete: false, full_price: "9200000000" } },
        { type: "getgems_sale", address: SALE, nft_address: LISTED, nft_owner_address: O, details: { is_complete: false, full_price: "1000000000" } },
      ],
    ].entries()) {
      const f = (async (url: string | URL) => String(url).includes("/nft/items") ? Response.json(page()) : Response.json({ nft_sales: sales })) as typeof fetch;
      const body = await (await handleTonNfts(walletReq(0, `203.0.113.${30 + i}`), { fetch: f, env: {}, now: 2 })).json() as { items: { listedGram: string | null }[] };
      assert.ok(body.items.every((n) => n.listedGram === null), `case ${i}`);
    }
  });

  it("bounded pages, no query address, no retry on upstream refusal", async () => {
    let calls = 0;
    const full = (async () => { calls++; return Response.json({ nft_items: Array.from({ length: TON_NFT_PAGE }, (_, i) => ({ address: addr(30 + i), owner_address: O })), metadata: {} }); }) as typeof fetch;
    const body = await (await handleTonNfts(walletReq(), { fetch: full, env: {}, now: 3 })).json() as { items: unknown[]; nextOffset: number | null };
    assert.equal(body.items.length, TON_NFT_PAGE); assert.equal(body.nextOffset, TON_NFT_PAGE); assert.equal(calls, 1);
    assert.equal((await handleTonNfts(walletReq(1), { fetch: full, env: {}, now: 3 })).status, 400);
    assert.equal((await handleTonNfts(walletReq(2424), { fetch: full, env: {}, now: 3 })).status, 400);
    const get = new Request(`https://app.solportalwallet.com/api/ton-nfts?address=${O}`, { headers: { "sec-fetch-site": "same-origin" } });
    assert.equal((await handleTonNfts(get, { fetch: full, env: {}, now: 3 })).status, 400);
    let refused = 0;
    const no = (async () => { refused++; return new Response("{}", { status: 429 }); }) as typeof fetch;
    assert.equal((await handleTonNfts(walletReq(0, "203.0.113.44"), { fetch: no, env: {}, now: 4 })).status, 502);
    assert.equal(refused, 1);
  });

  it("batches many sale contracts, discards a truncated sale page, and dispatches POST checks", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ address: addr(60 + i), owner_address: addr(90 + i), real_owner: O, sale_contract_address: addr(90 + i), on_sale: true }));
    let saleUrl = "";
    const f = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes("/nft/items")) return Response.json({ nft_items: rows, metadata: {} });
      saleUrl = u;
      return Response.json({ nft_sales: rows.map((r, i) => ({ type: "getgems_sale", address: r.sale_contract_address, nft_address: r.address, nft_owner_address: O, details: { is_complete: false, full_price: String((i + 1) * 1_000_000_000) } })) });
    }) as typeof fetch;
    const body = await (await handleTonNftsPost(walletReq(0, "203.0.113.50"), { fetch: f, env: {}, now: 5 })).json() as { items: { listedGram: string | null; saleContract: string | null }[] };
    assert.equal(body.items.filter((n) => n.listedGram).length, 12);
    assert.ok(body.items.every((n) => n.saleContract === null));
    assert.equal((saleUrl.match(/address=/g) ?? []).length, 12);
    assert.match(saleUrl, /limit=128&offset=0/);
    const truncated = (async (url: string | URL) => String(url).includes("/nft/items")
      ? Response.json({ nft_items: rows, metadata: {} })
      : Response.json({ nft_sales: Array.from({ length: 128 }, () => ({})) })) as typeof fetch;
    const cut = await (await handleTonNfts(walletReq(0, "203.0.113.51"), { fetch: truncated, env: {}, now: 6 })).json() as { items: { listedGram: string | null }[] };
    assert.ok(cut.items.every((n) => n.listedGram === null));
    const bad = new Request("https://app.solportalwallet.com/api/ton-nfts", { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: "{" });
    assert.equal((await handleTonNftsPost(bad, { fetch: f, env: {} })).status, 400);
    const cross = new Request("https://app.solportalwallet.com/api/ton-nfts", { method: "POST", headers: { "sec-fetch-site": "cross-site" }, body: JSON.stringify({ check: "wallet", address: O }) });
    assert.equal((await handleTonNftsPost(cross, { fetch: f, env: {} })).status, 403);
  });
});
