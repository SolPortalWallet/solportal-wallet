// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** NOT/DOGS liquid jettons: pinned identity, on-chain derivation vectors
 * (2026-12-13, read-only), @dedust/sdk 0.8.7 byte fixtures, and adversarial
 * quote/signer/client/market cases. Fake Toncenter only; no network, no funds. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { TRADABLE_JETTONS, DEDUST_NATIVE_VAULT, tradableJetton } from "./mainnet-core.ts";
import { USDT_MASTER, USDT_WALLET_CODE_HASH, USDT_WALLET_CODE_HEX, derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";
import { PINNED_JETTONS, parsePinnedAmount } from "./ton-jetton-registry.ts";
import { evaluateDedustQuote, parseDedustQuoteRequest } from "./dedust-quote.ts";
import { assetCell, dedustQuoteCost, readDedustQuote, type Deps } from "./dedust-quote.server.ts";
import { dedustSwapBody, signDedustTradeWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { checkedTradeQuote, prepareDedustTrade, tradeConfirmation } from "./ton-trade-client.ts";
import { handleTonSend } from "./ton-send.server.ts";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { jettonSheetCopy, tradableJettonIdForCoin } from "../telegram/market.ts";
import { parseJettonMaster } from "./jetton-check.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import { readFileSync } from "node:fs";
import { TONCENTER_COST, toncenterBudgetOps } from "../upstream-budget.server.ts";
import { cachedPinnedHolding, clearPinnedHoldings, fetchPinnedJettonWallet, loadPinnedHolding } from "./ton-jetton-client.ts";

const NOT = tradableJetton("not")!;
const DOGS = tradableJetton("dogs")!;
const USDT = tradableJetton("usdt")!;
const DUMMY = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";

describe("tradable table and derivation", () => {
  it("three ids only; USDT byte-identical to #214/#215; registry cannot drift", () => {
    assert.deepEqual(TRADABLE_JETTONS.map((e) => e.id), ["usdt", "not", "dogs"]);
    assert.equal(USDT.master, USDT_MASTER);
    assert.equal(USDT.walletCodeHex, USDT_WALLET_CODE_HEX);
    assert.equal(USDT.walletCodeHash, USDT_WALLET_CODE_HASH);
    assert.equal(USDT.jettonCapUnits, 25_000_000n);
    for (const e of TRADABLE_JETTONS) {
      const r = PINNED_JETTONS.find((x) => x.id === e.id)!;
      assert.equal(r.master, e.master); assert.equal(r.decimals, e.decimals);
      assert.equal(ton.Cell.fromHex(e.walletCodeHex).hash().toString("hex"), e.walletCodeHash);
    }
    for (const bad of ["px", "dust", "labr", "NOT", NOT.master, "Notcoin", "", 1, null, { id: "not" }])
      assert.equal(tradableJetton(bad), null, JSON.stringify(bad));
  });
  it("2026-12-13 get_wallet_address vectors derive exactly (pool, vault, undeployed)", () => {
    const vectors: [typeof NOT, string, string][] = [
      [NOT, NOT.pool, "EQCS0YRaZAHUXUZVHtg5TqPkHBtDBMMe2sf_hyfov69b6COi"],
      [NOT, NOT.jettonVault, "EQDRD6T6JpAzEONNlx6T3HOIE1youKnoWxHBMkRfbOMHo7zx"],
      [NOT, "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQBdWwPb20CYC4zRFASfTefP0r_URRXTTZG9SfMe8yMg8-j9"],
      [NOT, "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQAgjpCnRW5qqE6b_ENHRz8n70HYDRgbF4hTCkYTuwcrDbZx"],
      [DOGS, DOGS.pool, "EQDe1jWl8EV085RVUEs3lpsAp7FtlRyyaoqt76qTdzbt4Adn"],
      [DOGS, DOGS.jettonVault, "EQBHaPX2l454ZWbV4jJQJQrabGwiKFC4Iy8CadPIXIENXy1g"],
      [DOGS, "EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQDFsfAkaVkxcP2mg1muVT1uOixQlC80VUUzN2ZQDpReoEMa"],
      [DOGS, "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQAsNqhrgiZGE_Veou8ixhaXxX5vi6nW5qQqNSYcDsYOh3Ns"],
    ];
    for (const [e, owner, wallet] of vectors)
      assert.equal(derivePinnedJettonWallet(ton, e, ton.Address.parse(owner)).toString(), wallet, `${e.id} ${owner}`);
    assert.equal(NOT.walletCodeHash, DOGS.walletCodeHash); // one shared library cell
    assert.throws(() => derivePinnedJettonWallet(ton, NOT, new ton.Address(-1, Buffer.alloc(32))), /workchain 0/);
  });
  it("generic parser: 9/6/0 decimals, excess precision and junk refused", () => {
    assert.equal(parsePinnedAmount("80000", 9), NOT.jettonCapUnits);
    assert.equal(parsePinnedAmount("0.000000001", 9), 1n);
    assert.equal(parsePinnedAmount(".5", 6), 500_000n);
    assert.equal(parsePinnedAmount("7", 0), 7n);
    for (const [v, d] of [["1.0000000001", 9], ["1.5", 0], ["-1", 9], ["1e3", 9], ["0", 9], ["1234567890123", 9], ["", 9]] as const)
      assert.equal(parsePinnedAmount(v, d), null, v);
  });
  it("sell caps were at most the 25 GRAM buy cap at review reserves", () => {
    // 2026-12-13 reserves: cap * TON reserve / jetton reserve <= 25 GRAM.
    assert.ok(NOT.jettonCapUnits * 8_802_275_652_450n <= 25_000_000_000n * 28_971_861_054_457_548n);
    assert.ok(DOGS.jettonCapUnits * 10_228_248_693_915n <= 25_000_000_000n * 383_818_861_427_325_281n);
  });
});

describe("quote request policy", () => {
  it("caps exact +1 refused; id injection, legacy strings and view-only coins refused", () => {
    const ok = (b: unknown) => parseDedustQuoteRequest(b).ok;
    assert.ok(ok({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "25000000000" }));
    assert.ok(!ok({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "25000000001" }));
    assert.ok(ok({ jettonId: "not", direction: "JETTON_TO_TON", amountUnits: NOT.jettonCapUnits.toString() }));
    assert.ok(!ok({ jettonId: "not", direction: "JETTON_TO_TON", amountUnits: (NOT.jettonCapUnits + 1n).toString() }));
    assert.ok(ok({ jettonId: "dogs", direction: "JETTON_TO_TON", amountUnits: DOGS.jettonCapUnits.toString() }));
    assert.ok(!ok({ jettonId: "dogs", direction: "JETTON_TO_TON", amountUnits: (DOGS.jettonCapUnits + 1n).toString() }));
    for (const bad of [
      { jettonId: NOT.master, direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "NOT", direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "px", direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "usdt", direction: "TON_TO_USDT", amountUnits: "1" }, // stale bundle, clean refusal
      { direction: "TON_TO_JETTON", amountUnits: "1" },
      { jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "1", slippageBps: 101 },
    ]) assert.ok(!ok(bad), JSON.stringify(bad));
    // Address-shaped extra fields are ignored, never honoured.
    const r = parseDedustQuoteRequest({ jettonId: "not", direction: "TON_TO_JETTON", amountUnits: "1", pool: DOGS.pool, master: DOGS.master });
    assert.ok(r.ok && r.request.jettonId === "not" && !("pool" in r.request));
  });
  it("an estimate the signer cannot sign (>= 2^64) is never shown", () => {
    const base = {
      request: { jettonId: "dogs" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 },
      reserveIn: 10_228_248_693_915n, reserveOut: 383_818_861_427_325_281n, assetOut: "jetton" as const,
      amountOut: 37_427_910_817_270n, tradeFee: 2_500_000n, quotedAtMs: 1_000, nowMs: 1_000,
    };
    assert.ok(evaluateDedustQuote(base));
    assert.equal(evaluateDedustQuote({ ...base, reserveOut: 2n ** 80n, amountOut: 2n ** 64n }), null);
  });
});

/** Fake Toncenter for all three pools, real 2026-12-13 reserves/estimates. */
const REAL = {
  usdt: { reserves: [257_073_453_824_574n, 199_801_526_818n], out: 776_435n, fee: 1_000_000n },
  not: { reserves: [8_802_275_652_450n, 28_971_861_054_457_548n], out: 3_282_805_259_061n, fee: 2_500_000n },
  dogs: { reserves: [10_228_248_693_915n, 383_818_861_427_325_281n], out: 37_427_910_817_270n, fee: 2_500_000n },
} as const;
const cell = (c: { toBoc(): Buffer }) => ({ type: "cell", value: c.toBoc().toString("base64") });
const addrCell = (a: string) => cell(ton.beginCell().storeAddress(ton.Address.parse(a)).endCell());
const num = (n: bigint) => ({ type: "num", value: `0x${n.toString(16)}` });
function fakeQuote(over: { pool?: string; assets?: unknown[]; estimateOut?: bigint } = {}) {
  const calls: string[] = [];
  const byAsset = new Map(TRADABLE_JETTONS.map((e) => [assetCell(ton, "jetton", e).toBoc().toString("base64"), e]));
  const nativeSlice = assetCell(ton, "native", USDT).toBoc().toString("base64");
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const json = (v: unknown) => ({ status: 200, json: async () => v });
    if (String(url).includes("getAddressInformation")) return json({ ok: true, result: { state: "active", balance: "0" } });
    const b = JSON.parse(init?.body ?? "{}") as { method: string; address: string; stack: { value?: string }[] };
    calls.push(b.method);
    const entry = TRADABLE_JETTONS.find((e) => e.pool === b.address || e.jettonVault === b.address)
      ?? byAsset.get(b.stack[2]?.value ?? "") ?? byAsset.get(b.stack[0]?.value ?? "") ?? USDT;
    switch (b.method) {
      case "get_pool_address": return json({ exit_code: 0, stack: [addrCell(over.pool ?? entry.pool)] });
      case "get_vault_address": return json({ exit_code: 0, stack: [addrCell(b.stack[0]?.value === nativeSlice ? DEDUST_NATIVE_VAULT : entry.jettonVault)] });
      case "get_assets": return json({ exit_code: 0, stack: over.assets ?? [cell(assetCell(ton, "native", entry)), cell(assetCell(ton, "jetton", entry))] });
      case "is_stable": return json({ exit_code: 0, stack: [num(0n)] });
      case "is_ready": return json({ exit_code: 0, stack: [{ type: "num", value: "-0x1" }] });
      case "get_reserves": return json({ exit_code: 0, stack: REAL[entry.id].reserves.map(num) });
      case "estimate_swap_out": return json({ exit_code: 0, stack: b.stack[0]?.value === nativeSlice
        ? [cell(assetCell(ton, "jetton", entry)), num(over.estimateOut ?? REAL[entry.id].out), num(REAL[entry.id].fee)]
        // NOT sell, constant-product on the real reserves (3,000 NOT, 0.25% fee)
        : [cell(assetCell(ton, "native", entry)), num(909_092_080n), num(7_500_000_000n)] });
      default: return json({ exit_code: 11, stack: [] });
    }
  }) as unknown as typeof fetch;
  return { calls, deps: { fetch: fetchFn, now: 1_700_000_000_000, env: {}, cache: new Map(), sleep: async () => {} } satisfies Deps };
}
const buy = (id: "usdt" | "not" | "dogs") => ({ jettonId: id, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 });

