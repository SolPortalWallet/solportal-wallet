// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { tonAddressIdentity } from "../vela/ton-parse.ts";
import { PINNED_JETTONS } from "../vela/ton-jetton-registry.ts";
import { buildPoints, clearBalancePriceCache, handleTonBalanceHistory, parseTonBalanceTxs, rangeStart } from "./ton-balance-history.server.ts";

const TON = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const RAW = tonAddressIdentity(TON)!;
const OTHER = `0:${"11".repeat(32)}`;
const NOW = Date.UTC(2026, 11, 11, 16);
const START = NOW - 86_400_000;
const MID = Math.floor((START + NOW) / 2000);
const req = (q = `address=${TON}&range=1d`, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  new Request(`https://app.solportalwallet.com/api/ton-balance-history?${q}`, { headers });
const tx = (lt: string, before: string, after: string, now = MID) => ({
  account: RAW, lt, now, account_state_before: { balance: before }, account_state_after: { balance: after },
});

function fake(opts: { txs?: unknown[]; moves?: unknown[] } = {}) {
  const calls: string[] = [];
  const f = (async (url: string | URL) => {
    const u = String(url); calls.push(u);
    const json = u.includes("/transactions?") ? { transactions: opts.txs ?? [] }
      : u.includes("jetton/transfers") ? { jetton_transfers: opts.moves ?? [] }
      : u.includes("the-open-network") ? { prices: [[START, 2], [NOW, 3]] }
      : { prices: [[START, 1], [NOW, 1]] };
    return new Response(JSON.stringify(json), { status: 200 });
  }) as typeof fetch;
  return { calls, f };
}
const deps = (f: typeof fetch, ton = 0n, usdt = 0n) => ({
  fetch: f, now: NOW, env: {}, sleep: async () => {}, tonUnits: async () => ton, usdtUnits: async () => usdt,
});

describe("ton balance history", () => {
  beforeEach(() => { resetRateStoreCache(); setRateStore(new MemoryRateStore()); clearBalancePriceCache(); });

  it("zero wallet is flat $0 with no price calls", async () => {
    const { calls, f } = fake();
    const body = await (await handleTonBalanceHistory(req(), deps(f))).json() as { status: string; points: Array<{ v: number }> };
    assert.equal(body.status, "empty");
    assert.deepEqual(body.points.map((p) => p.v), [0, 0]);
    assert.equal(calls.some((u) => u.includes("coingecko")), false);
  });

  it("deposit jumps use before/after TON and pinned USDT, not current x old price", async () => {
    const move = {
      jetton_master: tonAddressIdentity(PINNED_JETTONS[0]!.master), source: OTHER, destination: RAW,
      amount: "5000000", transaction_lt: "9", transaction_now: MID + 60,
      transaction_hash: Buffer.alloc(32, 3).toString("base64"), transaction_aborted: false,
    };
    const { f } = fake({ txs: [tx("5", "0", "999000000")], moves: [move] });
    const body = await (await handleTonBalanceHistory(req(), deps(f, 999_000_000n, 5_000_000n))).json() as { status: string; points: Array<{ t: number; v: number }> };
    assert.equal(body.status, "ok");
    assert.equal(body.points[0]!.v, 0);
    assert.ok(Math.abs(body.points[body.points.length - 1]!.v - 7.997) < 1e-9);
    assert.ok(body.points.some((p) => p.t === MID * 1000 - 1 && p.v === 0));
  });

  it("continuity, too many, negative USDT, YTD", () => {
    assert.equal(parseTonBalanceTxs({ transactions: [tx("1", "0", "5"), tx("2", "4", "5")] }, TON), null);
    assert.equal(parseTonBalanceTxs({ transactions: Array(1000).fill(tx("1", "0", "0")) }, TON), "too_many");
    assert.equal(buildPoints({ start: START, now: NOW, tonCurrent: 0n, usdtCurrent: 0n, txs: [], moves: [{ t: MID * 1000, delta: 5n }], tonPrices: null, usdtPrices: [{ t: START, v: 1 }, { t: NOW, v: 1 }] }), null);
    assert.equal(rangeStart("ytd", NOW), Date.UTC(2026, 0, 1));
  });

  it("guard and validation", async () => {
    const { f } = fake();
    assert.equal((await handleTonBalanceHistory(req(undefined, { "sec-fetch-site": "cross-site" }), deps(f))).status, 403);
    assert.equal((await handleTonBalanceHistory(req(`address=${TON}&range=9y`), deps(f))).status, 400);
  });
});
