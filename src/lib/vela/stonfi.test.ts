// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** STON.fi v2.2 CP: contract math, official SDK snapshot vectors A-C, fake
 *  Toncenter/simulate server, signer refusals, confirmation. No network/funds. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { STONFI_FEE_ADDRESS, dedustJetton, stonfiJetton, tradableJetton } from "./mainnet-core.ts";
import { derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";
import { evaluateStonfiQuote, evaluateStonfiQuoteResult, parseStonfiQuoteRequest, stonfiMath, stonfiSimulateAgrees } from "./stonfi-quote.ts";
import { readFileSync } from "node:fs";
import { parseDedustQuoteRequest } from "./dedust-quote.ts";
import { checkSimulate, checkStonfiIdentity, readStonfiQuote } from "./stonfi-quote.server.ts";
import { TON_CODE_BOC_BY_ADDRESS } from "./ton-code-hash-fixtures.ts";
import { signDedustTradeWithKey, signStonfiTradeWithKey, stonfiJettonBodyCell, stonfiPtonBodyCell, stonfiSwapBody, stonfiSwapPayloadCell } from "./mainnet-multichain.ts";
import { checkedTradeQuote, executeDedustTrade, prepareDedustTrade, stonfiTonPayout } from "./ton-trade-client.ts";
import { createSendLocks } from "./ton-send-lock.ts";
import { TONCENTER_COST } from "../upstream-budget.server.ts";

const MAJOR = stonfiJetton("major")!;
const RES = { major: [2040184032290275n, 45869569820775n], storm: [37979159045813635n, 97402423315160n], px: [3133613889687939n, 23242610388734n] } as const;

describe("pins and derivation", () => {
  it("status4 router + undeployed vectors (live get_wallet_address 2026-12-13); same cell as NOT", () => {
    const owners = ["UQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAZAm", "UQAREREREREREREREREREREREREREREREREREREREREREbvW"];
    const expected: Record<string, string[]> = {
      major: ["EQBTLJM5cZbwLKMl72MH9xfC5dNgspFK7E_TqXC4S8FfjpUU", "EQBeHWh5DsiGN6TuJsYTmCwQCLKDfT0Y39tyTzac9L7ootST"],
      storm: ["EQAoqvS6WMZbOKihRvFNuVU0nRA0xRG2L2t5-KnzO3TPk91g", "EQAr0sV7Ylf9xsDe0ykMd8Fq9dPz_aMSeAyQy7wCh1_OhsMN"],
      px: ["EQDLFVf2gX0ex7IOM5rRSzZ-Tjvmcymy7mWsR1p6KVlAl5FZ", "EQDwKA0I5FuXkEiiETXIE2tXvPDBo7jdDoPE6WZujZMFyBsN"],
    };
    for (const id of ["major", "storm", "px"]) {
      const e = stonfiJetton(id)!;
      assert.equal(e.walletCodeHash, tradableJetton("not")!.walletCodeHash);
      assert.equal(derivePinnedJettonWallet(ton, e, ton.Address.parse(e.router)).toString(), e.routerJettonWallet);
      owners.forEach((o, i) => assert.equal(derivePinnedJettonWallet(ton, e, ton.Address.parse(o)).toString(), expected[id]![i]));
      assert.equal(dedustJetton(id), null);
    }
    assert.equal(stonfiJetton("usdt"), null);
    assert.equal(ton.Address.parse(STONFI_FEE_ADDRESS).workChain, 0);
  });
});

describe("math and request", () => {
  it("FunC worked examples exact, ceil output fees", () => {
    assert.deepEqual(stonfiMath({ amountIn: 1_000_000_000n, reserveIn: 100_000_000_000n, reserveOut: 4_000_000_000_000n, lpFeeBps: 70, protocolFeeBps: 30 }),
      { baseOut: 39329458477n, protocolFee: 117988376n, solportalFee: 196647293n, amountOut: 39014822808n });
    assert.deepEqual(stonfiMath({ amountIn: 1000n, reserveIn: 1_000_000n, reserveOut: 1_000_000n, lpFeeBps: 70, protocolFeeBps: 30 }),
      { baseOut: 992n, protocolFee: 3n, solportalFee: 5n, amountOut: 984n });
  });
  it("caps exact+1, cross-venue refusal, reserve guard, changed fees", () => {
    for (const id of ["major", "storm", "px"] as const) {
      const e = stonfiJetton(id)!;
      assert.ok(parseStonfiQuoteRequest({ jettonId: id, direction: "JETTON_TO_TON", amountUnits: e.jettonCapUnits.toString() }).ok);
      assert.equal(parseStonfiQuoteRequest({ jettonId: id, direction: "JETTON_TO_TON", amountUnits: (e.jettonCapUnits + 1n).toString() }).ok, false);
      assert.equal(parseDedustQuoteRequest({ jettonId: id, direction: "TON_TO_JETTON", amountUnits: "1" }).ok, false);
    }
    assert.equal(parseStonfiQuoteRequest({ jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1" }).ok, false);
    assert.equal(parseStonfiQuoteRequest({ jettonId: "major", direction: "TON_TO_JETTON", amountUnits: "25000000001" }).ok, false);
    const req = { jettonId: "major" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
    assert.ok(evaluateStonfiQuote({ request: req, reserveIn: RES.major[1], reserveOut: RES.major[0], lpFeeBps: 70, protocolFeeBps: 30, quotedAtMs: 1000, nowMs: 1000 }));
    assert.equal(evaluateStonfiQuote({ request: req, reserveIn: 50_000_000_000n, reserveOut: RES.major[0], lpFeeBps: 70, protocolFeeBps: 30, quotedAtMs: 1000, nowMs: 1000 }), null);
    assert.equal(evaluateStonfiQuote({ request: req, reserveIn: RES.major[1], reserveOut: RES.major[0], lpFeeBps: 71, protocolFeeBps: 30, quotedAtMs: 1000, nowMs: 1000 }), null);
    assert.ok(stonfiSimulateAgrees(1_000_000n, 1_001_000n)); assert.equal(stonfiSimulateAgrees(1_000_000n, 1_002_000n), false);
  });
});

describe("SDK snapshot vectors A-C, then pinned 50 bps", () => {
  const user = ton.Address.parse("UQAQnxLqlX2B6w4jQzzzPWA8eyWZVZBz6Y0D_8noARLOaEAn");
  const payload = (wallet: string, min: bigint) => stonfiSwapPayloadCell(ton, {
    tokenWallet1: ton.Address.parse(wallet), refund: user, excesses: user, deadline: 900,
    minimumOut: min, receiver: user, refFeeBps: 10, refAddress: user,
  });
  it("byte-for-byte (official SDK base64 snapshots, commit 68be96d; research-file hex B/C were corrupted)", () => {
    assert.equal(payload("kQB_TOJSB7q3-Jm1O8s0jKFtqLElZDPjATs5uJGsujcjznq3", 900_000_000n).toBoc().toString("base64"),
      "te6cckEBAgEAwQAB4WZk3iqAD+mcSkD3Vv8TNqd5ZpGULbUWJKyGfGAnZzcSNZdG5HnQAEJ8S6pV9gesOI0M88z1gPHslmVWQc+mNA//J6AESzmiAAhPiXVKvsD1hxGhnnmesB49ksyqyDn0xoH/5PQAiWc0AAAAAAAAAcJAAQCVQ1pOkAgAIT4l1Sr7A9YcRoZ55nrAePZLMqsg59MaB/+T0AIlnNAAAAVAAQnxLqlX2B6w4jQzzzPWA8eyWZVZBz6Y0D/8noARLOaIZMcmAw==");
    assert.equal(stonfiPtonBodyCell(ton, { queryId: 0n, amountIn: 500_000_000n, refund: user, payload: payload("EQBw6tuHsnMXTz92pz820zdTZmRYUN-grIrGLWVMadGes4-9", 200_000_000n) }).toBoc().toString("base64"),
      "te6cckEBAwEA9gABZAHzg10AAAAAAAAAAEHc1lAIACE+JdUq+wPWHEaGeeZ6wHj2SzKrIOfTGgf/k9ACJZzRAQHhZmTeKoAOHVtw9k5i6efu1Ofm2mbqbMyLChv0FZFYxaypjToz1nAAQnxLqlX2B6w4jQzzzPWA8eyWZVZBz6Y0D/8noARLOaIACE+JdUq+wPWHEaGeeZ6wHj2SzKrIOfTGgf/k9ACJZzQAAAAAAAABwkACAJVAvrwgCAAhPiXVKvsD1hxGhnnmesB49ksyqyDn0xoH/5PQAiWc0AAABUABCfEuqVfYHrDiNDPPM9YDx7JZlVkHPpjQP/yegBEs5ohVpNSt");
    assert.equal(stonfiJettonBodyCell(ton, { queryId: 0n, amountIn: 500_000_000n, router: ton.Address.parse("kQALh-JBBIKK7gr0o4AVf9JZnEsFndqO0qTCyT-D-yBsWk0v"), own: user, payload: payload("EQBbJjnahBMGbMUJwhAXLn8BiigcGXMJhSC0l7DBhdYABqox", 200_000_000n) }).toBoc().toString("base64"),
      "te6cckECAwEAARwAAbAPin6lAAAAAAAAAABB3NZQCAAXD8SCCQUV3BXpRwAq/6SzOJYLO7UdpUmFkn8H9kDYtQAEJ8S6pV9gesOI0M88z1gPHslmVWQc+mNA//J6AESzmggcnDgBAQHhZmTeKoALZMc7UIJgzZihOEIC5c/gMUUDgy5hMKQWkvYYMLrAANAAQnxLqlX2B6w4jQzzzPWA8eyWZVZBz6Y0D/8noARLOaIACE+JdUq+wPWHEaGeeZ6wHj2SzKrIOfTGgf/k9ACJZzQAAAAAAAABwkACAJVAvrwgCAAhPiXVKvsD1hxGhnnmesB49ksyqyDn0xoH/5PQAiWc0AAABUABCfEuqVfYHrDiNDPPM9YDx7JZlVkHPpjQP/yegBEs5ogE0oBQ");
  });
  it("production body parses back: 50 bps, pinned fee, own recipient, no trailing", () => {
    const body = stonfiSwapBody(ton, user, MAJOR, { direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, minimumOut: 123n, queryId: 42n, deadline: 999 });
    const s = body.beginParse();
    assert.equal(s.loadUint(32), 0x01f3835d); assert.equal(s.loadUintBig(64), 42n); assert.equal(s.loadCoins(), 1_000_000_000n);
    assert.equal(s.loadAddress().toString(), user.toString()); assert.equal(s.loadBit(), true);
    const p = s.loadRef().beginParse();
    assert.equal(p.loadUint(32), 0x6664de2a);
    assert.equal(p.loadAddress().toString(), MAJOR.routerJettonWallet);
    assert.equal(p.loadAddress().toString(), user.toString()); assert.equal(p.loadAddress().toString(), user.toString());
    assert.equal(p.loadUintBig(64), 999n);
    const r = p.loadRef().beginParse();
    assert.equal(r.loadCoins(), 123n); assert.equal(r.loadAddress().toString(), user.toString());
    assert.equal(r.loadCoins(), 0n); assert.equal(r.loadBit(), false); assert.equal(r.loadCoins(), 0n); assert.equal(r.loadBit(), false);
    assert.equal(r.loadUint(16), 50);
    assert.equal(r.loadAddress().toRawString(), ton.Address.parse(STONFI_FEE_ADDRESS).toRawString());
    assert.equal(r.remainingBits + r.remainingRefs + p.remainingBits + p.remainingRefs + s.remainingBits + s.remainingRefs, 0);
  });
});

const cell = (c: { toBoc(): Buffer }) => ({ type: "cell", value: c.toBoc().toString("base64") });
const addr = (a: string) => cell(ton.beginCell().storeAddress(ton.Address.parse(a)).endCell());
const num = (n: bigint | number) => ({ type: "num", value: `0x${BigInt(n).toString(16)}` });
function fakeServer(over: { type?: string; locked?: bigint; lp?: number; sim?: Record<string, unknown>; ask?: string } = {}) {
  const req = { jettonId: "major" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
  const local = evaluateStonfiQuote({ request: req, reserveIn: RES.major[1], reserveOut: RES.major[0], lpFeeBps: 70, protocolFeeBps: 30, quotedAtMs: 1000, nowMs: 1000 })!;
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const json = (v: unknown) => ({ status: 200, ok: true, json: async () => v });
    if (String(url).includes("getAddressInformation")) {
      calls.push("getAddressInformation");
      return json({ ok: true, result: { state: "active", code: TON_CODE_BOC_BY_ADDRESS[new URL(String(url)).searchParams.get("address") ?? ""] } });
    }
    if (String(url).includes("api.ston.fi")) { calls.push("simulate"); return json({
      offer_address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", ask_address: MAJOR.master,
      offer_jetton_wallet: MAJOR.routerPtonWallet, ask_jetton_wallet: MAJOR.routerJettonWallet,
      router_address: MAJOR.router, pool_address: MAJOR.pool, offer_units: "1000000000",
      ask_units: over.ask ?? local.amountOut,
      router: { address: MAJOR.router, major_version: 2, minor_version: 2, router_type: "ConstantProduct", is_locked: false,
        pton_master_address: "EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S", pton_wallet_address: MAJOR.routerPtonWallet },
      ...over.sim,
    }); }
    const b = JSON.parse(init?.body ?? "{}") as { method: string };
    calls.push(b.method);
    if (b.method === "get_pool_type") return json({ exit_code: 0, stack: [cell(ton.beginCell().storeStringTail(over.type ?? "constant_product").endCell())] });
    return json({ exit_code: 0, stack: [num(over.locked ?? 0n), addr(MAJOR.router), num(1n), num(RES.major[0]), num(RES.major[1]),
      addr(MAJOR.routerJettonWallet), addr(MAJOR.routerPtonWallet), num(over.lp ?? 70), num(30), addr(MAJOR.router), num(0n), num(0n)] });
  }) as unknown as typeof fetch;
  return { req, local, calls, deps: { fetch: fetchFn, now: 1000, env: {} } };
}

describe("quote server", () => {
  it("pinned quote; weighted/locked/fee-changed/wrong pool/lying simulate refuse", async () => {
    const f = fakeServer();
    const q = await readStonfiQuote(f.deps, f.req);
    assert.ok(q && q !== "rate-limited" && q !== "thin" && q !== "sell-cap" && q !== "code-changed"); assert.equal(q.amountOut, f.local.amountOut);
    assert.deepEqual(f.calls, ["getAddressInformation", "getAddressInformation", "getAddressInformation", "get_pool_type", "get_pool_data", "simulate"], "v2.2: router/pool/master code first, 5 Toncenter + simulate");
    assert.ok(checkedTradeQuote(q, f.req, 1000));
    assert.throws(() => checkedTradeQuote({ ...q, amountOut: "1" }, f.req, 1000), /didn't check out/);
    for (const bad of [fakeServer({ type: "weighted_const_product" }), fakeServer({ locked: 1n }), fakeServer({ lp: 71 }),
      fakeServer({ sim: { pool_address: MAJOR.router } }), fakeServer({ sim: { router_address: MAJOR.pool } }),
      fakeServer({ ask: "1000" })])
      assert.equal(await readStonfiQuote(bad.deps, bad.req), null);
    assert.equal(TONCENTER_COST.stonfiQuote, 5); assert.equal(TONCENTER_COST.stonfiQuoteV21, 7);
  });
});

describe("signer and confirmation", () => {
  it("caps, cross-venue, query bound; caller has no fee/pool/recipient field", async () => {
    const key = new Uint8Array(32).fill(7);
    const now = Math.floor(Date.now() / 1000);
    const base = { jettonId: "major" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, estimatedOut: 43_000_000_000n, slippageBps: 50, queryId: 42n, seqno: 1, validUntil: now + 60, deadline: now + 180, deploy: false };
    const signed = await signStonfiTradeWithKey(key, base);
    assert.equal(signed.destination, MAJOR.routerPtonWallet); assert.equal(signed.valueNano, "1310000000");
    await assert.rejects(signStonfiTradeWithKey(key, { ...base, amountIn: 25_000_000_001n }), /25 GRAM/);
    await assert.rejects(signStonfiTradeWithKey(key, { ...base, jettonId: "usdt" as never }), /STON\.fi/);
    await assert.rejects(signDedustTradeWithKey(key, base), /Only GRAM with/);
    await assert.rejects(signStonfiTradeWithKey(key, { ...base, queryId: 2n ** 63n }), /query/);
    await assert.rejects(signStonfiTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: MAJOR.jettonCapUnits + 1n }), /1,100 MAJOR/);
  });
  it("payout bound to pTON wallet+op+query+minimum; refund/excess never confirms", () => {
    const tx = (inOver: Record<string, unknown> = {}) => ({ lt: "12", hash: "b".repeat(64), inBodyHash: null, outs: [],
      inMsg: { source: MAJOR.routerPtonWallet, valueNano: "4408937422", opcode: 0x01f3835d, queryId: "42", ...inOver } });
    assert.ok(stonfiTonPayout([tx()], "11", 42n, 4_173_288_773n, MAJOR.routerPtonWallet));
    for (const bad of [tx({ opcode: 0xd53276db }), tx({ source: MAJOR.routerJettonWallet }), tx({ queryId: "43" }), tx({ valueNano: "100" })])
      assert.equal(stonfiTonPayout([bad], "11", 42n, 4_173_288_773n, MAJOR.routerPtonWallet), null);
  });
  it("unknown broadcasts once and never resends", async () => {
    const f = fakeServer();
    const quote = await readStonfiQuote(f.deps, f.req);
    assert.ok(quote && quote !== "rate-limited" && quote !== "thin" && quote !== "sell-cap" && quote !== "code-changed");
    let now = 1000; let broadcasts = 0;
    const lockStore = new Map<string, string>();
    const deps = {
      locks: createSendLocks(() => ({
        getItem: (k: string) => lockStore.get(k) ?? null,
        setItem: (k: string, v: string) => void lockStore.set(k, v),
        removeItem: (k: string) => void lockStore.delete(k),
      })),
      api: async (body: Record<string, unknown>) => {
        if (body.action === "state") return { state: "active", balanceNano: "10000000000", seqno: 3, lastLt: "10", syncUtime: 1000, destinationState: null };
        if (body.action === "jetton") return { id: body.id, jettonWallet: "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RPp", units: "0", deployed: true };
        if (body.action === "fee") return { feeNano: "5000000" };
        if (body.action === "broadcast") { broadcasts++; return { outcome: "unknown" }; }
        return { seqno: null, txs: [], windowComplete: false, balanceNano: null };
      },
      quoteApi: async () => quote,
      sign: async () => ({ boc: "B", estimateBody: "U", bodyHash: "c".repeat(64), initCode: null, initData: null,
        from: "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm", destination: MAJOR.routerPtonWallet, valueNano: "1310000000", minimumOut: quote.minimumOut }),
      sleep: async (ms: number) => { now += ms / 1000; }, nowSeconds: () => now, nowMs: () => 1000, queryId: () => 42n,
      launch: async () => ({ state: "verified" as const, user: null, startParam: null }),
    };
    const prepared = await prepareDedustTrade({ from: "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm", ...f.req }, deps as never);
    assert.equal((await executeDedustTrade(prepared, deps as never)).status, "unknown");
    assert.equal(broadcasts, 1);
  });
});

describe("VOLYA v2.1 noprovision", () => {
  const V = stonfiJetton("volya")!;
  it("wallet vectors, caps and live math", () => {
    assert.equal(derivePinnedJettonWallet(ton, V, ton.Address.parse(V.router)).toString(), V.routerJettonWallet);
    assert.equal(derivePinnedJettonWallet(ton, V, ton.Address.parse("UQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAZAm")).toString(), "EQB1rcYwTs6zZQFymBPF3MaCYsP84N3caFhubEBA6VwgOYqr");
    assert.equal(derivePinnedJettonWallet(ton, V, ton.Address.parse("UQAREREREREREREREREREREREREREREREREREREREREREbvW")).toString(), "EQCrep_ulzD7XfErOKMgRHHfZsfexJoadU_fV3x0dFlUmIDo");
    assert.throws(() => derivePinnedJettonWallet(ton, { ...V, walletLayout: "junk" as never }, ton.Address.parse(V.router)), /Unknown/);
    assert.ok(parseStonfiQuoteRequest({jettonId:"volya",direction:"JETTON_TO_TON",amountUnits:V.jettonCapUnits.toString()}).ok);
    assert.equal(parseStonfiQuoteRequest({jettonId:"volya",direction:"JETTON_TO_TON",amountUnits:(V.jettonCapUnits+1n).toString()}).ok,false);
    const reserves={reserveIn:136580308539319320n,reserveOut:2646313082652n,lpFeeBps:20,protocolFeeBps:10,quotedAtMs:1000,nowMs:1000};
    assert.ok(evaluateStonfiQuote({request:{jettonId:"volya",direction:"JETTON_TO_TON",amountIn:50000000000000n,slippageBps:50},...reserves}));
    const over={request:{jettonId:"volya" as const,direction:"JETTON_TO_TON" as const,amountIn:1200000000000000n,slippageBps:50},reserveIn:1000000000000000000n,reserveOut:100000000000000n,lpFeeBps:20,protocolFeeBps:10,quotedAtMs:1000,nowMs:1000};
    assert.equal(evaluateStonfiQuoteResult(over),"sell-cap","v2.1 sell estimate over 25 GRAM is named, not a generic outage");
    assert.equal(evaluateStonfiQuote(over),null,"client wrapper fails closed: a sell-cap answer is no quote");
    // B-M2: v2.2 sells are capped too; buys never sell-cap.
    const v22=evaluateStonfiQuoteResult({request:{jettonId:"major",direction:"JETTON_TO_TON",amountIn:1000000000000n,slippageBps:50},reserveIn:1000000000000000n,reserveOut:100000000000000n,lpFeeBps:70,protocolFeeBps:30,quotedAtMs:1000,nowMs:1000});
    assert.equal(v22,"sell-cap");
    assert.notEqual(evaluateStonfiQuoteResult({request:{jettonId:"volya",direction:"TON_TO_JETTON",amountIn:1000000000n,slippageBps:50},reserveIn:2646313082652n,reserveOut:136580308539319320n,lpFeeBps:20,protocolFeeBps:10,quotedAtMs:1000,nowMs:1000}),"sell-cap");
    // Server wiring (the real v2.1 code hashes cannot be faked here): the
    // named result propagates as a 400 beta cap, before any simulate.
    const server=readFileSync(new URL("./stonfi-quote.server.ts",import.meta.url),"utf8");
    assert.match(server,/evaluateStonfiQuoteResult/);
    assert.match(server,/if \(quote === "sell-cap"\) return "sell-cap"; \/\/ named beta cap; no simulate/);
    assert.match(server,/quote === "sell-cap"\) return json\(\{ error: `Beta cap: up to \$\{DEDUST_TRADE_CAP_TON\} GRAM estimated receive per .* sell\. Try a smaller amount\. Nothing was sent\.` \}, 400\)/);
    assert.equal(stonfiMath({amountIn:1000000000n,reserveIn:2646313082652n,reserveOut:136580308539319320n,lpFeeBps:20,protocolFeeBps:10})!.amountOut,51179971225359n);
  });
  it("fresh identity exact; changed code/version/LP and simulate minor refuse", async () => {
    const rc=ton.beginCell().storeUint(1,8).endCell(), pc=ton.beginCell().storeUint(2,8).endCell(), mc=ton.beginCell().storeUint(3,8).endCell();
    const entry={...V,masterCodeHash:mc.hash().toString("hex"),stonfiRouter:{version:"2.1-noprovision" as const,major:2 as const,minor:1 as const,routerCodeHash:rc.hash().toString("hex"),poolCodeHash:pc.hash().toString("hex")}};
    const fake=(over:Record<string,unknown>={})=>({env:{},fetch:(async(url:string,init?:{body?:string})=>{
      const json=(v:unknown)=>({status:200,ok:true,json:async()=>v});
      if(String(url).includes("getAddressInformation")){const a=new URL(String(url)).searchParams.get("address");const c=a===V.router?(over.routerCode??rc):a===V.pool?(over.poolCode??pc):a===V.master?(over.masterCode??mc):undefined;return json({ok:true,result:{state:over.state??"active",code:c instanceof Object?(c as {toBoc():Buffer}).toBoc().toString("base64"):undefined}})}
      const b=JSON.parse(init?.body??"{}");
      if(b.method==="get_router_version")return json({exit_code:0,stack:over.version??[num(2n),num(1n),cell(ton.beginCell().storeStringTail("noprovision").endCell())]});
      if(b.method==="get_liquidity_provision_disabled")return json({exit_code:0,stack:over.lp??[{type:"num",value:"-0x1"}]});
      throw new Error("unknown call "+b.method);
    }) as unknown as typeof fetch});
    assert.equal(await checkStonfiIdentity(fake(),ton,entry),true);
    // A valid different cell at any of the three positions is the named change.
    for(const bad of [{routerCode:pc},{poolCode:rc},{masterCode:rc}])
      assert.equal(await checkStonfiIdentity(fake(bad),ton,entry),"code-changed");
    // Frozen, or a changed getter under unchanged code, is unavailable.
    for(const bad of [{state:"frozen"},{version:[num(2n),num(2n),cell(ton.beginCell().storeStringTail("release").endCell())]},{lp:[num(0n)]},{lp:[]}])
      assert.equal(await checkStonfiIdentity(fake(bad),ton,entry),null);
    const req={jettonId:"volya" as const,direction:"TON_TO_JETTON" as const,amountIn:1000000000n,slippageBps:50};
    const sim={offer_address:"EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c",ask_address:V.master,offer_jetton_wallet:V.routerPtonWallet,ask_jetton_wallet:V.routerJettonWallet,router_address:V.router,pool_address:V.pool,offer_units:"1000000000",ask_units:"51179971225360",router:{address:V.router,major_version:2,minor_version:1,router_type:"ConstantProduct",is_locked:false,pton_master_address:"EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S",pton_wallet_address:V.routerPtonWallet,pton_version:"2.1",pool_creation_enabled:false,liquidity_provision_disabled:true}};
    assert.ok(checkSimulate(sim,V,req,51179971225359n));
    assert.equal(checkSimulate({...sim,router:{...sim.router,minor_version:2}},V,req,51179971225359n),false);
    assert.equal(checkSimulate({...sim,router:{...sim.router,liquidity_provision_disabled:false}},V,req,51179971225359n),false);
    let calls=0; const wrong={env:{},now:1000,fetch:(async()=>{calls++;return {status:200,ok:true,json:async()=>({ok:true,result:{state:"active",code:rc.toBoc().toString("base64")}})}}) as unknown as typeof fetch};
    assert.equal(await readStonfiQuote(wrong,req),"code-changed"); assert.equal(calls,1,"no simulate after changed code");
  });
  it("signer sell output cap exact/+1", async () => {
    const key=new Uint8Array(32).fill(9), now=Math.floor(Date.now()/1000);
    const base={jettonId:"volya" as const,direction:"JETTON_TO_TON" as const,amountIn:1000000000000n,estimatedOut:25000000000n,slippageBps:50,queryId:42n,seqno:1,validUntil:now+60,deadline:now+180,deploy:false};
    assert.ok(await signStonfiTradeWithKey(key,base));
    await assert.rejects(signStonfiTradeWithKey(key,{...base,estimatedOut:25000000001n}),/25 GRAM/);
  });
});
