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
