// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust quotes: pure guards plus the server read against a fake Toncenter
 * replaying stacks captured live read-only 2026-12-11 (factory derivation,
 * get_assets, reserves, estimate_swap_out both directions). No network, no
 * funds. Signing is tested in ton-trade-signer.test.ts. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import {
  DEDUST_FACTORY, checkPoolAssets, evaluateDedustQuote, isQuoteFresh, parseDedustQuoteRequest, dedustJetton, slippageLimit,
} from "./dedust-quote.ts";
const USDT = dedustJetton("usdt")!;
import { assetCell, handleDedustQuote, parseAssetCell, readDedustQuote, stackNum, type Deps } from "./dedust-quote.server.ts";
import { getRateStore } from "@/lib/rate-store";
import { TON_CODE_BOC_BY_ADDRESS } from "./ton-code-hash-fixtures.ts";

// Live-captured Toncenter v3 stack cells (2026-12-11), public contract data only.
const POOL_CELL = "te6cckEBAQEAJAAAQ4AHy/+VG7+ebYbZP+jeYqxVVqNzIpCLWthNl7zJOrFKsRAS4Smq";
const NATIVE_VAULT_CELL = "te6cckEBAQEAJAAAQ4AbXCp06bEpd4ZOkDMZrE3J676U01pfStnQH4TIlq4RpBBb+TkS";
const USDT_VAULT_CELL = "te6cckEBAQEAJAAAQ4ADFVHF3aouj7XAZ4DzcnEHsoOVseyos+XdOa6Oltcdq7AgtXUP";
const NATIVE_ASSET = "te6cckEBAQEAAwAAAQiFl+L/";
const USDT_ASSET = "te6cckEBAQEAJAAAQxALETqZS1AkoWcZ9pE5Mo63WVlsOKJfWQKLFG/s3DYh3+iNJO1L";
const cell = (value: string) => ({ type: "cell", value });
const num = (value: string) => ({ type: "num", value });