describe("quote server, per entry", () => {
  it("NOT and DOGS quote from real reserves, pinned pool/vault/caps", async () => {
    for (const e of [NOT, DOGS]) {
      const q = await readDedustQuote(fakeQuote().deps, buy(e.id));
      assert.ok(q && q !== "rate-limited", e.id);
      assert.equal(q.jettonId, e.id); assert.equal(q.pool, e.pool); assert.equal(q.vault, DEDUST_NATIVE_VAULT);
      assert.equal(q.amountOut, REAL[e.id].out.toString());
      assert.deepEqual(q.caps, { ton: 25, jettonUnits: e.jettonCapUnits.toString() });
      assert.ok(checkedTradeQuote(q, buy(e.id), 1_700_000_000_000));
      // Pool/vault/id substitution refuses client-side.
      for (const bad of [{ ...q, pool: DOGS.pool === q.pool ? NOT.pool : DOGS.pool }, { ...q, jettonId: "usdt" }, { ...q, caps: { ton: 25, jettonUnits: "1" } }])
        assert.throws(() => checkedTradeQuote(bad, buy(e.id), 1_700_000_000_000), /didn't check out/);
    }
  });
  it("NOT sell uses the jetton vault and reversed reserves", async () => {
    const q = await readDedustQuote(fakeQuote().deps, { jettonId: "not", direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, slippageBps: 50 });
    assert.ok(q && q !== "rate-limited");
    assert.equal(q.vault, NOT.jettonVault);
    assert.equal(q.reserveIn, REAL.not.reserves[1].toString());
    assert.equal(q.amountOut, "909092080");
  });
  it("lying factory pool, another pinned jetton in the pool, lying estimate: no quote", async () => {
    assert.equal(await readDedustQuote(fakeQuote({ pool: DOGS.pool }).deps, buy("not")), null);
    const dogsAssets = [cell(assetCell(ton, "native", NOT)), cell(assetCell(ton, "jetton", DOGS))];
    assert.equal(await readDedustQuote(fakeQuote({ assets: dogsAssets }).deps, buy("not")), null);
    assert.equal(await readDedustQuote(fakeQuote({ estimateOut: 1_000_000_000_000n }).deps, buy("not")), null); // far under spot
  });
  it("identity cache is per entry: warm USDT does not warm NOT", async () => {
    const { calls, deps } = fakeQuote();
    await readDedustQuote(deps, buy("usdt"));
    assert.equal(dedustQuoteCost(deps, 1_700_000_000_000, "usdt"), 6);
    assert.equal(dedustQuoteCost(deps, 1_700_000_000_000, "not"), 11);
    await readDedustQuote(deps, buy("not"));
    assert.equal(calls.filter((c) => c === "get_pool_address").length, 2);
  });
});

describe("signer: SDK fixtures and caps", () => {
  // @dedust/sdk 0.8.7 output captured 2026-12-13 (dummy sender, query 12345,
  // deadline 2000000000); the same harness reproduced the #215 USDT fixture
  // byte-for-byte first. Native + forward are SDK cells; the TEP-74 wrapper
  // is the standard body around the SDK forward.
  it("NOT/DOGS bodies byte-identical to the SDK", () => {
    const cases = [
      [NOT, 3_266_391_233_766n, "957bc9ad7187901ced51137761c4b57a21bfa6addac301404a6ff8e5147fee9b",
        3_000_000_000_000n, 900_000_000n, "0756db64795a494ae0ba46b3089763973069623bee60ab547f0dc08759ca53c8", "e49263cc30f5319450918a2fbf917c0cdcb9d8f99debea630660bc4a8c50e593"],
      [DOGS, 37_240_771_266_133n, "1c730e43d3eabc59f034873d9ff66834facf684e57c109f427c65372eb945f86",
        30_000_000_000_000n, 790_000_000n, "247303b40d5a2eb84bdf00af5fb1a53ef94e7ac37e3f03c3d9ea39ee3ccee420", "c49811d2bc7d73e4baecb9ffd8128f9cc30c4647151304c6b2bf247fddbc66a2"],
    ] as const;
    for (const [e, limit, nativeHash, sellIn, sellLimit, fwdHash, bodyHash] of cases) {
      const n = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, minimumOut: limit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(n.body.hash().toString("hex"), nativeHash, e.id);
      const j = dedustSwapBody(ton, ton.Address.parse(DUMMY), e, { direction: "JETTON_TO_TON", amountIn: sellIn, minimumOut: sellLimit, queryId: 12345n, deadline: 2_000_000_000 });
      assert.equal(j.forward!.hash().toString("hex"), fwdHash, e.id);
      assert.equal(j.body.hash().toString("hex"), bodyHash, e.id);
    }
  });
  const key = new Uint8Array(32).fill(1);
  const NOW = 2_000_000_000 - 240;
  const realNow = Date.now;
  before(() => { Date.now = () => NOW * 1000; });
  after(() => { Date.now = realNow; });
  const base = { jettonId: "not" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, estimatedOut: 3_282_805_259_061n, slippageBps: 50, queryId: 42n, seqno: 3, validUntil: NOW + 120, deadline: NOW + 240, deploy: false };
  it("caps exact +1 refused both coins/directions; unknown id and address refused", async () => {
    assert.ok((await signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_000n })).boc);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_001n }), /25 GRAM/);
    for (const e of [NOT, DOGS]) {
      const sell = { ...base, jettonId: e.id, direction: "JETTON_TO_TON" as const, estimatedOut: 20_000_000_000n };
      assert.ok((await signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits })).boc, e.id);
      await assert.rejects(signDedustTradeWithKey(key, { ...sell, amountIn: e.jettonCapUnits + 1n }), new RegExp(e.symbol));
    }
    await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: "px" as never }), /Only GRAM with/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, jettonId: NOT.master as never }), /Only GRAM with/);
  });
  it("sell signs to the OWN locally derived wallet, fixed attach, own recipient", async () => {
    const own = (await tonConnectAccountWithKey(key)).friendly;
    const s = await signDedustTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: 3_000_000_000_000n, estimatedOut: 900_000_000n });
    assert.equal(s.destination, derivePinnedJettonWallet(ton, NOT, ton.Address.parse(own)).toString());
    assert.equal(s.valueNano, "300000000");
    assert.equal(s.minimumOut, "895500000");
  });
});

