// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust trade client with fake quote/send APIs and signer: no network, no keys, no funds. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkedTradeQuote, dedustTonPayout, executeDedustTrade, prepareDedustTrade, refreshTradeLock, tradeBalanceError, tradeConfirmation, type SignedTrade, type TradeDeps } from "./ton-trade-client.ts";
import { createSendLocks } from "./ton-send-lock.ts";
import { readFileSync, readdirSync } from "node:fs";
import { DEDUST_FACTORY, DEDUST_NATIVE_VAULT, DEDUST_POOL, DEDUST_USDT_VAULT, tradableJetton } from "./mainnet-core.ts";
import type { TonWalletState } from "./ton-send-client.ts";

const FROM = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const JW = "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RPp";
const STATE: TonWalletState = { state: "active", balanceNano: "10000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: null };

function quote(over: Record<string, unknown> = {}) {
  const direction = (over.direction as string) ?? "TON_TO_JETTON";
  return {
    kind: "given_in", hops: 1, jettonId: "usdt", direction, amountIn: "1000000000", amountOut: "776435", minimumOut: "772552",
    tradeFee: "1000000", slippageBps: 50, reserveIn: "257073453824574", reserveOut: "199801526818",
    inputReserveBps: "0", priceImpactBps: "0", caps: { ton: 25, jettonUnits: "25000000" },
    quotedAtMs: 1_000_000, expiresAtMs: 1_030_000,
    pool: DEDUST_POOL, vault: direction === "TON_TO_JETTON" ? DEDUST_NATIVE_VAULT : DEDUST_USDT_VAULT, factory: DEDUST_FACTORY,
    ...over,
  };
}
const usdtQuote = (over: Record<string, unknown> = {}) => quote({
  direction: "JETTON_TO_TON", amountIn: "10000000", amountOut: "12852931825", minimumOut: "12788667165", tradeFee: "10000",
  reserveIn: "199801526818", reserveOut: "257073453824574", ...over,
});
/** A landed native-vault payout row as the confirm server parses it. */
const payoutTx = (over: Record<string, unknown> = {}, inOver: Record<string, unknown> = {}) => ({
  lt: "12", hash: "b".repeat(64), inBodyHash: null, outs: [],
  inMsg: { source: DEDUST_NATIVE_VAULT, valueNano: "13100000000", opcode: 0x474f86cf, queryId: "42", ...inOver },
  ...over,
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
    jetton: () => ({ jettonWallet: JW, units: "20000000", deployed: true }),
    fee: () => ({ feeNano: "5000000" }),
    broadcast: () => ({ outcome: "accepted" }),
    confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "8745000000", txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: DEDUST_NATIVE_VAULT, valueNano: "1250000000" }] }] }),
    ...over.api,
  };
  const lockStore = new Map<string, string>();
  const locks = createSendLocks(() => ({
    getItem: (k: string) => lockStore.get(k) ?? null,
    setItem: (k: string, v: string) => void lockStore.set(k, v),
    removeItem: (k: string) => void lockStore.delete(k),
  }));
  const deps = {
    locks,
    api: async (body: Record<string, unknown>) => {
      const action = String(body.action);
      const n = (counts.get(action) ?? 0) + 1;
      counts.set(action, n);
      const r = replies[action]!(n); return action === "jetton" && r && typeof r === "object" ? { ...(r as object), id: body.id } : r;
    },
    quoteApi: async () => (over.quotes ?? (() => quote()))(++quoteCalls),
    sign: async (args: Parameters<NonNullable<TradeDeps["sign"]>>[0]) => {
      signed.push(args);
      return over.sign?.(args) ?? {
        boc: "BOC", estimateBody: "UNSIGNED", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM,
        destination: args.direction === "TON_TO_JETTON" ? DEDUST_NATIVE_VAULT : JW,
        valueNano: args.direction === "TON_TO_JETTON" ? "1250000000" : "300000000",
        minimumOut: args.direction === "TON_TO_JETTON" ? "772552" : "12788667165",
      };
    },
    sleep: async (ms: number) => { now += ms / 1000; },
    nowSeconds: () => now,
    nowMs: () => 1_000_000,
    queryId: () => 42n,
    launch: async () => ({ state: over.launchState ?? "verified", user: null, startParam: null }),
  };
  return { deps, signed, locks, lockStore, count: (a: string) => counts.get(a) ?? 0, quotes: () => quoteCalls };
}
const input = { from: FROM, jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };

