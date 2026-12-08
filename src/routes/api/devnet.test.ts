// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleDevnetProxy } from "./devnet.ts";

const URL_ = "https://app.solportalwallet.com/api/devnet";
const call = (body: unknown, origin?: string) =>
  new Request(URL_, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

describe("/api/devnet proxy", () => {
  it("refuses requests with no or a foreign origin", async () => {
    assert.equal((await handleDevnetProxy(call({ jsonrpc: "2.0", id: 1, method: "getSlot" }))).status, 403);
    assert.equal((await handleDevnetProxy(call({ jsonrpc: "2.0", id: 1, method: "getSlot" }, "https://evil.example"))).status, 403);
  });
  it("forwards only to the public devnet RPC, never with an api key", async () => {
    process.env.HELIUS_API_KEY = "secret-test-key";
    let hit = "";
    const fake = (async (u: string) => { hit = String(u); return new Response('{"jsonrpc":"2.0","id":1,"result":1}'); }) as unknown as typeof fetch;
    const res = await handleDevnetProxy(call({ jsonrpc: "2.0", id: 1, method: "getSlot" }, "https://app.solportalwallet.com"), { fetch: fake });
    assert.equal(res.status, 200);
    assert.equal(hit, "https://api.devnet.solana.com");
    assert.ok(!hit.includes("secret-test-key"));
  });
  it("rejects big batches and uncapped params", async () => {
    const batch = Array.from({ length: 6 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "getSlot" }));
    assert.equal((await handleDevnetProxy(call(batch, "https://app.solportalwallet.com"))).status, 403);
    const sigs = { jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: ["x", { limit: 1000 }] };
    assert.equal((await handleDevnetProxy(call(sigs, "https://app.solportalwallet.com"))).status, 400);
  });
});