describe("client, balance action, market", () => {
  it("confirmation: refund shape and payout-without-drop never settle", () => {
    const b = { outer: "confirmed" as const, direction: "JETTON_TO_TON" as const, amountIn: 3_000_000_000_000n, minimumOut: 895_500_000n, beforeJettonUnits: 5_000_000_000_000n, currentJettonUnits: 5_000_000_000_000n, payout: false, deadlineSeconds: 2_000, nowSeconds: 1_500 };
    assert.equal(tradeConfirmation({ ...b, nowSeconds: 2_001 }), "unknown");
    assert.equal(tradeConfirmation({ ...b, payout: true }), "pending");
    assert.equal(tradeConfirmation({ ...b, payout: true, currentJettonUnits: 2_000_000_000_000n }), "confirmed");
  });
  it("id injection and non-Telegram refuse before any call; undeployed sell refuses", async () => {
    let calls = 0;
    const deps = {
      api: async (body: Record<string, unknown>) => {
        calls++;
        return body.action === "state"
          ? { state: "active", balanceNano: "10000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: null }
          : { jettonWallet: DUMMY, units: "0", deployed: false, id: body.id };
      },
      quoteApi: async () => { calls++; return {}; },
      launch: async () => ({ state: "verified" as const, user: null, startParam: null }),
    };
    await assert.rejects(prepareDedustTrade({ from: DUMMY, jettonId: NOT.master as never, direction: "TON_TO_JETTON", amountIn: 1n, slippageBps: 50 }, deps), /Only GRAM with/);
    assert.equal(calls, 0);
    await assert.rejects(
      prepareDedustTrade({ from: DUMMY, jettonId: "not", direction: "TON_TO_JETTON", amountIn: 1n, slippageBps: 50 },
        { ...deps, launch: async () => ({ state: "absent" as const, user: null, startParam: null }) }), /inside Telegram only/);
    assert.equal(calls, 0);
    await assert.rejects(prepareDedustTrade({ from: DUMMY, jettonId: "not", direction: "JETTON_TO_TON", amountIn: 1_000_000_000n, slippageBps: 50 }, deps), /Not enough NOT/);
  });
  it("jetton balance action: id only before budget, undeployed proven zero, lying RPC closed", async () => {
    setRateStore(new FakeRateStore());
    const owner = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
    const jw = derivePinnedJettonWallet(ton, NOT, ton.Address.parse(owner)).toString();
    let upstream = 0; let named = jw;
    const fetchFn = (async (url: string, init?: { body?: string }) => {
      upstream++;
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (String(url).includes("getAddressInformation")) return json({ ok: true, result: { state: "uninitialized", balance: "0", last_transaction_id: { lt: "0" }, sync_utime: 1 } });
      const b = JSON.parse(init?.body ?? "{}") as { method: string; address: string };
      assert.equal(b.address, NOT.master);
      return json({ exit_code: 0, stack: [addrCell(named)] });
    }) as unknown as typeof fetch;
    const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-send", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body) });
    const deps = { fetch: fetchFn, env: {}, sleep: async () => {} };
    for (const bad of [NOT.master, "px", "NOT", 1, null])
      assert.equal((await handleTonSend(req({ action: "jetton", id: bad, address: owner }), deps)).status, 400);
    assert.equal(upstream, 0);
    const ok = await handleTonSend(req({ action: "jetton", id: "not", address: owner }), deps);
    assert.deepEqual(await ok.json(), { jettonWallet: jw, units: "0", deployed: false, id: "not" });
    named = DUMMY;
    assert.equal((await handleTonSend(req({ action: "jetton", id: "not", address: owner }), deps)).status, 502);
    setRateStore(null);
  });
  it("Market: pinned identity trades, copycats and feed pools stay prices-only", () => {
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: NOT.master }), "not");
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: ton.Address.parse(DOGS.master).toString({ bounceable: false }) }), "dogs");
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: NOT.pool }), null); // a pool is not a master
    assert.equal(tradableJettonIdForCoin({ network: "ton", address: DUMMY }), null); // copycat, whatever its symbol
    assert.equal(tradableJettonIdForCoin({ network: "sol", address: NOT.master }), null);
    assert.match(jettonSheetCopy({ network: "ton", address: NOT.master }), /thin, volatile/);
    assert.match(jettonSheetCopy({ network: "ton", address: DUMMY }), /Prices only/);
  });
  it("Home: no standalone black USDT row; USDT balance and Send live in the holdings list", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    // The old hardcoded row is gone; one mapped holdings list covers the table.
    assert.doesNotMatch(home, /data-testid="ton-usdt-row"/);
    assert.match(home, /TRADABLE_JETTONS\.map/);
    assert.doesNotMatch(home, /TRADABLE_JETTONS\.filter\(\(e\) => e\.id !== "usdt"\)\.map/);
    // Zero USDT still shows (balance from usdtWallet, no nonzero filter) and
    // Send plus the gold Trade entry stay reachable.
    assert.match(home, /e\.id === "usdt" \? usdtWallet/);
    assert.match(home, /data-testid="ton-usdt-send-entry"/);
    assert.match(home, /data-testid="ton-trade-entry"/);
    assert.match(home, /setSendingUsdt\(true\)/);
  });
  it("budget: uncached cold Home + prepare + execute + one charged retry fits the per-IP minute", () => {
    // Review 2026-12-13 blocking case, summed from the real charge table
    // every route imports (asserted below), not copied literals. Automatic
    // cold Home only: NOT/DOGS are behind a Show tap, so no jettonWallet
    // read for them here. Confirm polls are after the broadcast; a denied
    // poll reads pending and polls again, it cannot unsend or mislabel it.
    const c = TONCENTER_COST;
    const home = c.chainBalance + c.history + c.jettonWallet /* USDT */ +
      (c.jettonsBase + PINNED_JETTONS.length) + c.balanceGraphDay;
    const prepare = c.state + c.jettonWallet + dedustQuoteCost({ cache: new Map() }, 1_700_000_000_000, "not");
    const execute = c.state + c.jettonWallet + c.dedustQuoteWarm + c.fee + c.broadcast;
    const perIp = toncenterBudgetOps("send", 1, {}, "203.0.113.7")
      .find((o) => o.key === "upstream:toncenter:ip:203.0.113.7" && o.windowMs === 60_000)!;
    assert.equal(home, 27); // #218: chainBalance charges 3 (call + two retries), not 1
    assert.equal(prepare, 16);
    assert.equal(execute, 13);
    assert.equal(home + prepare + execute + c.retry, 57);
    assert.ok(home + prepare + execute + c.retry < perIp.limit,
      `${home}+${prepare}+${execute}+${c.retry} must stay under ${perIp.limit}/min`);
    // The old auto-read of both rows is exactly what broke it.
    assert.ok(home + 2 * c.jettonWallet + prepare + execute + c.retry > perIp.limit);
    for (const [file, names] of [
      ["./chain-balance.server.ts", ["chainBalance"]],
      ["./ton-history.server.ts", ["history"]],
      ["./ton-jettons.server.ts", ["jettonsBase"]],
      ["../telegram/ton-balance-history.server.ts", ["balanceGraphDay", "balanceGraph"]],
      ["./ton-send.server.ts", ["state", "fee", "broadcast", "confirm", "jettonWallet", "retry"]],
      ["./dedust-quote.server.ts", ["dedustQuoteWarm", "dedustQuoteCold", "retry"]],
    ] as const) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const n of names) assert.match(src, new RegExp(`TONCENTER_COST\\.${n}\\b`), `${file} charges ${n}`);
    }
    const homeSrc = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(homeSrc, /fetchPinnedJettonWallet/, "no auto NOT/DOGS read on mount");
    assert.match(homeSrc, /loadPinnedHolding/);
    assert.match(homeSrc, /ton-\$\{e\.id\}-show/);
  });
  it("holdings session cache: one read per wallet+asset, failures and USDT never cached, signing read stays fresh", async () => {
    const owner = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
    clearPinnedHoldings(owner); clearPinnedHoldings(DUMMY);
    let calls = 0; let fail = false;
    const api = async (body: Record<string, unknown>) => {
      calls++;
      if (fail) throw new Error("429");
      return { jettonWallet: DUMMY, units: "5", deployed: true, id: body.id };
    };
    assert.equal((await loadPinnedHolding("not", owner, api))?.units, "5");
    assert.equal((await loadPinnedHolding("not", owner, api))?.units, "5");
    assert.equal(calls, 1, "session hit costs no budget");
    await loadPinnedHolding("not", DUMMY, api);
    assert.equal(calls, 2, "another wallet is another read");
    assert.equal(await loadPinnedHolding("usdt", owner, api), null);
    assert.equal(calls, 2, "sendable USDT never comes from the display cache");
    fail = true;
    assert.equal(await loadPinnedHolding("dogs", owner, api), null);
    assert.equal(cachedPinnedHolding("dogs", owner), undefined, "failure is never cached as a balance");
    fail = false;
    assert.ok(await loadPinnedHolding("dogs", owner, api));
    // The signing-path read ignores the cache entirely.
    const before = calls;
    await fetchPinnedJettonWallet("not", owner, api);
    assert.equal(calls, before + 1);
    clearPinnedHoldings(owner);
    assert.equal(cachedPinnedHolding("not", owner), undefined);
    assert.ok(cachedPinnedHolding("not", DUMMY), "refresh clears only its own wallet");
    clearPinnedHoldings(DUMMY);
  });
  it("Jetton Check: NOT gets registry identity but no USDT exemptions", () => {
    const json = { jetton_masters: [{ address: tonAddressIdentity(NOT.master), total_supply: "102452655868343930134", mintable: true, admin_address: null, jetton_content: {} }], metadata: {} };
    const p = parseJettonMaster(json, NOT.master)!;
    assert.equal(p.symbol, "NOT"); assert.equal(p.decimals, 9); assert.equal(p.officialPinned, false);
  });
});
