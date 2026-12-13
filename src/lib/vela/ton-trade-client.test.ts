// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust trade client with fake quote/send APIs and signer: no network, no keys, no funds. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkedTradeQuote, executeDedustTrade, prepareDedustTrade, tradeConfirmation, type SignedTrade, type TradeDeps } from "./ton-trade-client.ts";
import { readFileSync, readdirSync } from "node:fs";
import { DEDUST_FACTORY, DEDUST_NATIVE_VAULT, DEDUST_POOL, DEDUST_USDT_VAULT } from "./mainnet-core.ts";
import type { TonWalletState } from "./ton-send-client.ts";

const FROM = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const JW = "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RPp";
const STATE: TonWalletState = { state: "active", balanceNano: "10000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: null };

function quote(over: Record<string, unknown> = {}) {
  const direction = (over.direction as string) ?? "TON_TO_USDT";
  return {
    kind: "given_in", hops: 1, direction, amountIn: "1000000000", amountOut: "776435", minimumOut: "772552",
    tradeFee: "1000000", slippageBps: 50, reserveIn: "257073453824574", reserveOut: "199801526818",
    inputReserveBps: "0", priceImpactBps: "0", caps: { ton: 25, usdt: 25 },
    quotedAtMs: 1_000_000, expiresAtMs: 1_030_000,
    pool: DEDUST_POOL, vault: direction === "TON_TO_USDT" ? DEDUST_NATIVE_VAULT : DEDUST_USDT_VAULT, factory: DEDUST_FACTORY,
    ...over,
  };
}
const usdtQuote = (over: Record<string, unknown> = {}) => quote({
  direction: "USDT_TO_TON", amountIn: "10000000", amountOut: "12852931825", minimumOut: "12788667165", tradeFee: "10000", ...over,
});

function harness(over: {
  quotes?: (n: number) => unknown;
  api?: Partial<Record<string, (n: number) => unknown>>;
  sign?: (args: Parameters<NonNullable<TradeDeps["sign"]>>[0]) => SignedTrade;
  launchState?: "verified" | "invalid" | "absent" | "unavailable";
} = {}) {
  let now = 1_000;
  const counts = new Map<string, number>();
  const signed: Parameters<NonNullable<TradeDeps["sign"]>>[0][] = [];
  let quoteCalls = 0;
  const replies: Record<string, (n: number) => unknown> = {
    state: () => STATE,
    usdt: () => ({ jettonWallet: JW, units: "20000000", deployed: true }),
    fee: () => ({ feeNano: "5000000" }),
    broadcast: () => ({ outcome: "accepted" }),
    confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "8745000000", txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: DEDUST_NATIVE_VAULT, valueNano: "1250000000" }] }] }),
    ...over.api,
  };
  const deps = {
    api: async (body: Record<string, unknown>) => {
      const action = String(body.action);
      const n = (counts.get(action) ?? 0) + 1;
      counts.set(action, n);
      return replies[action]!(n);
    },
    quoteApi: async () => (over.quotes ?? (() => quote()))(++quoteCalls),
    sign: async (args: Parameters<NonNullable<TradeDeps["sign"]>>[0]) => {
      signed.push(args);
      return over.sign?.(args) ?? {
        boc: "BOC", estimateBody: "UNSIGNED", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM,
        destination: args.direction === "TON_TO_USDT" ? DEDUST_NATIVE_VAULT : JW,
        valueNano: args.direction === "TON_TO_USDT" ? "1250000000" : "300000000",
        minimumOut: args.direction === "TON_TO_USDT" ? "772552" : "12788667165",
      };
    },
    sleep: async (ms: number) => { now += ms / 1000; },
    nowSeconds: () => now,
    nowMs: () => 1_000_000,
    queryId: () => 42n,
    launch: async () => ({ state: over.launchState ?? "verified", user: null, startParam: null }),
  };
  return { deps, signed, count: (a: string) => counts.get(a) ?? 0, quotes: () => quoteCalls };
}
const input = { from: FROM, direction: "TON_TO_USDT" as const, amountIn: 1_000_000_000n, slippageBps: 50 };

