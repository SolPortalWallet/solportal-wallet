// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { clearBalanceCache, formatUnits, handleChainBalance } from "./chain-balance.server.ts";

const ORIGIN = "https://app.solportalwallet.com";
const EVM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const BTC = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const get = (q: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) => new Request(`${ORIGIN}/api/chain-balance?${q}`, { headers });

function fake(reply: (url: string, body: unknown) => { status?: number; json: unknown } | "throw") {
  const calls: string[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push(String(url));
    const r = reply(String(url), init?.body ? JSON.parse(String(init.body)) : null);
    if (r === "throw") throw new Error("network down");
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { calls, f };
}

describe("/api/chain-balance", () => {
  beforeEach(() => {
    resetRateStoreCache();
    setRateStore(new MemoryRateStore());
    clearBalanceCache();
  });

  it("formats smallest units without float drift", () => {
    assert.equal(formatUnits(0n, 18), "0");
    assert.equal(formatUnits(1_234_500_000_000_000_000n, 18), "1.2345");
    assert.equal(formatUnits(1n, 8), "0.00000001");
    assert.equal(formatUnits(5_000_000_000n, 9), "5");
  });

  it("reads ETH / BNB with eth_getBalance, BTC from mempool.space and TON from toncenter; Base is unsupported", async () => {
    const { calls, f } = fake((url, body) => {
      if (url.includes("publicnode")) {
        assert.deepEqual((body as { params: unknown[] }).params, [EVM, "latest"]);
        return { json: { jsonrpc: "2.0", id: 1, result: url.includes("bsc") ? "0xde0b6b3a7640000" : "0x2386f26fc10000" } };
      }
      if (url.includes("mempool.space")) return { json: { chain_stats: { funded_txo_sum: 150_000, spent_txo_sum: 50_000 }, mempool_stats: { funded_txo_sum: 1_000, spent_txo_sum: 0 } } };
      if (url.includes("toncenter")) return { json: { ok: true, result: "2500000000" } };
      return { status: 404, json: {} };
    });
    const read = async (q: string) => (await (await handleChainBalance(get(q), { fetch: f, env: {} })).json()) as { balance: string | null; symbol: string };
    assert.deepEqual(await read(`chain=eth&address=${EVM}`).then((r) => [r.symbol, r.balance]), ["ETH", "0.01"]);
    assert.deepEqual(await read(`chain=bsc&address=${EVM}`).then((r) => [r.symbol, r.balance]), ["BNB", "1"]);
    const baseRes = await handleChainBalance(get(`chain=base&address=${EVM}`), { fetch: f, env: {} });
    assert.equal(baseRes.status, 400, "Base removed: unsupported chain, no upstream read");
    assert.deepEqual(await read(`chain=btc&address=${BTC}`).then((r) => [r.symbol, r.balance]), ["BTC", "0.00101"]);
    assert.deepEqual(await read(`chain=ton&address=${TON}`).then((r) => [r.symbol, r.balance]), ["GRAM", "2.5"]);
    assert.equal(calls.length, 4);
    await read(`chain=eth&address=${EVM}`);
    assert.equal(calls.length, 4, "served from the 30 s cache");
  });

  it("answers balance null (shown as —) when an endpoint fails, never an error", async () => {
    for (const reply of ["throw", { status: 502, json: {} }, { json: { result: "nonsense" } }, { json: { ok: false } }] as const) {
      clearBalanceCache();
      const { f } = fake(() => reply);
      for (const q of [`chain=eth&address=${EVM}`, `chain=bsc&address=${EVM}`, `chain=btc&address=${BTC}`, `chain=ton&address=${TON}`]) {
        const res = await handleChainBalance(get(q), { fetch: f, env: {}, sleep: async () => {} });
        assert.equal(res.status, 200, q);
        assert.equal((await res.json()).balance, null, q);
      }
    }
  });

  it("malformed upstream shapes answer balance null, never a fake 0", async () => {
    for (const json of [{ result: 123 }, { result: "0x" }, { result: "-5" }, null, "junk", { chain_stats: { funded_txo_sum: "5" } }]) {
      clearBalanceCache();
      const { f } = fake(() => ({ json }));
      for (const q of [`chain=eth&address=${EVM}`, `chain=btc&address=${BTC}`]) {
        const res = await handleChainBalance(get(q), { fetch: f, env: {}, sleep: async () => {} });
        assert.equal((await res.json()).balance, null, `${q} ${JSON.stringify(json)}`);
      }
    }
  });

  it("TON balance retries a 429 instead of —, and a failure is never cached", async () => {
    // Phone 2026-12-12: "— TON" over a loading graph. Balance was the one
    // Home read with no retry against anonymous Toncenter's ~1 rps.
    let n = 0;
    const { f } = fake(() => (++n === 1 ? { status: 429, json: {} } : { json: { ok: true, result: "0" } }));
    const r = await (await handleChainBalance(get(`chain=ton&address=${TON}`), { fetch: f, env: {}, sleep: async () => {} })).json();
    assert.equal(r.balance, "0");
    assert.equal(n, 2);
    // Exhausted retries answer —, but refresh really tries again.
    clearBalanceCache();
    let m = 0;
    const busy = fake(() => (++m <= 3 ? { status: 429, json: {} } : { json: { ok: true, result: "1000000000" } }));
    assert.equal((await (await handleChainBalance(get(`chain=ton&address=${TON}`), { fetch: busy.f, env: {}, sleep: async () => {} })).json()).balance, null);
    assert.equal((await (await handleChainBalance(get(`chain=ton&address=${TON}`), { fetch: busy.f, env: {}, sleep: async () => {} })).json()).balance, "1");
  });

  it("refuses other chains, bad addresses and cross-site callers without calling out", async () => {
    const { calls, f } = fake(() => ({ json: {} }));
    for (const q of ["chain=sol&address=x", `chain=eth&address=${BTC}`, `chain=btc&address=${EVM}`, `chain=ton&address=${EVM}`, "chain=eth"]) assert.equal((await handleChainBalance(get(q), { fetch: f })).status, 400, q);
    assert.equal((await handleChainBalance(get(`chain=eth&address=${EVM}`, { "sec-fetch-site": "cross-site", origin: "https://evil.example" }), { fetch: f })).status, 403);
    assert.equal(calls.length, 0);
  });

  it("per-IP budget covers several full Home loads (17 reads each) before answering null", async () => {
    // Joe's phone 2027-01-02: most Home rows "Couldn't read" — one Home load
    // is 17 reads and the old 30/min per-IP cap exhausted itself on normal
    // Home/Market/Receive navigation, answering the overflow balance null.
    const { f } = fake(() => ({ json: { jsonrpc: "2.0", id: 1, result: "0x0" } }));
    const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
    for (let i = 1; i <= 102; i++) {
      const r = await (await handleChainBalance(get(`chain=eth&address=${addr(i)}`), { fetch: f, env: {} })).json();
      assert.equal(r.balance, "0", `read ${i} of 102 (six Home loads) must not be budget-starved`);
    }
    // Still bounded: past the cap the answer is honest null, never a fake 0.
    let starved = 0;
    for (let i = 103; i <= 130; i++) {
      const r = await (await handleChainBalance(get(`chain=eth&address=${addr(i)}`), { fetch: f, env: {} })).json();
      if (r.balance === null) starved++;
    }
    assert.ok(starved > 0, "per-IP cap still bounds abuse");
  });

  it("reads pinned ERC-20 balanceOf only; arbitrary token refused without calling out", async () => {
    const { calls, f } = fake((url, body) => {
      const b = body as { method: string; params: [{ to: string; data: string }, string] };
      assert.equal(b.method, "eth_call");
      assert.equal(b.params[0].to, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
      assert.match(b.params[0].data, /^0x70a08231[0-9a-f]{64}$/);
      return { json: { jsonrpc: "2.0", id: 1, result: "0xBEBC20" } }; // 12,500,000 = 12.5 USDC (6dp)
    });
    const r = await (await handleChainBalance(get(`chain=eth&address=${EVM}&token=eth.usdc`), { fetch: f, env: {} })).json();
    assert.deepEqual([r.symbol, r.balance], ["USDC", "12.5"]);
    for (const q of [`chain=eth&address=${EVM}&token=eth.dai`, `chain=bsc&address=${EVM}&token=eth.usdc`, `chain=eth&address=${EVM}&token=${"0x"}A0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`]) {
      assert.equal((await handleChainBalance(get(q), { fetch: f, env: {} })).status, 400, q);
    }
    assert.equal(calls.length, 1, "refused tokens never reach upstream");
  });
});
