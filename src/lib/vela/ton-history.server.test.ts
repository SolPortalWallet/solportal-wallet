// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { clearTonHistoryCache, handleTonHistory } from "./ton-history.server.ts";

const ORIGIN = "https://app.solportalwallet.com";
const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const get = (q: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => new Request(`${ORIGIN}/api/ton-history?${q}`, { headers });
const tx = { utime: 1_765_000_000, transaction_id: { lt: "5", hash: Buffer.alloc(32, 7).toString("base64") }, fee: "1", in_msg: { source: "EQBvW8Z5huBkMJYdnfAEM5JqTNkuWX3diqYENkWsIL0XggGG", value: "1000000000" }, out_msgs: [] };

function fake(reply: () => { status?: number; json: unknown } | "throw") {
  const calls: string[] = [];
  const f = (async (url: string | URL) => {
    calls.push(String(url));
    const r = reply();
    if (r === "throw") throw new Error("down");
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { calls, f };
}

describe("/api/ton-history", () => {
  beforeEach(() => {
    resetRateStoreCache();
    setRateStore(new MemoryRateStore());
    clearTonHistoryCache();
  });

  it("reads toncenter v2 getTransactions and caches for 30 s", async () => {
    const { calls, f } = fake(() => ({ json: { ok: true, result: [tx] } }));
    const res = await handleTonHistory(get(`address=${TON}`), { fetch: f, env: {}, sleep: async () => {} });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { txs: Array<{ direction: string; amountNano: string }> };
    assert.equal(body.txs.length, 1);
    assert.equal(body.txs[0]!.direction, "in");
    assert.equal(body.txs[0]!.amountNano, "1000000000");
    assert.match(calls[0]!, /^https:\/\/toncenter\.com\/api\/v2\/getTransactions\?address=.+&limit=20&archival=false$/);
    await handleTonHistory(get(`address=${TON}`), { fetch: f, env: {}, sleep: async () => {} });
    assert.equal(calls.length, 1);
  });

  it("answers txs null (never an error) when toncenter fails", async () => {
    for (const r of ["throw", { status: 500, json: {} }, { json: { ok: false } }] as const) {
      clearTonHistoryCache();
      const { f } = fake(() => r);
      const res = await handleTonHistory(get(`address=${TON}`), { fetch: f, env: {}, sleep: async () => {} });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { txs: unknown }).txs, null);
    }
  });

  it("retries a 429 burst and never caches a failure, so refresh really tries again", async () => {
    let n = 0;
    const { f } = fake(() => (++n < 3 ? { status: 429, json: {} } : { json: { ok: true, result: [tx] } }));
    const body = (await (await handleTonHistory(get(`address=${TON}`), { fetch: f, env: {}, sleep: async () => {} })).json()) as { txs: unknown[] };
    assert.equal(body.txs.length, 1);
    clearTonHistoryCache();
    let down = true;
    const g = fake(() => (down ? { status: 500, json: {} } : { json: { ok: true, result: [] } }));
    assert.equal(((await (await handleTonHistory(get(`address=${TON}`), { fetch: g.f, env: {}, sleep: async () => {} })).json()) as { txs: unknown }).txs, null);
    down = false;
    assert.deepEqual(((await (await handleTonHistory(get(`address=${TON}`), { fetch: g.f, env: {}, sleep: async () => {} })).json()) as { txs: unknown }).txs, []);
  });

  it("rejects bad addresses and cross-site callers", async () => {
    const { calls, f } = fake(() => ({ json: { ok: true, result: [] } }));
    assert.equal((await handleTonHistory(get("address=nope"), { fetch: f, env: {}, sleep: async () => {} })).status, 400);
    assert.equal((await handleTonHistory(get(`address=${TON}`, { "sec-fetch-site": "cross-site" }), { fetch: f, env: {}, sleep: async () => {} })).status, 403);
    assert.equal(calls.length, 0);
  });
});