describe("trade quote check", () => {
  it("pins, request, minimum, caps and freshness all exact", () => {
    assert.ok(checkedTradeQuote(quote(), input, 1_000_000));
    for (const bad of [
      quote({ pool: JW }), quote({ vault: JW }), quote({ factory: JW }), quote({ amountIn: "2" }),
      quote({ direction: "JETTON_TO_TON" }), quote({ minimumOut: "1" }), quote({ caps: { ton: 75, jettonUnits: "50000000" } }),
      quote({ slippageBps: 100 }), quote({ tradeFee: "1000000000" }), quote({ hops: 2 }), null, {},
    ]) assert.throws(() => checkedTradeQuote(bad, input, 1_000_000), /didn't check out/);
    assert.throws(() => checkedTradeQuote(quote(), input, 1_030_001), /didn't check out/); // stale
    assert.throws(() => checkedTradeQuote(quote(), input, 994_999), /didn't check out/); // future beyond skew
  });
  it("a lying quote refuses client-side too: understated output, fat fee, fake bps, swapped reserves", () => {
    for (const bad of [
      quote({ amountOut: "700000", minimumOut: "696500" }), // ~984 bps under spot on its own reserves
      quote({ amountOut: "900000", minimumOut: "895500" }), // far above spot
      quote({ tradeFee: "500000000", amountOut: "388000", minimumOut: "386060" }), // half the input as "fee"
      quote({ tradeFee: "11000000" }), // fee over 1%
      quote({ priceImpactBps: "5" }), // bps not the recomputed ones
      quote({ inputReserveBps: "50" }),
      quote({ reserveIn: "199801526818", reserveOut: "257073453824574" }), // reserves swapped
      quote({ reserveIn: "50000000000" }), // input over 1% of reserve
    ]) assert.throws(() => checkedTradeQuote(bad, input, 1_000_000), /didn't check out/);
    // The real captured quotes pass both directions.
    assert.ok(checkedTradeQuote(usdtQuote(), { jettonId: "usdt", direction: "JETTON_TO_TON", amountIn: 10_000_000n, slippageBps: 50 }, 1_000_000));
  });
});

describe("trade confirmation", () => {
  const base = {
    outer: "confirmed" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, minimumOut: 772_552n,
    beforeJettonUnits: 20_000_000n, currentJettonUnits: 20_000_000n, payout: false,
    deadlineSeconds: 2_000, nowSeconds: 1_500,
  };
  it("outer landed alone is never success; refund-shaped no-change is unknown", () => {
    assert.equal(tradeConfirmation(base), "pending");
    assert.equal(tradeConfirmation({ ...base, nowSeconds: 2_001 }), "unknown");
    assert.equal(tradeConfirmation({ ...base, currentJettonUnits: 20_772_551n }), "pending"); // 1 under minimum
    assert.equal(tradeConfirmation({ ...base, currentJettonUnits: 20_772_552n }), "confirmed");
    assert.equal(tradeConfirmation({ ...base, outer: "pending", currentJettonUnits: 21_000_000n }), "pending");
    assert.equal(tradeConfirmation({ ...base, outer: "expired" }), "expired");
  });
  it("USDT -> TON needs the USDT drop AND this trade's payout; TON balances prove nothing", () => {
    const u = { ...base, direction: "JETTON_TO_TON" as const, amountIn: 10_000_000n, minimumOut: 12_788_667_165n, currentJettonUnits: 10_000_000n };
    assert.equal(tradeConfirmation(u), "pending"); // dropped, no payout yet
    assert.equal(tradeConfirmation({ ...u, nowSeconds: 2_001 }), "unknown"); // rejected/refunded shape
    assert.equal(tradeConfirmation({ ...u, payout: true }), "confirmed");
    assert.equal(tradeConfirmation({ ...u, payout: true, currentJettonUnits: 20_000_000n }), "pending"); // payout without the drop
    // Blocking review case: a SMALL trade whose minimum is under the gas and
    // fee-reserve slack. USDT dropped, refunds back, no payout: never settled.
    const small = { ...u, amountIn: 100_000n, minimumOut: 127_000_000n, currentJettonUnits: 19_900_000n };
    assert.equal(tradeConfirmation(small), "pending");
    assert.equal(tradeConfirmation({ ...small, nowSeconds: 2_001 }), "unknown");
  });
  it("the payout is pinned vault + opcode + this query id + value at least the minimum, after the outer", () => {
    const min = 12_788_667_165n;
    assert.ok(dedustTonPayout([payoutTx()], "11", 42n, min));
    // Real shape: value = output + leftover gas, above the minimum.
    assert.ok(dedustTonPayout([payoutTx({}, { valueNano: min.toString() })], "11", 42n, min));
    for (const bad of [
      payoutTx({}, { valueNano: (min - 1n).toString() }), // 1 nano under
      payoutTx({}, { valueNano: "247000000" }), // gas refund sized, even with the opcode
      payoutTx({}, { source: DEDUST_USDT_VAULT }), // wrong vault
      payoutTx({}, { source: JW }), // anyone else
      payoutTx({}, { opcode: 0xd53276db }), // jetton excesses
      payoutTx({}, { opcode: null }),
      payoutTx({}, { queryId: "43" }), // another trade
      payoutTx({}, { queryId: null }),
      payoutTx({}, { source: null }),
      payoutTx({ lt: "11" }), // not after the outer message
      payoutTx({ lt: "10" }),
      { lt: "12", hash: "b".repeat(64), inBodyHash: null, outs: [] }, // old answer, no inMsg
    ]) assert.equal(dedustTonPayout([bad], "11", 42n, min), null, JSON.stringify(bad));
  });
});

describe("executeDedustTrade", () => {
  it("re-quotes, signs the reviewed terms once, broadcasts once, confirms on balances", async () => {
    const h = harness({ api: { jetton: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "20776435", deployed: true }) } });
    const prepared = await prepareDedustTrade(input, h.deps);
    const r = await executeDedustTrade(prepared, h.deps);
    assert.equal(r.status, "confirmed");
    assert.equal(h.quotes(), 2); // review + fresh re-quote
    assert.equal(h.signed.length, 1);
    assert.deepEqual(h.signed[0], {
      jettonId: "usdt", direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, estimatedOut: 776_435n, slippageBps: 50,
      queryId: 42n, seqno: 3, validUntil: 1_120, deadline: 1_240, deploy: false,
    }); // no pool, vault, recipient, gas, minimum or BoC can be named
    assert.equal(h.count("broadcast"), 1);
  });

  it("USDT -> TON end to end on the fake APIs", async () => {
    const h = harness({
      quotes: () => usdtQuote(),
      api: {
        jetton: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "10000000", deployed: true }),
        confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "22450000000", txs: [payoutTx(), { lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: JW, valueNano: "300000000" }] }] }),
      },
    });
    const prepared = await prepareDedustTrade({ from: FROM, jettonId: "usdt" as const, direction: "JETTON_TO_TON" as const, amountIn: 10_000_000n, slippageBps: 50 }, h.deps);
    assert.equal((await executeDedustTrade(prepared, h.deps)).status, "confirmed");
    assert.equal(h.count("broadcast"), 1);
  });

  it("USDT -> TON rejected with gas back is unknown, never confirmed, however the balance looks", async () => {
    // USDT debited, excess/gas refunds landed, TON balance even above where a
    // fill would leave it (concurrent credit) — but no native-vault payout
    // for this query id. The old balance leg called this settled.
    const h = harness({
      quotes: () => usdtQuote(),
      api: {
        jetton: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "10000000", deployed: true }),
        confirm: () => ({ seqno: 4, windowComplete: true, balanceNano: "30000000000", txs: [
          { lt: "13", hash: "d".repeat(64), inBodyHash: null, outs: [], inMsg: { source: JW, valueNano: "247000000", opcode: 0xd53276db, queryId: "42" } },
          payoutTx({ lt: "12" }, { queryId: "999" }), // someone else's payout shape, wrong query
          { lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: JW, valueNano: "300000000" }] },
        ] }),
      },
    });
    const prepared = await prepareDedustTrade({ from: FROM, jettonId: "usdt" as const, direction: "JETTON_TO_TON" as const, amountIn: 10_000_000n, slippageBps: 50 }, h.deps);
    assert.equal((await executeDedustTrade(prepared, h.deps)).status, "unknown");
    assert.equal(h.count("broadcast"), 1);
  });

  it("a dropped minimum, moved wallet, signer mismatch or high fee refuses before broadcast", async () => {
    const moved = harness({ quotes: (n) => (n === 1 ? quote() : quote({ amountOut: "770000", minimumOut: "766150", priceImpactBps: "82" })) });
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

  it("code changed between review and re-quote: the server's 409 words, no sign, no broadcast", async () => {
    // Clean review quote, then the fresh per-quote contract-code check
    // refuses the re-quote (ton-code-hashes.test.ts proves the 409 itself;
    // quoteApiFor throws the server's error words for any non-2xx).
    const h = harness({ quotes: (n) => {
      if (n === 1) return quote();
      throw new Error("Contracts changed since SolPortal verified them. Nothing was sent.");
    } });
    const prepared = await prepareDedustTrade(input, h.deps);
    await assert.rejects(executeDedustTrade(prepared, h.deps),
      { message: "Contracts changed since SolPortal verified them. Nothing was sent." });
    assert.equal(h.quotes(), 2, "the re-quote ran and refused");
    assert.equal(h.signed.length, 0);
    assert.equal(h.count("broadcast"), 0);
    assert.equal(h.count("fee"), 0);
  });

  it("unknown broadcast polls, never resends; caps refuse, short balances quote only", async () => {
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

    await assert.rejects(prepareDedustTrade({ ...input, amountIn: 25_000_000_001n }, harness().deps), /25 GRAM/);
    // 1 nano under the total: the real quote still comes back, quote-only.
    const poor = harness({ api: { state: () => ({ ...STATE, balanceNano: "1299999999" }) } });
    const poorReview = await prepareDedustTrade(input, poor.deps);
    assert.equal(poor.quotes(), 1, "quote fetched despite the short balance");
    assert.equal(poorReview.quote.amountOut, "776435");
    assert.equal(poorReview.balanceError,
      "Not enough GRAM. You need 1.3 GRAM in total (1 trade + 0.25 DeDust gas + 0.05 network-fee reserve); you have 1.299999999 GRAM. Nothing was sent.");
    const noUsdt = harness({ quotes: () => usdtQuote(), api: { jetton: () => ({ jettonWallet: JW, units: "0", deployed: false }) } });
    const noUsdtReview = await prepareDedustTrade({ from: FROM, jettonId: "usdt" as const, direction: "JETTON_TO_TON" as const, amountIn: 10_000_000n, slippageBps: 50 }, noUsdt.deps);
    assert.equal(noUsdtReview.quote.amountOut, usdtQuote().amountOut);
    assert.equal(noUsdtReview.balanceError, "Not enough USDT: you need 10 USDT; you have 0 USDT. Nothing was sent.");
    assert.equal((await prepareDedustTrade(input, harness().deps)).balanceError, null);
  });

  it("balance totals exact from constants; boundaries and sell coin+gas together", () => {
    const volya = tradableJetton("volya")!; const usdt = tradableJetton("usdt")!;
    const none = { jettonWallet: JW, units: "0", deployed: false };
    // The 0.01 STON.fi buy needs 0.37 all-in; gas is not lowered to fit.
    assert.equal(tradeBalanceError(volya, "TON_TO_JETTON", 10_000_000n, 200_000_000n, none),
      "Not enough GRAM. You need 0.37 GRAM in total (0.01 trade + 0.31 STON.fi gas + 0.05 network-fee reserve); you have 0.2 GRAM. Nothing was sent.");
    assert.equal(tradeBalanceError(volya, "TON_TO_JETTON", 10_000_000n, 370_000_000n, none), null);
    assert.ok(tradeBalanceError(volya, "TON_TO_JETTON", 10_000_000n, 369_999_999n, none));
    assert.equal(tradeBalanceError(usdt, "TON_TO_JETTON", 1_000_000_000n, 1_300_000_000n, none), null);
    // Sell needs the coin AND 0.35 GRAM (0.3 gas + 0.05 reserve), named together.
    assert.equal(tradeBalanceError(volya, "JETTON_TO_TON", 1_000_000_000n, 100_000_000n, none),
      "Not enough VOLYA: you need 1 VOLYA; you have 0 VOLYA. Not enough GRAM for gas. You need 0.35 GRAM in total (0.3 STON.fi gas + 0.05 network-fee reserve); you have 0.1 GRAM. Nothing was sent.");
    const held = { jettonWallet: JW, units: "1000000000", deployed: true };
    assert.equal(tradeBalanceError(volya, "JETTON_TO_TON", 1_000_000_000n, 350_000_000n, held), null);
    assert.ok(tradeBalanceError(volya, "JETTON_TO_TON", 1_000_000_000n, 349_999_999n, held), "1 nano under gas+reserve");
    assert.ok(tradeBalanceError(volya, "JETTON_TO_TON", 1_000_000_001n, 350_000_000n, held), "1 unit over held");
    // Undeployed reads as the proven zero it is, whatever units claim.
    assert.match(tradeBalanceError(volya, "JETTON_TO_TON", 1n, 350_000_000n, { ...held, deployed: false })!, /you have 0 VOLYA/);
  });

  it("execute trusts only the fresh re-read: tampered null refuses, stale error does not block", async () => {
    // Tampered review claims funded; fresh read is short AND the seqno moved
    // — the balance refusal comes first, with no re-quote, signing or send.
    const poor = harness({ api: { state: (n) => ({ ...STATE, balanceNano: "200000000", seqno: n === 1 ? 3 : 4 }) } });
    const review = await prepareDedustTrade(input, poor.deps);
    assert.ok(review.balanceError);
    await assert.rejects(executeDedustTrade({ ...review, balanceError: null }, poor.deps), /Not enough GRAM\. You need 1\.3 GRAM in total/);
    assert.equal(poor.quotes(), 1, "no re-quote after the balance refusal");
    assert.equal(poor.signed.length, 0);
    assert.equal(poor.count("broadcast"), 0);
    // The other way: funded by execute time, same seqno — the stale copy in
    // the review object is ignored and the trade runs the normal path.
    const funded = harness({ api: {
      state: (n) => (n === 1 ? { ...STATE, balanceNano: "200000000" } : STATE),
      jetton: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "20776435", deployed: true }),
    } });
    const stale = await prepareDedustTrade(input, funded.deps);
    assert.ok(stale.balanceError);
    assert.equal((await executeDedustTrade(stale, funded.deps)).status, "confirmed");
  });

  it("dropped fetches are plain words, never iOS Load failed; server errors keep theirs", async () => {
    const droppedState = harness({ api: { state: () => { throw new TypeError("Load failed"); } } });
    await assert.rejects(prepareDedustTrade(input, droppedState.deps),
      { message: "Couldn't read your GRAM balance — connection dropped. Nothing sent. Try again." });
    assert.equal(droppedState.quotes(), 0, "unreadable wallet: no quote shown");
    const serverState = harness({ api: { state: () => { throw new Error("Too many TON requests right now. Nothing was sent."); } } });
    await assert.rejects(prepareDedustTrade(input, serverState.deps), /Too many TON requests/);
    const droppedQuote = harness({ quotes: () => { throw new TypeError("Load failed"); } });
    await assert.rejects(prepareDedustTrade(input, droppedQuote.deps),
      { message: "Couldn't get a quote — connection dropped. Nothing sent. Try again." });
    const serverQuote = harness({ quotes: () => { throw new Error("This pool is too thin for that amount. Try smaller. Nothing was sent."); } });
    await assert.rejects(prepareDedustTrade(input, serverQuote.deps), /too thin for that amount/);
    // Frozen still refuses outright before any quote.
    const frozen = harness({ api: { state: () => ({ ...STATE, state: "frozen" as const }) } });
    await assert.rejects(prepareDedustTrade(input, frozen.deps), /frozen/);
    assert.equal(frozen.quotes(), 0);
  });

  it("panel: quote-only banner, Confirm disabled, trade guard", () => {
    const panel = readFileSync(new URL("../../components/vela/ton-trade-panel.tsx", import.meta.url), "utf8");
    assert.match(panel, /if \(!review \|\| review\.balanceError \|\| busy/);
    assert.match(panel, /data-testid="ton-trade-balance-error"><strong[^>]*>Quote only\.<\/strong> \{review\.balanceError\}/);
    assert.match(panel, /disabled=\{Boolean\(busy\) \|\| Boolean\(review\.balanceError\)\}/);
  });

  it("budget-denied broadcast is a clean not-sent refusal, never unknown or polled", async () => {
    const h = harness({ api: { broadcast: () => ({ outcome: "not_sent" }) } });
    await assert.rejects(
      executeDedustTrade(await prepareDedustTrade(input, h.deps), h.deps),
      /Nothing was sent — wait a minute/,
    );
    assert.equal(h.count("broadcast"), 1);
    assert.equal(h.count("confirm"), 0, "provably unsent is not polled as ambiguous");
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
    assert.match(read("./mainnet.ts"), /signDedustTrade[\s\S]{0,400}requireVerifiedTelegramLaunch/);
    // Every TON Connect key entry re-checks the verified launch too (2026-12-19).
    for (const fn of ["tonConnectAccount", "signTonProof", "signTonConnectText", "signTonConnect", "signStonfiTrade", "signGramStaking"])
      assert.match(read("./mainnet.ts"), new RegExp(`${fn}[\\s\\S]{0,400}requireVerifiedTelegramLaunch`), fn);
    assert.match(read("./ton-trade-client.ts"), /assertVerifiedTelegram/);
    // Entry mounts only on the verified launch, inside Telegram TON Home.
    assert.match(read("../../components/vela/ton-home.tsx"), /verifiedLaunch \? \([\s\S]*?ton-trade-entry/);
    // TON Connect DEX refusal stays; the extension imports neither client nor signer.
    assert.match(read("./mainnet-multichain.ts"), /DEX_SWAP_OPS = new Set\(\[0xea06185d, 0xe3a0d482/);
    const ext = new URL("../../../extension/", import.meta.url);
    for (const f of readdirSync(ext, { recursive: true }) as string[])
      if (/\.(ts|tsx|mjs)$/.test(f) && !f.includes("node_modules"))
        assert.doesNotMatch(readFileSync(new URL(f, ext), "utf8"), /ton-trade|signDedust|signStonfi|stonfi|STONFI_|DEDUST_|TRADABLE_JETTONS|tradableJetton|requestTonTrade/, f);
  });
});

describe("audit M14: persistent trade lock", () => {
  it("unknown outcome keeps the lock across reload; duplicate trade refused; chain proof clears", async () => {
    const h = harness({
      api: {
        broadcast: () => { throw new Error("lost"); },
        confirm: () => ({ seqno: 3, windowComplete: false, balanceNano: null, txs: [] }),
      },
    });
    assert.equal((await executeDedustTrade(await prepareDedustTrade(input, h.deps), h.deps)).status, "expired");
    assert.equal(h.locks.read(FROM).locked, true, "lock kept on expired/unknown");
    // Reload: a fresh lock book over the same storage still sees it.
    const reloaded = createSendLocks(() => ({
      getItem: (k: string) => h.lockStore.get(k) ?? null,
      setItem: (k: string, v: string) => void h.lockStore.set(k, v),
      removeItem: (k: string) => void h.lockStore.delete(k),
    }));
    assert.equal(reloaded.read(FROM).locked, true);
    await assert.rejects(prepareDedustTrade(input, { ...h.deps, locks: reloaded }), /still unconfirmed/);
    // Refresh with seqno not advanced: stays locked. Seqno advanced: proof clears.
    const still = { ...h.deps, locks: reloaded, api: async () => ({ ...STATE, seqno: 3, syncUtime: 1_000 }) };
    assert.equal(await refreshTradeLock(FROM, still as never), "locked");
    const advanced = { ...h.deps, locks: reloaded, api: async () => ({ ...STATE, seqno: 4, syncUtime: 2_000 }) };
    assert.equal(await refreshTradeLock(FROM, advanced as never), "cleared");
    assert.equal(reloaded.read(FROM).locked, false);
  });

  it("confirmed and provably-not-sent clear the lock; locked wallet cannot prepare", async () => {
    const ok = harness({
      api: { jetton: (n) => ({ jettonWallet: JW, units: n <= 2 ? "20000000" : "20776435", deployed: true }) },
    });
    assert.equal((await executeDedustTrade(await prepareDedustTrade(input, ok.deps), ok.deps)).status, "confirmed");
    assert.equal(ok.locks.read(FROM).locked, false);
    const denied = harness({ api: { broadcast: () => ({ outcome: "not_sent" }) } });
    await assert.rejects(executeDedustTrade(await prepareDedustTrade(input, denied.deps), denied.deps), /Nothing was sent/);
    assert.equal(denied.locks.read(FROM).locked, false);
    const locked = harness();
    locked.locks.set({ from: FROM, asset: "GRAM", seqno: 3, validUntil: 9_999 });
    await assert.rejects(prepareDedustTrade(input, locked.deps), /still unconfirmed/);
    assert.equal(locked.quotes(), 0);
  });
});