describe("trade quote check", () => {
  it("pins, request, minimum, caps and freshness all exact", () => {
    assert.ok(checkedTradeQuote(quote(), input, 1_000_000));
    for (const bad of [
      quote({ pool: JW }), quote({ vault: JW }), quote({ factory: JW }), quote({ amountIn: "2" }),
      quote({ direction: "USDT_TO_TON" }), quote({ minimumOut: "1" }), quote({ caps: { ton: 75, usdt: 50 } }),
      quote({ slippageBps: 100 }), quote({ tradeFee: "1000000000" }), quote({ hops: 2 }), null, {},
    ]) assert.throws(() => checkedTradeQuote(bad, input, 1_000_000), /didn't check out/);
    assert.throws(() => checkedTradeQuote(quote(), input, 1_030_001), /didn't check out/); // stale
    assert.throws(() => checkedTradeQuote(quote(), input, 994_999), /didn't check out/); // future beyond skew
  });
});

describe("trade confirmation", () => {
  const base = {
    outer: "confirmed" as const, direction: "TON_TO_USDT" as const, amountIn: 1_000_000_000n, minimumOut: 772_552n,
    beforeTonNano: 10_000_000_000n, beforeUsdtUnits: 20_000_000n, currentTonNano: 8_745_000_000n,
    currentUsdtUnits: 20_000_000n, deadlineSeconds: 2_000, nowSeconds: 1_500,
  };
  it("outer landed alone is never success; refund-shaped no-change is unknown", () => {
    assert.equal(tradeConfirmation(base), "pending");
    assert.equal(tradeConfirmation({ ...base, nowSeconds: 2_001 }), "unknown");
    assert.equal(tradeConfirmation({ ...base, currentUsdtUnits: 20_772_551n }), "pending"); // 1 under minimum
    assert.equal(tradeConfirmation({ ...base, currentUsdtUnits: 20_772_552n }), "confirmed");
    assert.equal(tradeConfirmation({ ...base, outer: "pending", currentUsdtUnits: 21_000_000n }), "pending");
    assert.equal(tradeConfirmation({ ...base, outer: "expired" }), "expired");
  });
  it("USDT -> TON needs the USDT drop AND the TON leg", () => {
    const u = { ...base, direction: "USDT_TO_TON" as const, amountIn: 10_000_000n, minimumOut: 12_788_667_165n, currentUsdtUnits: 10_000_000n };
    assert.equal(tradeConfirmation({ ...u, currentTonNano: 9_695_000_000n }), "pending"); // dropped, not paid yet
    assert.equal(tradeConfirmation({ ...u, currentTonNano: 22_438_667_164n }), "pending"); // 1 nano under
    assert.equal(tradeConfirmation({ ...u, currentTonNano: 22_438_667_165n }), "confirmed");
    assert.equal(tradeConfirmation({ ...u, currentUsdtUnits: 20_000_000n, currentTonNano: 23_000_000_000n }), "pending"); // TON alone proves nothing
  });
});

describe("executeDedustTrade", () => {
  it("re-quotes, signs the reviewed terms once, broadcasts once, confirms on balances", async () => {
    const h = harness({ api: { usdt: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "20776435", deployed: true }) } });
    const prepared = await prepareDedustTrade(input, h.deps);
    const r = await executeDedustTrade(prepared, h.deps);
    assert.equal(r.status, "confirmed");
    assert.equal(h.quotes(), 2); // review + fresh re-quote
    assert.equal(h.signed.length, 1);
    assert.deepEqual(h.signed[0], {
      direction: "TON_TO_USDT", amountIn: 1_000_000_000n, estimatedOut: 776_435n, slippageBps: 50,
      queryId: 42n, seqno: 3, validUntil: 1_120, deadline: 1_240, deploy: false,
    }); // no pool, vault, recipient, gas, minimum or BoC can be named
    assert.equal(h.count("broadcast"), 1);
  });

  it("USDT -> TON end to end on the fake APIs", async () => {
    const h = harness({
      quotes: () => usdtQuote(),
      api: {
        usdt: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "10000000", deployed: true }),
        confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "22450000000", txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: JW, valueNano: "300000000" }] }] }),
      },
    });
    const prepared = await prepareDedustTrade({ from: FROM, direction: "USDT_TO_TON", amountIn: 10_000_000n, slippageBps: 50 }, h.deps);
    assert.equal((await executeDedustTrade(prepared, h.deps)).status, "confirmed");
    assert.equal(h.count("broadcast"), 1);
  });

  it("a dropped minimum, moved wallet, signer mismatch or high fee refuses before broadcast", async () => {
    const moved = harness({ quotes: (n) => (n === 1 ? quote() : quote({ amountOut: "700000", minimumOut: "696500" })) });
    await assert.rejects(executeDedustTrade(await prepareDedustTrade(input, moved.deps), moved.deps), /price moved/);
    assert.equal(moved.signed.length, 0);
    assert.equal(moved.count("broadcast"), 0);

    const seq = harness({ api: { state: (n) => (n === 1 ? STATE : { ...STATE, seqno: 4 }) } });
    await assert.rejects(executeDedustTrade(await prepareDedustTrade(input, seq.deps), seq.deps), /wallet changed/);
    assert.equal(seq.count("broadcast"), 0);

    const lying = harness({ sign: () => ({ boc: "B", estimateBody: "U", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM, destination: JW, valueNano: "1250000000", minimumOut: "772552" }) });
    await assert.rejects(executeDedustTrade(await prepareDedustTrade(input, lying.deps), lying.deps), /mismatch/);
    assert.equal(lying.count("broadcast"), 0);

    const fee = harness({ api: { fee: () => ({ feeNano: "50000001" }) } });
    await assert.rejects(executeDedustTrade(await prepareDedustTrade(input, fee.deps), fee.deps), /network fee/);
    assert.equal(fee.count("broadcast"), 0);
  });

  it("unknown broadcast polls, never resends; caps and balances refuse first", async () => {
    const h = harness({
      api: {
        broadcast: () => { throw new Error("lost"); },
        confirm: () => ({ seqno: 3, windowComplete: false, balanceNano: null, txs: [] }),
      },
    });
    // Seqno never moves: expired, and exactly one broadcast attempt.
    assert.equal((await executeDedustTrade(await prepareDedustTrade(input, h.deps), h.deps)).status, "expired");
    assert.equal(h.count("broadcast"), 1);

    const unknown = harness({ api: { confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "8745000000", txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: DEDUST_NATIVE_VAULT, valueNano: "1250000000" }] }] }) } });
    // Landed but USDT never arrives (reject/refund shape): unknown, one broadcast.
    assert.equal((await executeDedustTrade(await prepareDedustTrade(input, unknown.deps), unknown.deps)).status, "unknown");
    assert.equal(unknown.count("broadcast"), 1);

    await assert.rejects(prepareDedustTrade({ ...input, amountIn: 25_000_000_001n }, harness().deps), /25 TON/);
    const poor = harness({ api: { state: () => ({ ...STATE, balanceNano: "1299999999" }) } });
    await assert.rejects(prepareDedustTrade(input, poor.deps), /0.3 TON above/);
    const noUsdt = harness({ quotes: () => usdtQuote(), api: { usdt: () => ({ jettonWallet: JW, units: "0", deployed: false }) } });
    await assert.rejects(prepareDedustTrade({ from: FROM, direction: "USDT_TO_TON", amountIn: 10_000_000n, slippageBps: 50 }, noUsdt.deps), /Not enough USDT/);
  });

  it("Telegram only: web, spoofed, latched and outage launches refuse before any call", async () => {
    for (const launchState of ["invalid", "absent", "unavailable"] as const) {
      const h = harness({ launchState });
      await assert.rejects(prepareDedustTrade(input, h.deps), /inside Telegram only/);
      assert.equal(h.quotes(), 0);
      assert.equal(h.count("state"), 0);
      assert.equal(h.signed.length, 0);
    }
    // Execute re-checks even if a review was prepared under a verified launch.
    const ok = harness();
    const prepared = await prepareDedustTrade(input, ok.deps);
    const web = harness({ launchState: "absent" });
    await assert.rejects(executeDedustTrade(prepared, web.deps), /inside Telegram only/);
    assert.equal(web.signed.length, 0);
    assert.equal(web.count("broadcast"), 0);
  });

  it("no web, extension, dApp or TON Connect path reaches trading", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    // Session signer re-checks the verified launch; only the trade client calls it.
    assert.match(read("./mainnet.ts"), /signDedustTrade[\s\S]{0,400}telegramSigningAllowed/);
    assert.match(read("./ton-trade-client.ts"), /assertVerifiedTelegram/);
    // Entry mounts only on the verified launch, inside Telegram TON Home.
    assert.match(read("../../components/vela/ton-home.tsx"), /verifiedLaunch \? \([\s\S]*?ton-trade-entry/);
    // TON Connect DEX refusal stays; the extension imports neither client nor signer.
    assert.match(read("./mainnet-multichain.ts"), /DEX_SWAP_OPS = new Set\(\[0xea06185d, 0xe3a0d482/);
    const ext = new URL("../../../extension/", import.meta.url);
    for (const f of readdirSync(ext, { recursive: true }) as string[])
      if (/\.(ts|tsx|mjs)$/.test(f) && !f.includes("node_modules"))
        assert.doesNotMatch(readFileSync(new URL(f, ext), "utf8"), /ton-trade|signDedust|DEDUST_/, f);
  });
});