describe("DeDust quote policy", () => {
  it("caps exact at 25 GRAM / 25 USDT; floats, symbols, other pairs refused", () => {
    assert.equal(parseDedustQuoteRequest({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "25000000000" }).ok, true);
    assert.equal(parseDedustQuoteRequest({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "25000000001" }).ok, false);
    assert.equal(parseDedustQuoteRequest({ jettonId: "usdt", direction: "JETTON_TO_TON", amountUnits: "25000000" }).ok, true);
    assert.equal(parseDedustQuoteRequest({ jettonId: "usdt", direction: "JETTON_TO_TON", amountUnits: "25000001" }).ok, false);
    for (const bad of [
      { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1.5" }, { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "0" },
      { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: 100 }, { direction: "USDT_TO_SOL", amountUnits: "1" },
      { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1", slippageBps: 101 },
      { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1", slippageBps: 50.5 }, null,
    ]) assert.equal(parseDedustQuoteRequest(bad).ok, false, JSON.stringify(bad));
    const d = parseDedustQuoteRequest({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1000000000" });
    assert.equal(d.ok && d.request.slippageBps, 50); // 0.5% default
  });
  it("limit math floors, max 1%, zero limit refused", () => {
    assert.equal(slippageLimit(1_000_000n, 50), 995_000n);
    assert.equal(slippageLimit(999n, 100), 989n); // floor(989.01)
    assert.equal(slippageLimit(1n, 100), null);
    assert.equal(slippageLimit(1_000n, 101), null);
    assert.equal(slippageLimit(0n, 50), null);
  });
  it("pool assets exactly native + pinned USDT, either order", () => {
    assert.deepEqual(checkPoolAssets(["native", "jetton"]), { nativeIndex: 0 });
    assert.deepEqual(checkPoolAssets(["jetton", "native"]), { nativeIndex: 1 });
    for (const bad of [["native", "native"], ["jetton", null], ["native"], ["native", "jetton", "jetton"]] as const)
      assert.equal(checkPoolAssets(bad), null);
  });
  it("evaluate: wrong asset, empty reserve, oversized input, stale, bad fee all unavailable", () => {
    const request = { jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
    // Real pinned-pool shape (captured reserves, 0.10% fee): passes.
    const base = { request, reserveIn: 257_073_453_824_574n, reserveOut: 199_801_526_818n, assetOut: "jetton" as const, amountOut: 776_435n, tradeFee: 1_000_000n, quotedAtMs: 1_000, nowMs: 1_000 };
    const q = evaluateDedustQuote(base);
    assert.equal(q?.priceImpactBps, "0");
    assert.equal(q?.kind, "given_in");
    assert.equal(q?.hops, 1);
    assert.equal(q?.minimumOut, "772552"); // floor(776435 * 9950/10000)
    assert.equal(evaluateDedustQuote({ ...base, assetOut: "native" }), null);
    assert.equal(evaluateDedustQuote({ ...base, assetOut: null }), null);
    assert.equal(evaluateDedustQuote({ ...base, reserveIn: 0n }), null);
    assert.equal(evaluateDedustQuote({ ...base, amountOut: base.reserveOut }), null);
    assert.equal(evaluateDedustQuote({ ...base, tradeFee: request.amountIn }), null);
    // Lying quote (review 2026-12-12): the old synthetic 2227 bps impact —
    // after-fee spot 999000 vs estimate 776435 — is refused, never shown.
    assert.equal(evaluateDedustQuote({ ...base, reserveIn: 1_000_000_000_000n, reserveOut: 1_000_000_000n }), null);
    // Fee over 1% of the input is not this pool (real fee 0.10%), either.
    assert.equal(evaluateDedustQuote({ ...base, tradeFee: 11_000_000n }), null);
    assert.equal(evaluateDedustQuote({ ...base, tradeFee: 500_000_000n, amountOut: 388_000n }), null); // half the input as "fee"
    // Estimate far ABOVE spot is equally inconsistent.
    assert.equal(evaluateDedustQuote({ ...base, amountOut: 900_000n }), null);
    // Clean synthetic pool: 1 GRAM into 100 GRAM is exactly 1% of reserve and a
    // real constant-product fill (989118, 98 bps impact) passes; 99 GRAM is
    // over 1%, even though floored bps could hide edges.
    const clean = { ...base, reserveIn: 100_000_000_000n, reserveOut: 100_000_000n, amountOut: 989_118n };
    assert.equal(evaluateDedustQuote(clean)?.priceImpactBps, "98");
    assert.equal(evaluateDedustQuote({ ...clean, reserveIn: 99_000_000_000n }), null);
    // Impact boundary on spot 999000: exactly 200 bps passes, one unit under refuses.
    assert.ok(evaluateDedustQuote({ ...clean, amountOut: 979_020n }));
    assert.equal(evaluateDedustQuote({ ...clean, amountOut: 979_019n }), null);
    // Impact excludes the pool fee: after-fee spot is 999000, estimate 990000 -> 90bps.
    assert.equal(evaluateDedustQuote({ ...clean, amountOut: 990_000n })?.priceImpactBps, "90");
    assert.equal(evaluateDedustQuote({ ...base, nowMs: 31_001 }), null);
    assert.equal(isQuoteFresh(2_000, 1_000), false); // future quote
  });
  it("asset cells: captured fixtures parse; copycat, extra currency, trailing bits refused", () => {
    assert.equal(parseAssetCell(ton, cell(NATIVE_ASSET), USDT), "native");
    assert.equal(parseAssetCell(ton, cell(USDT_ASSET), USDT), "jetton");
    assert.equal(assetCell(ton, "native", USDT).toBoc().toString("base64"), NATIVE_ASSET);
    assert.equal(assetCell(ton, "jetton", USDT).toBoc().toString("base64"), USDT_ASSET);
    const copycat = ton.beginCell().storeUint(1, 4).storeInt(0, 8).storeBuffer(Buffer.alloc(32, 7)).endCell();
    assert.equal(parseAssetCell(ton, cell(copycat.toBoc().toString("base64")), USDT), null);
    const extra = ton.beginCell().storeUint(2, 4).storeInt(1, 32).endCell();
    assert.equal(parseAssetCell(ton, cell(extra.toBoc().toString("base64")), USDT), null);
    const trailing = ton.beginCell().storeUint(0, 4).storeBit(true).endCell();
    assert.equal(parseAssetCell(ton, cell(trailing.toBoc().toString("base64")), USDT), null);
    assert.equal(stackNum(num("0xf4240")), 1_000_000n);
    assert.equal(stackNum(num("-0x1")), null);
  });
});

function fakeToncenter(over: { stacks?: Record<string, unknown[] | null>; state?: string; status?: number } = {}) {
  const calls: string[] = [];
  const nativeSlice = assetCell(ton, "native", USDT).toBoc().toString("base64");
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const json = (v: unknown, status = 200) => ({ status, json: async () => v });
    if (over.status) { calls.push("upstream"); return json({}, over.status); }
    if (String(url).includes("getAddressInformation")) {
      calls.push("state");
      const address = new URL(String(url)).searchParams.get("address") ?? "";
      return json({ ok: true, result: { state: over.state ?? "active", balance: "0", code: TON_CODE_BOC_BY_ADDRESS[address] } });
    }
    const body = JSON.parse(init?.body ?? "{}") as { method: string; address: string; stack: { value?: string }[] };
    calls.push(body.method);
    if (over.stacks && body.method in over.stacks) {
      const s = over.stacks[body.method];
      return s === null ? json({ exit_code: 11, stack: [] }) : json({ exit_code: 0, stack: s });
    }
    switch (body.method) {
      case "get_pool_address":
        assert.equal(body.address, DEDUST_FACTORY); // pinned factory only
        assert.deepEqual(body.stack[0], { type: "num", value: "0" }); // volatile
        return json({ exit_code: 0, stack: [cell(POOL_CELL)] });
      case "get_vault_address":
        return json({ exit_code: 0, stack: [cell(body.stack[0]?.value === nativeSlice ? NATIVE_VAULT_CELL : USDT_VAULT_CELL)] });
      case "get_assets": return json({ exit_code: 0, stack: [cell(NATIVE_ASSET), cell(USDT_ASSET)] });
      case "is_stable": return json({ exit_code: 0, stack: [num("0x0")] });
      case "is_ready": return json({ exit_code: 0, stack: [num("-0x1")] });
      case "get_reserves": return json({ exit_code: 0, stack: [num("0xe9ce93e57a3e"), num("0x2e85195a22")] });
      case "estimate_swap_out":
        return json({ exit_code: 0, stack: body.stack[0]?.value === nativeSlice
          ? [cell(USDT_ASSET), num("0xbd8f3"), num("0xf4240")]
          : [cell(NATIVE_ASSET), num("0x2fe182cf1"), num("0x2710")] });
      default: return json({ exit_code: 11, stack: [] });
    }
  }) as unknown as typeof fetch;
  return { calls, deps: { fetch: fetchFn, now: 1_700_000_000_000, env: {}, cache: new Map(), sleep: async () => {} } satisfies Deps };
}

describe("readDedustQuote", () => {
  it("TON -> USDT from captured stacks: derived pool/vault, integer quote", async () => {
    const { deps } = fakeToncenter();
    const q = await readDedustQuote(deps, { jettonId: "usdt", direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, slippageBps: 50 });
    assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed");
    assert.equal(q.pool, "EQA-X_yo3fzzbDbJ_0bzFWKqtRuZFIRa1sJsveZJ1YpViO3r");
    assert.equal(q.vault, "EQDa4VOnTYlLvDJ0gZjNYm5PXfSmmtL6Vs6A_CZEtXCNICq_");
    assert.equal(q.amountOut, String(0xbd8f3));
    assert.equal(q.tradeFee, "1000000");
    assert.deepEqual(q.caps, { ton: 25, jettonUnits: "25000000" });
  });
  it("USDT -> TON uses the USDT vault and reversed reserves", async () => {
    const { deps } = fakeToncenter();
    const q = await readDedustQuote(deps, { jettonId: "usdt", direction: "JETTON_TO_TON", amountIn: 10_000_000n, slippageBps: 100 });
    assert.ok(q && q !== "rate-limited" && q !== "sell-cap" && q !== "code-changed");
    assert.equal(q.vault, "EQAYqo4u7VF0fa4DPAebk4g9lBytj2VFny7pzXR0trjtXQaO");
    assert.equal(q.amountOut, String(0x2fe182cf1));
    assert.equal(q.reserveIn, String(0x2e85195a22));
  });
  it("wrong pool assets, stable pool, frozen account, wrong estimate asset: unavailable", async () => {
    const req = { jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { get_assets: [cell(NATIVE_ASSET), cell(NATIVE_ASSET)] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { is_stable: [num("0xffffffffffffffff")] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ state: "frozen" }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ state: "uninitialized" }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { estimate_swap_out: [cell(NATIVE_ASSET), num("0xbd8f3"), num("0xf4240")] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { get_reserves: [num("0x0"), num("0x2e85195a22")] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { get_pool_address: null } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { is_ready: [num("0x0")] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { is_ready: null } }).deps, req), null);
  });
  it("a lying RPC naming another pool or vault through the factory gets no quote", async () => {
    const req = { jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
    const other = ton.beginCell().storeAddress(ton.Address.parse("EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j")).endCell().toBoc().toString("base64");
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { get_pool_address: [cell(other)] } }).deps, req), null);
    assert.equal(await readDedustQuote(fakeToncenter({ stacks: { get_vault_address: [cell(other)] } }).deps, req), null);
  });
  it("429 is a hard stop: one upstream call, no retry", async () => {
    const { calls, deps } = fakeToncenter({ status: 429 });
    assert.equal(await readDedustQuote(deps, { jettonId: "usdt", direction: "TON_TO_JETTON", amountIn: 1n, slippageBps: 50 }), "rate-limited");
    assert.equal(calls.length, 1);
  });
  it("identity cached, reserves and estimate fresh every quote", async () => {
    const { calls, deps } = fakeToncenter();
    const req = { jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
    await readDedustQuote(deps, req);
    assert.equal(calls.length, 12, "cold: 4 code + 5 identity + is_ready/reserves/estimate");
    await readDedustQuote(deps, req);
    assert.equal(calls.length, 19, "warm adds exactly 7: code checks are never cached");
    assert.equal(calls.filter((c) => c === "get_pool_address").length, 1);
    assert.equal(calls.filter((c) => c === "estimate_swap_out").length, 2);
    assert.equal(calls.filter((c) => c === "get_reserves").length, 2);
  });
});

describe("handleDedustQuote", () => {
  const post = (body: unknown) => new Request("https://app.solportalwallet.com/api/dedust-quote", {
    method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body),
  });
  it("serves a quote; over-cap and execution-shaped requests refused before upstream", async () => {
    getRateStore().reset("dedustquote:");
    const { calls, deps } = fakeToncenter();
    const ok = await handleDedustQuote(post({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1000000000" }), deps);
    assert.equal(ok.status, 200);
    const q = await ok.json() as { caps: { ton: number; jettonUnits: string }; pool: string };
    assert.deepEqual(q.caps, { ton: 25, jettonUnits: "25000000" });
    assert.equal(q.pool, "EQA-X_yo3fzzbDbJ_0bzFWKqtRuZFIRa1sJsveZJ1YpViO3r");
    const before = calls.length;
    assert.equal((await handleDedustQuote(post({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "25000000001" }), deps)).status, 400);
    assert.equal((await handleDedustQuote(post({ action: "swap", direction: "USDT_TO_SOL", amountUnits: "1" }), deps)).status, 400);
    assert.equal(calls.length, before);
  });
  it("a 429 on the first quote call retries paced and still quotes (phone 2026-12-12)", async () => {
    getRateStore().reset("dedustquote:");
    getRateStore().reset("upstream:");
    const { deps } = fakeToncenter();
    const inner = deps.fetch!;
    let first = true;
    const busyOnce = (async (...args: Parameters<typeof fetch>) => {
      if (first) { first = false; return new Response(JSON.stringify({ ok: false }), { status: 429 }); }
      return inner(...args);
    }) as typeof fetch;
    const res = await handleDedustQuote(post({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1000000000" }), { ...deps, fetch: busyOnce });
    assert.equal(res.status, 200);
    // Still busy after the bounded retries: rate-limited, never a made-up quote.
    getRateStore().reset("dedustquote:");
    getRateStore().reset("upstream:");
    let calls = 0;
    const always = (async () => { calls++; return new Response("{}", { status: 429 }); }) as unknown as typeof fetch;
    assert.equal((await handleDedustQuote(post({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1000000000" }), { ...deps, fetch: always, cache: new Map() })).status, 429);
    assert.equal(calls, 3); // per-call attempt cap, not a loop
  });
});
