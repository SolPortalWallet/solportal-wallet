// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Gift Check: proven TEP-62 facts, unknowns stay unknown. Self-built mocks of documented shapes only; no network, no live Toncenter proof. */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Address, Cell, Dictionary, beginCell } from "@ton/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { TONCENTER_COST } from "../upstream-budget.server.ts";
import {
  OFFICIAL_TELEGRAM_GIFT_COLLECTIONS,
  buildGiftCheck,
  matchOfficialCollection,
  parseContentCell,
  parseCollectionContentName,
  parseFullContent,
  parseGetNftData,
  parseGiftListing,
  parseIndexerItem,
  parseNftAddressByIndex,
  parseRoyaltyParams,
  type StackEntry,
} from "./ton-gift-check.ts";
import { fetchGiftCheck, handleTonGiftCheck } from "./ton-gift-check.server.ts";
import { handleTonNfts } from "./ton-nfts.server.ts";

const addr = (n: number) => new Address(0, Buffer.alloc(32, n));
const friendly = (n: number) => addr(n).toString({ bounceable: true, testOnly: false });
const ITEM = friendly(2);
const COLLECTION = friendly(3);
const OWNER = friendly(4);
const OTHER = friendly(5);
const text = (lines: string[]) => lines.join("\n");

function num(value: string): StackEntry {
  return { type: "num", value };
}
function sliceOf(cell: Cell): StackEntry {
  return { type: "slice", value: cell.toBoc().toString("base64") };
}
function cellOf(cell: Cell): StackEntry {
  return { type: "cell", value: cell.toBoc().toString("base64") };
}
function addressCell(n: number) {
  return beginCell().storeAddress(addr(n)).endCell();
}
function textCell(value: string) {
  return beginCell().storeUint(0, 8).storeStringTail(value).endCell();
}
function contentKey(name: string) {
  return Buffer.from(sha256(new TextEncoder().encode(name)));
}
function onChainContent(name: string, image = "https://cdn.example.org/a.png") {
  const dict = Dictionary.empty(Dictionary.Keys.Buffer(32), Dictionary.Values.Cell());
  dict.set(contentKey("name"), textCell(name));
  dict.set(contentKey("description"), textCell("a small gift"));
  dict.set(contentKey("image"), textCell(image));
  return beginCell().storeUint(0, 8).storeDict(dict).endCell();
}
function nftStack(content: Cell, owner = 4, collection = 3, index = "0x7"): StackEntry[] {
  return [num("-0x1"), num(index), sliceOf(addressCell(collection)), sliceOf(addressCell(owner)), cellOf(content)];
}

describe("TON Gift Check proofs", () => {
  it("pins no official collections", () => {
    assert.deepEqual([...OFFICIAL_TELEGRAM_GIFT_COLLECTIONS], []);
    assert.equal(matchOfficialCollection(COLLECTION, OFFICIAL_TELEGRAM_GIFT_COLLECTIONS), "unpinned");
    assert.equal(matchOfficialCollection(COLLECTION, [COLLECTION]), "yes");
    assert.equal(matchOfficialCollection(OTHER, [COLLECTION]), "no");
    assert.equal(matchOfficialCollection(null, [COLLECTION]), "no");
    assert.equal(TONCENTER_COST.giftCheck, 7);
  });

  it("proves an item only when the collection points back, and keeps sale and official unknown", () => {
    const chain = parseGetNftData(nftStack(onChainContent("Plush")));
    assert.equal(chain?.status, "initialized");
    if (chain?.status !== "initialized") return;
    assert.equal(chain.index, "7");
    assert.equal(chain.content.name, "Plush");
    assert.equal(chain.content.kind, "on-chain");
    assert.equal(parseNftAddressByIndex([sliceOf(addressCell(2))], ITEM), true);
    assert.equal(parseNftAddressByIndex([sliceOf(addressCell(9))], ITEM), false);
    const report = buildGiftCheck({
      item: ITEM,
      at: 1,
      indexer: null,
      chain,
      pointsBack: true,
      royalty: { numerator: "5", denominator: "100", destination: OWNER },
      collectionName: "Gifts",
      readFailed: false,
    });
    assert.equal(report.readOnly, true);
    assert.equal(report.provenNft, true);
    assert.equal(report.provenIndex, "7");
    assert.equal(report.provenCollection, COLLECTION);
    assert.equal(report.provenOwner, OWNER);
    assert.equal(report.listing, null);
    assert.equal(report.official, "unpinned");
    assert.match(text(report.lines), /collection confirmed this exact item, #7/);
    assert.match(text(report.lines), /5\/100/);
    assert.match(text(report.lines), /not a price/);
    assert.match(text(report.lines), /Price unknown/);
    assert.match(text(report.lines), /No official collection list is pinned/);
    assert.match(text(report.lines), /scam collection can point back.*membership in that collection only/);
    assert.match(text(report.lines), /not cached/);
    assert.doesNotMatch(text(report.lines), /cached for about two minutes/);
    assert.match(text(report.lines), /No floor, rarity, value, or profit is claimed/);
  });

  it("does not treat a name, a fake collection, or a wrong index as official or proven", () => {
    const chain = parseGetNftData(nftStack(onChainContent("Telegram Official Gift")));
    const wrong = buildGiftCheck({
      item: ITEM, at: 1, indexer: null, chain, pointsBack: false, royalty: null, collectionName: null, readFailed: false,
    });
    assert.equal(wrong.provenNft, false);
    assert.equal(wrong.claimedCollection, COLLECTION);
    assert.equal(wrong.provenCollection, null);
    assert.equal(wrong.official, "unpinned");
    assert.equal(wrong.nameLooksOfficial, true);
    assert.match(text(wrong.lines), /did not return this item/);
    assert.match(text(wrong.lines), /does not identify an official gift/);
    assert.doesNotMatch(text(wrong.lines), /This collection is on the pinned/);

    const indexer = parseIndexerItem({
      nft_items: [{ address: ITEM, owner_address: OWNER, index: "1", collection_address: OTHER, on_sale: true, price: "999000000000", seller: OTHER }],
      metadata: {},
    }, ITEM);
    const disagreed = buildGiftCheck({
      item: ITEM, at: 1, indexer: indexer?.row ?? null, chain, pointsBack: true, royalty: null, collectionName: null, readFailed: false,
    });
    assert.match(text(disagreed.lines), /disagree on the item index/);
    assert.match(text(disagreed.lines), /no exact open GetGems fixed-price listing was proven/);
    assert.doesNotMatch(JSON.stringify(disagreed), /999000000000/);
    assert.equal(disagreed.indexerOnSale, true);
    assert.equal(disagreed.listing, null);
  });

  it("hides hostile metadata, anycast, bad royalties, and off-chain links", () => {
    const off = beginCell().storeUint(1, 8).storeStringTail("https://evil.example/steal.json").endCell();
    const offChain = parseGetNftData(nftStack(off));
    assert.equal(offChain?.status, "initialized");
    if (offChain?.status !== "initialized") return;
    assert.equal(offChain.content.kind, "off-chain-unfetched");
    const hidden = buildGiftCheck({
      item: ITEM, at: 1, indexer: null, chain: offChain, pointsBack: true, royalty: null, collectionName: null, readFailed: false,
    });
    assert.doesNotMatch(JSON.stringify(hidden), /evil\.example|steal/);
    assert.match(text(hidden.lines), /does not fetch that link/);

    const junk = beginCell().storeUint(0x123456, 24).endCell();
    assert.equal(parseContentCell(junk).kind, "unreadable");
    const svg = parseGetNftData(nftStack(onChainContent("Pepe", "https://cdn.example.org/a.svg")));
    assert.equal(svg?.status, "initialized");
    if (svg?.status === "initialized") assert.equal(svg.content.image, null);

    const bidi = parseIndexerItem({
      nft_items: [{ address: ITEM, owner_address: OTHER, collection_address: COLLECTION }],
      metadata: { [Address.parse(ITEM).toRawString()]: { token_info: [{ type: "nft_items", name: "CLAIM https://evil.xyz \u202ehidden @scammer", is_scam: true, image: "https://cdn.example.org/b.png" }] } },
    }, ITEM);
    assert.equal(bidi?.row?.scam, true);
    assert.equal(bidi?.row?.image, null);
    assert.equal(bidi?.row?.name, "CLAIM hidden");
    assert.doesNotMatch(bidi?.row?.name ?? "", /evil|scammer|http|\u202e/);

    const anycast = beginCell().storeUint(2, 2).storeBit(1).storeUint(1, 5).storeBit(1).storeInt(0, 8).storeBuffer(Buffer.alloc(32, 9)).endCell();
    const poisoned = nftStack(onChainContent("X"));
    poisoned[3] = sliceOf(anycast);
    assert.equal(parseGetNftData(poisoned), null);
    assert.equal(parseRoyaltyParams([num("0x" + "f".repeat(80)), num("0x1"), sliceOf(addressCell(4))]), null);
    assert.equal(parseRoyaltyParams([num("0x2"), num("0x1"), sliceOf(addressCell(4))]), null);
    assert.equal(parseRoyaltyParams([num("0x1"), num("0x0"), sliceOf(addressCell(4))]), null);
    assert.equal(parseGetNftData([num("0"), num("0x1"), sliceOf(addressCell(3)), sliceOf(addressCell(4)), cellOf(onChainContent("Z"))])?.status, "not-initialized");
  });

  it("does not prove an owner when the indexer and the contract disagree", () => {
    const chain = parseGetNftData(nftStack(onChainContent("Same")));
    const indexer = parseIndexerItem({
      nft_items: [{ address: ITEM, owner_address: OTHER, index: "7", collection_address: COLLECTION, on_sale: false }],
      metadata: {},
    }, ITEM);
    const report = buildGiftCheck({
      item: ITEM, at: 1, indexer: indexer?.row ?? null, chain, pointsBack: null, royalty: null, collectionName: null, readFailed: true,
    });
    assert.equal(report.provenNft, false);
    assert.equal(report.provenOwner, null);
    assert.equal(report.ownerDisagreement, true);
    assert.equal(report.upstreamIncomplete, true);
    assert.match(text(report.lines), /disagree/);
    assert.match(text(report.lines), /timed out, was rate-limited, or could not be read/);
    assert.match(text(report.lines), /not cached/);
    assert.doesNotMatch(text(report.lines), /cached for about two minutes/);
  });

  it("gates owner, royalty and collection name on the back-pointer; uint256, collection-less and fragments stay honest", () => {
    const chain = parseGetNftData(nftStack(onChainContent("Plush")));
    for (const pointsBack of [false, null] as const) {
      const r = buildGiftCheck({ item: ITEM, at: 1, indexer: null, chain, pointsBack, royalty: { numerator: "5", denominator: "100", destination: OWNER }, collectionName: "Gifts", readFailed: false });
      assert.equal(r.provenOwner, null); assert.equal(r.claimedOwner, OWNER); assert.equal(r.royalty, null);
      assert.match(text(r.lines), /membership was not confirmed, so that owner is not proven/);
      assert.doesNotMatch(text(r.lines), /5\/100|Collection content name/);
    }
    const big = (1n << 255n) + 7n;
    const bigChain = parseGetNftData(nftStack(onChainContent("Big"), 4, 3, `0x${big.toString(16)}`));
    assert.equal(bigChain?.status === "initialized" ? bigChain.index : null, big.toString());
    assert.equal(parseGetNftData(nftStack(onChainContent("Big"), 4, 3, `0x${(1n << 256n).toString(16)}`)), null);
    const none = beginCell().storeUint(0, 2).endCell();
    const looseStack = nftStack(beginCell().storeStringTail("7.json").endCell()); looseStack[2] = sliceOf(none);
    const loose = parseGetNftData(looseStack);
    assert.equal(loose?.status === "initialized" ? loose.collection : "x", null);
    const looseReport = buildGiftCheck({ item: ITEM, at: 1, indexer: null, chain: loose, pointsBack: true, royalty: null, collectionName: null, readFailed: false });
    assert.equal(looseReport.provenNft, false); assert.equal(looseReport.provenOwner, null);
    assert.match(text(looseReport.lines), /collection-less/);
    assert.match(text(looseReport.lines), /path or fragment/);
    const trailing = nftStack(onChainContent("X")); trailing[2] = sliceOf(beginCell().storeUint(0, 2).storeBit(1).endCell());
    assert.equal(parseGetNftData(trailing), null);
    // Documented raw indexer rows, collection NSFW hides art.
    const raw = parseIndexerItem({ nft_items: [{ address: Address.parse(ITEM).toRawString(), owner_address: Address.parse(OWNER).toRawString(), collection_address: Address.parse(COLLECTION).toRawString(), index: big.toString() }],
      metadata: { [Address.parse(COLLECTION).toRawString()]: { token_info: [{ type: "nft_collections", is_nsfw: true }] } } }, ITEM);
    assert.equal(raw?.row?.index, big.toString()); assert.equal(raw?.row?.nsfw, true); assert.equal(raw?.row?.image, null);
    const hidden = buildGiftCheck({ item: ITEM, at: 1, indexer: raw?.row ?? null, chain, pointsBack: true, royalty: null, collectionName: null, readFailed: false });
    assert.match(text(hidden.lines), /Art is hidden/); assert.doesNotMatch(text(hidden.lines), /No usable on-chain picture/);
    assert.equal(parseRoyaltyParams([num("0x1"), num(`0x${(10n**13n).toString(16)}`), sliceOf(addressCell(4))]), null);
    assert.equal(parseCollectionContentName([num("0x1"), { type: "num", value: onChainContent("G").toBoc().toString("base64") }, sliceOf(addressCell(4))]), null);
  });

  it("prices only one exact open GetGems fixed listing held by the sale contract", () => {
    const SALE = friendly(8);
    const saleRow = (patch: Record<string, unknown> = {}, details: Record<string, unknown> = {}) => ({
      nft_sales: [{
        type: "getgems_sale", address: SALE, nft_address: ITEM, nft_owner_address: OWNER,
        details: { is_complete: false, full_price: "9200000000", ...details }, ...patch,
      }],
    });
    const listing = parseGiftListing(saleRow(), ITEM, SALE);
    assert.equal(listing?.priceGram, "9.2");
    assert.equal(listing?.priceNano, "9200000000");
    assert.equal(listing?.source, "GetGems via Toncenter");
    // Auction, telemint, completed, wrong item/contract, duplicates, bad units.
    assert.equal(parseGiftListing(saleRow({ type: "getgems_auction" }), ITEM, SALE), null);
    assert.equal(parseGiftListing(saleRow({ type: "telemint" }), ITEM, SALE), null);
    assert.equal(parseGiftListing(saleRow({}, { is_complete: true }), ITEM, SALE), null);
    assert.equal(parseGiftListing(saleRow({}, { jetton_address: ITEM }), ITEM, SALE), null); // never guess a jetton price is GRAM
    assert.equal(parseGiftListing(saleRow({ nft_address: OTHER }), ITEM, SALE), null);
    assert.equal(parseGiftListing(saleRow(), ITEM, OTHER), null);
    assert.equal(parseGiftListing({ nft_sales: [...saleRow().nft_sales, ...saleRow().nft_sales] }, ITEM, SALE), null);
    for (const price of ["0", "-1", "9.2", "1e9", "", " 9200000000", "99999999999999999999", 9200000000])
      assert.equal(parseGiftListing(saleRow({}, { full_price: price }), ITEM, SALE), null, String(price));
    assert.equal(parseGiftListing(saleRow({ nft_owner_address: "not-an-address" }), ITEM, SALE), null);

    const indexer = parseIndexerItem({
      nft_items: [{ address: ITEM, owner_address: SALE, real_owner: OWNER, sale_contract_address: SALE, index: "7", collection_address: COLLECTION, on_sale: true }],
      metadata: { [Address.parse(ITEM).toRawString()]: { token_info: [{ type: "nft_items", name: "Lol Pop #1", image: "https://nft.example.org/g.webp",
        extra: { _image_big: "https://proxy.example.org/big", attributes: [
          { trait_type: "Model", value: "Sweet Yogurt" }, { trait_type: "Backdrop", value: "Sky Blue https://evil.xyz" },
          { trait_type: "", value: "x" }, "junk",
        ] } }] },
        [Address.parse(COLLECTION).toRawString()]: { token_info: [{ type: "nft_collections", name: "Lol Pops" }] } },
    }, ITEM)?.row ?? null;
    assert.equal(indexer?.image, "https://proxy.example.org/big");
    assert.deepEqual(indexer?.traits, [{ type: "Model", value: "Sweet Yogurt" }, { type: "Backdrop", value: "Sky Blue" }]);
    const held = parseGetNftData(nftStack(onChainContent("Lol Pop #1"), 8));
    const report = buildGiftCheck({ item: ITEM, at: 1, indexer, chain: held, pointsBack: true, royalty: null, collectionName: null, readFailed: false, listing });
    assert.equal(report.listing?.priceGram, "9.2");
    assert.equal(report.indexerCollectionName, "Lol Pops");
    assert.match(text(report.lines), /Listed now: 9\.2 GRAM · GetGems via Toncenter/);
    assert.match(text(report.lines), /not what it is worth, not a floor/);
    assert.match(text(report.lines), /held by its GetGems sale contract/);
    // Stale indexer (item back in a wallet), unproven member, wrong seller,
    // and a scam flag all drop the price instead of qualifying it.
    const inWallet = parseGetNftData(nftStack(onChainContent("Lol Pop #1"), 4));
    assert.equal(buildGiftCheck({ item: ITEM, at: 1, indexer, chain: inWallet, pointsBack: true, royalty: null, collectionName: null, readFailed: false, listing }).listing, null);
    assert.equal(buildGiftCheck({ item: ITEM, at: 1, indexer, chain: held, pointsBack: false, royalty: null, collectionName: null, readFailed: false, listing }).listing, null);
    assert.equal(buildGiftCheck({ item: ITEM, at: 1, indexer: indexer && { ...indexer, realOwner: OTHER }, chain: held, pointsBack: true, royalty: null, collectionName: null, readFailed: false, listing }).listing, null);
    const scam = buildGiftCheck({ item: ITEM, at: 1, indexer: indexer && { ...indexer, scam: true }, chain: held, pointsBack: true, royalty: null, collectionName: null, readFailed: false, listing });
    assert.equal(scam.listing, null); assert.deepEqual(scam.traits, []); assert.equal(scam.indexerImage, null);
    // Auction contract is named, never priced.
    const auction = buildGiftCheck({ item: ITEM, at: 1, indexer: indexer && { ...indexer, saleContract: null, auctionContract: SALE }, chain: held, pointsBack: true, royalty: null, collectionName: null, readFailed: false });
    assert.equal(auction.listing, null); assert.match(text(auction.lines), /Auctions are not priced/);
  });

  it("completes on-chain art through the proven collection, hides huge indexes and private art", () => {
    const fragment = parseGetNftData(nftStack(beginCell().storeStringTail("7.json").endCell(), 4, 3, `0x${((1n << 255n) + 7n).toString(16)}`));
    const full = parseFullContent([cellOf(onChainContent("Full Gift"))]);
    const report = buildGiftCheck({ item: ITEM, at: 1, indexer: null, chain: fragment, pointsBack: true, royalty: null, collectionName: null, readFailed: false, fullContent: full });
    assert.equal(report.content.name, "Full Gift");
    assert.ok(report.content.image);
    assert.match(text(report.lines), /collection completed the on-chain/);
    assert.match(text(report.lines), /very long number, so it is not shown/);
    assert.doesNotMatch(text(report.lines), /get_nft_data|get_nft_address_by_index|\d{30,}/);
    assert.doesNotMatch(JSON.stringify(report), /contentCell/);
    // Unproven collection cannot complete anything.
    assert.equal(buildGiftCheck({ item: ITEM, at: 1, indexer: null, chain: fragment, pointsBack: false, royalty: null, collectionName: null, readFailed: false, fullContent: full }).content.name, null);
    assert.equal(parseFullContent([{ type: "cell", value: "a".repeat(20_000) }]), null);
    for (const art of ["https://127.0.0.1/a.png", "https://10.0.0.1/a.png", "https://[::1]/a.png", "https://localhost/a.png", "https://x.local/a.png", "https://cdn.example.org:8443/a.png"]) {
      const chain = parseGetNftData(nftStack(onChainContent("X", art)));
      assert.equal(chain?.status === "initialized" ? chain.content.image : "x", null, art);
    }
  });

  it("does not parse an oversized content cell or an oversized collection cell", () => {
    const huge = nftStack(onChainContent("Z"));
    huge[4] = { type: "cell", value: "a".repeat(20_000) };
    assert.equal(parseGetNftData(huge), null);
    assert.equal(parseCollectionContentName([num("0x1"), { type: "cell", value: "c".repeat(20_000) }, sliceOf(addressCell(4))]), null);
    assert.equal(parseRoyaltyParams([num("0x1"), num("0x2"), { type: "cell", value: "b".repeat(5000) }]), null);
  });
});

describe("Gift Check reads", () => {
  beforeEach(() => {
    resetRateStoreCache();
    setRateStore(new MemoryRateStore());
  });
  const req = (q: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.8" }) =>
    new Request(`https://app.solportalwallet.com/api/ton-nfts?${q}`, { headers });
  const giftReq = (address: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.8" }) =>
    new Request("https://app.solportalwallet.com/api/ton-nfts", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ check: "item", address }) });

  function upstream(mode: "ok" | "429" | "hang" | "bad-back") {
    const calls: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      assert.ok(u.startsWith("https://toncenter.com/"), u);
      if (mode === "hang") {
        const signal = init?.signal;
        if (!signal) throw new Error("missing abort signal");
        return await new Promise<Response>((_resolve, reject) => {
          const fail = () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        });
      }
      if (mode === "429") return new Response("{}", { status: 429 });
      if (u.includes("/nft/items")) {
        return Response.json({
          nft_items: [{ address: ITEM, owner_address: OWNER, index: "7", collection_address: COLLECTION, on_sale: false }],
          metadata: {},
        });
      }
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === "get_nft_data") return Response.json({ exit_code: 0, stack: nftStack(onChainContent("Plush")) });
      if (body.method === "get_nft_address_by_index") {
        return Response.json({ exit_code: 0, stack: [sliceOf(addressCell(mode === "bad-back" ? 9 : 2))] });
      }
      if (body.method === "royalty_params") return Response.json({ exit_code: 0, stack: [num("0x5"), num("0x64"), sliceOf(addressCell(4))] });
      if (body.method === "get_collection_data") return Response.json({ exit_code: 0, stack: [num("0x8"), cellOf(onChainContent("Gifts")), sliceOf(addressCell(4))] });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    return { calls, f };
  }

  it("reads Toncenter only, proves the round trip, and does not follow a wrong sale item", async () => {
    const { calls, f } = upstream("ok");
    const res = await handleTonGiftCheck(giftReq(ITEM), { fetch: f, env: {}, now: 10 });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json() as { provenNft: boolean; listing: unknown; official: string; readOnly: boolean };
    assert.equal(body.provenNft, true);
    assert.equal(body.listing, null);
    assert.equal(body.official, "unpinned");
    assert.equal(body.readOnly, true);
    assert.equal(calls.length, 5);
    assert.ok(calls.every((u) => u.startsWith("https://toncenter.com/")));
    const again = upstream("ok");
    const uncached = await handleTonGiftCheck(giftReq(ITEM), { fetch: again.f, env: {}, now: 11 });
    assert.equal(uncached.status, 200);
    assert.equal(again.calls.length, 5); // no report cache
    assert.equal((await handleTonGiftCheck(req(`check=item&address=${ITEM}`), { fetch: f, env: {} })).status, 400); // handler refuses non-POST; route GET is the separate wallet list
    const wrong = await fetchGiftCheck(ITEM, { fetch: upstream("bad-back").f, env: {}, now: 12 });
    assert.equal(wrong?.provenNft, false);
    assert.match(text(wrong?.lines ?? []), /did not return this item/);
  });

  it("fetches one exact sale contract and completes content, Toncenter only", async () => {
    const SALE = friendly(8);
    const calls: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url); calls.push(u);
      assert.ok(u.startsWith("https://toncenter.com/"), u);
      if (u.includes("/nft/items")) return Response.json({
        nft_items: [{ address: ITEM, owner_address: SALE, real_owner: OWNER, sale_contract_address: SALE, index: "7", collection_address: COLLECTION, on_sale: true }],
        metadata: {},
      });
      if (u.includes("/nft/sales")) {
        assert.match(u, new RegExp(`address=${SALE}`));
        return Response.json({ nft_sales: [{ type: "getgems_sale", address: SALE, nft_address: ITEM, nft_owner_address: OWNER, details: { is_complete: false, full_price: "9200000000" } }] });
      }
      const body = JSON.parse(String(init?.body)) as { method: string; stack: unknown[] };
      if (body.method === "get_nft_data") return Response.json({ exit_code: 0, stack: nftStack(beginCell().storeStringTail("7.json").endCell(), 8) });
      if (body.method === "get_nft_address_by_index") return Response.json({ exit_code: 0, stack: [sliceOf(addressCell(2))] });
      if (body.method === "royalty_params") return Response.json({ exit_code: 0, stack: [num("0x5"), num("0x64"), sliceOf(addressCell(4))] });
      if (body.method === "get_collection_data") return Response.json({ exit_code: 0, stack: [num("0x8"), cellOf(onChainContent("Gifts")), sliceOf(addressCell(4))] });
      if (body.method === "get_nft_content") {
        assert.equal(body.stack.length, 2);
        return Response.json({ exit_code: 0, stack: [cellOf(onChainContent("Full Gift"))] });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const report = await fetchGiftCheck(ITEM, { fetch: f, env: {}, now: 20 });
    assert.equal(report?.listing?.priceGram, "9.2");
    assert.equal(report?.content.name, "Full Gift");
    assert.ok(report?.content.image);
    assert.equal(calls.length, 7);
    assert.equal(calls.filter((u) => u.includes("/nft/sales")).length, 1);
  });

  it("fails closed on a cross-site caller, a bad address, a timeout, and a rate limit", async () => {
    const { f } = upstream("ok");
    assert.equal((await handleTonGiftCheck(giftReq(ITEM, { "sec-fetch-site": "cross-site" }), { fetch: f, env: {} })).status, 403);
    assert.equal((await handleTonGiftCheck(giftReq("not-an-address"), { fetch: f, env: {} })).status, 400);
    assert.equal((await handleTonGiftCheck(giftReq(`0:${"ab".repeat(32)}`), { fetch: f, env: {} })).status, 400);
    const hung = await handleTonGiftCheck(giftReq(ITEM), { fetch: upstream("hang").f, env: {}, now: 50, timeoutMs: 20 });
    assert.equal(hung.status, 502);
    const oversized = await handleTonGiftCheck(giftReq(friendly(6)), {
      fetch: (async () => new Response("x".repeat(300_000), { status: 200 })) as typeof fetch,
      env: {},
      now: 55,
    });
    assert.equal(oversized.status, 502);
    const limited = await handleTonGiftCheck(giftReq(OTHER), { fetch: upstream("429").f, env: {}, now: 60 });
    assert.equal(limited.status, 502);
    for (let i = 0; i < 7; i++) { // 7 checks x 7 units = 49 of the 54-unit read minute
      const status = (await handleTonGiftCheck(giftReq(friendly(20 + i), { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" }), { fetch: upstream("429").f, env: {}, now: 100 })).status;
      assert.equal(status, 502);
    }
    const busy = await handleTonGiftCheck(giftReq(friendly(40), { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" }), { fetch: upstream("ok").f, env: {}, now: 100 });
    assert.equal(busy.status, 429);
  });

  it("leaves the wallet collectibles read on the owner endpoint", async () => {
    const calls: string[] = [];
    const f = (async (url: string | URL) => {
      calls.push(String(url));
      return Response.json({ nft_items: [], metadata: {} });
    }) as typeof fetch;
    const res = await handleTonNfts(new Request("https://app.solportalwallet.com/api/ton-nfts", { method: "POST", headers: { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.8", "content-type": "application/json" }, body: JSON.stringify({ check: "wallet", address: OWNER }) }), { fetch: f, env: {}, now: 1 });
    assert.equal(res.status, 200);
    assert.match(calls[0] ?? "", /owner_address=/);
    assert.doesNotMatch(calls[0] ?? "", /runGetMethod/);
    const route = readFileSync(new URL("../../routes/api/ton-nfts.ts", import.meta.url), "utf8");
    assert.match(route, /POST:.*handleTonNftsPost/);
    assert.doesNotMatch(route, /check.*item.*handleTonGiftCheck|searchParams/);
    const view = readFileSync(new URL("../../components/vela/ton-nfts-view.tsx", import.meta.url), "utf8");
    assert.match(view, /method: "POST".*check: "item"/);
    assert.doesNotMatch(view, /check=item|params\.get\("item"\)|searchParams\.set\("item"/);
    assert.match(view, /check: "wallet"/);
    assert.doesNotMatch(view, /api\/ton-nfts\?/);
    assert.match(view, /scam collection can point back/);
    assert.match(view, /overflow-wrap:anywhere/);
    assert.match(view, /indexer-supplied/);
    assert.match(view, /privateImageSrc/);
    assert.match(view, /referrerPolicy="no-referrer"/);
    assert.match(view, /No buy, bid, or sell/);
    assert.match(view, /No floor, rarity, or profit/);
    assert.doesNotMatch(view, /floor price|rarity score|guaranteed profit/);
    assert.match(view, /Listed now/);
    assert.match(view, /Price unknown/);
    assert.match(view, /seller asking price, not worth/);
    assert.match(view, /gift\.traits/);
  });
});
