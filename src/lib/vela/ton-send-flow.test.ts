import { buildJettonSendLedger, jettonSendAsset } from "./ton-jetton-send.ts";
// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// Flow tests for the full-screen TON Send screen: the real reducer + controller the screen
// renders from, driven with mocked prepare/execute clients (no network, no signer).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import {
  IN_FLIGHT_MESSAGE, NOT_CONFIRMED_MESSAGE, UNKNOWN_RESULT_MESSAGE, WALLET_CHANGED_MESSAGE, canLeave, initialSendState, runPrepare, runRefresh, runSend,
  sendBlock, sendReducer, toReady, type SendAction, type SendDeps, type SendState,
} from "./ton-send-flow.ts";
import { recipientState, tonSendGate, type SendBalances } from "./ton-send-rules.ts";
import type { PreparedTonTransfer, TonTransferResult, TonWalletState } from "./ton-send-client.ts";
import type { PreparedUsdt, UsdtResult } from "./ton-jetton-client.ts";
import { TON_NO_PHRASE_NOTE, tonWalletState } from "../telegram/mode.ts";
import { createSendLocks } from "./ton-send-lock.ts";

const G = 1_000_000_000n;
// Public abandon-phrase vector (also used by ton-send.test.ts); not anyone's funds.
const WALLET_A = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const WALLET_B = Address.parse(`0:${"2".repeat(64)}`).toString({ bounceable: false, urlSafe: true });
const OTHER_UQ = Address.parse(`0:${"1".repeat(64)}`).toString({ bounceable: false, urlSafe: true });
const OTHER = recipientState(OTHER_UQ, WALLET_A);
assert.ok(OTHER.ok);
const DEST = OTHER.address;
const BAL: SendBalances = { gramNano: 100n * G, usdtUnits: 40_000_000n };

const walletState = (seqno = 7): TonWalletState => ({ state: "active", balanceNano: (100n * G).toString(), seqno, lastLt: "1", syncUtime: 1, destinationState: "active" });
const preparedTon = (from: string, amountNano: bigint, comment: string | null = null): PreparedTonTransfer =>
  ({ from, to: DEST, bounceable: false, amountNano, comment, state: walletState() });
const preparedUsdt = (from: string, amountUnits: bigint): PreparedUsdt =>
  ({ from, to: DEST, amountUnits, comment: null, state: walletState(), wallet: { jettonWallet: DEST, units: "40000000", deployed: true }, asset: jettonSendAsset("usdt")!, ledger: (() => { const l = buildJettonSendLedger({ asset: jettonSendAsset("usdt")!, amountUnits, destination: DEST, balanceUnits: 40_000_000n, capSharePct: 1, valueGram: 1 }); if (!l.ok) throw new Error(l.reason); return l.value; })(), valueGram: 1, capSharePct: 1 });

type Calls = { prepareTon: unknown[]; prepareJetton: unknown[]; executeTon: Parameters<SendDeps["executeTon"]>[0][]; executeJetton: Parameters<SendDeps["executeJetton"]>[0][]; done: number };

function harness(opts: {
  from?: string; inFlight?: boolean;
  tonResult?: TonTransferResult | Error; usdtResult?: UsdtResult | Error;
  prepareFrom?: string; prepareGate?: Promise<void>; seqno?: number | null;
} = {}) {
  const from = opts.from ?? WALLET_A;
  let state: SendState = initialSendState(from);
  const calls: Calls = { prepareTon: [], prepareJetton: [], executeTon: [], executeJetton: [], done: 0 };
  const deps: SendDeps = {
    prepareTon: async (input) => { calls.prepareTon.push(input); await opts.prepareGate; return preparedTon(opts.prepareFrom ?? input.from, input.amountNano, input.comment || null); },
    prepareJetton: async (input) => { calls.prepareJetton.push(input); await opts.prepareGate; return preparedUsdt(opts.prepareFrom ?? input.from, input.amountUnits); },
    executeTon: async (input) => {
      calls.executeTon.push(input); input.onPhase("sending");
      const r = opts.tonResult ?? { status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never };
      if (r instanceof Error) throw r; return r;
    },
    executeJetton: async (input) => {
      calls.executeJetton.push(input);
      const r = opts.usdtResult ?? { status: "confirmed", hash: "fedcba9876543210" };
      if (r instanceof Error) throw r; return r;
    },
    inFlight: () => opts.inFlight === true,
    errText: (e) => (e instanceof Error ? e.message : "error"),
    lock: createSendLocks(() => null),
    readState: async () => (opts.seqno == null ? null : { seqno: opts.seqno, syncUtime: null }),
    wait: async () => {},
    gate: { held: false },
  };
  const dispatch = (a: SendAction) => { state = sendReducer(state, a); };
  return {
    get s() { return state; },
    set s(v: SendState) { state = v; },
    calls, deps, dispatch,
    onDone: () => { calls.done++; },
    /** Type recipient + amount the way the screen does, then reach review through the real prepare. */
    async toReview(amountKeys: string, asset: "GRAM" | "USDT" = "GRAM", comment = "") {
      dispatch({ type: "asset", asset });
      dispatch({ type: "to", value: OTHER_UQ });
      if (comment) dispatch({ type: "comment", value: comment });
      dispatch({ type: "go", step: "amount" });
      for (const k of amountKeys) dispatch({ type: "key", key: k as never });
      await runPrepare(state, from, BAL, deps, dispatch);
    },
  };
}

describe("TON Send flow: exact prepare / execute calls", () => {
  it("GRAM: prepare once with the typed bigint amount, execute once with the reviewed values", async () => {
    const h = harness();
    await h.toReview("1.5", "GRAM", "inv 42");
    assert.equal(h.s.step, "review");
    assert.deepEqual(h.calls.prepareTon, [{ from: WALLET_A, destination: DEST, amountNano: 1_500_000_000n, comment: "inv 42" }]);
    assert.equal(h.calls.prepareJetton.length, 0);
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeTon.length, 1);
    assert.equal(h.calls.executeJetton.length, 0);
    const e = h.calls.executeTon[0]!;
    assert.equal(e.from, WALLET_A);
    assert.equal(e.destination, DEST);
    assert.equal(e.amountNano, 1_500_000_000n);
    assert.equal(typeof e.amountNano, "bigint");
    assert.equal(e.comment, "inv 42");
    assert.deepEqual(e.expectedState, walletState());
    assert.equal(typeof e.onPhase, "function");
    assert.match(h.s.result!, /^Sent 1\.5 GRAM\. Transaction abcdef012345…$/);
    assert.equal(h.s.amount, "");
    assert.equal(h.calls.done, 1);
    assert.equal(h.s.busy, null);
  });
  it("USDT: prepare/execute USDT clients only, 6-decimal units", async () => {
    const h = harness();
    await h.toReview("12.345678", "USDT");
    assert.deepEqual(h.calls.prepareJetton, [{ jettonId: "usdt", from: WALLET_A, destination: DEST, amountUnits: 12_345_678n, comment: "" }]);
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeJetton.length, 1);
    assert.equal(h.calls.executeTon.length, 0);
    assert.equal(h.calls.executeJetton[0]!.amountUnits, 12_345_678n);
    assert.equal(h.calls.executeJetton[0]!.from, WALLET_A);
  });
  it("extra decimal taps are ignored, not rounded, before prepare", async () => {
    const h = harness();
    await h.toReview("0.1234567899999");
    assert.equal((h.calls.prepareTon[0] as { amountNano: bigint }).amountNano, 123_456_789n);
  });
  it("prepare is never called for invalid, zero or over-cap amounts", async () => {
    for (const keys of ["", "0", "0.", "76", "100"]) {
      const h = harness();
      await h.toReview(keys);
      assert.equal(h.calls.prepareTon.length, 0, keys);
      assert.notEqual(h.s.step, "review");
    }
    const h = harness();
    await h.toReview("51", "USDT");
    assert.equal(h.calls.prepareJetton.length, 0, "USDT over 50 cap");
  });
  it("own address (EQ form of own UQ) is refused before prepare", async () => {
    const h = harness();
    const ownEq = Address.parse(WALLET_A).toString({ bounceable: true, urlSafe: true });
    h.dispatch({ type: "to", value: ownEq });
    assert.equal(toReady(h.s, false), false);
    h.dispatch({ type: "go", step: "amount" });
    for (const k of "1") h.dispatch({ type: "key", key: k as never });
    await runPrepare(h.s, WALLET_A, BAL, h.deps, h.dispatch);
    assert.equal(h.calls.prepareTon.length, 0);
  });
  it("execute errors show the error, are not 'unknown', and the screen can be left", async () => {
    const h = harness({ tonResult: new Error("The wallet changed since review. Nothing was sent — check activity and try again.") });
    await h.toReview("1");
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.match(h.s.error!, /Nothing was sent/);
    assert.equal(h.s.unknown, false);
    assert.equal(canLeave(h.s), true);
    assert.equal(h.calls.done, 0);
  });
  it("a second send from the same (busy) snapshot never calls execute again", async () => {
    const h = harness();
    await h.toReview("1");
    const reviewSnapshot = h.s;
    h.dispatch({ type: "busy", from: WALLET_A, text: "Sending…" });
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeTon.length, 0);
    assert.equal(reviewSnapshot.busy, null);
  });
});

describe("TON Send flow: wallet switching", () => {
  it("a change of from-address resets recipient, amount, review, result, error and unknown", async () => {
    const h = harness({ tonResult: { status: "unknown" } });
    await h.toReview("2");
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    h.s = { ...h.s, error: "old error" };
    assert.equal(h.s.unknown, true);
    assert.ok(h.s.review && h.s.result && h.s.to);
    h.dispatch({ type: "wallet", from: WALLET_B });
    const s = h.s;
    assert.equal(s.from, WALLET_B);
    assert.deepEqual(
      { to: s.to, comment: s.comment, amount: s.amount, review: s.review, result: s.result, error: s.error, unknown: s.unknown, busy: s.busy, step: s.step },
      { to: "", comment: "", amount: "", review: null, result: null, error: null, unknown: false, busy: null, step: "to" },
    );
  });
  it("the same from-address is not a switch (nothing reset)", async () => {
    const h = harness();
    await h.toReview("2");
    const before = h.s;
    h.dispatch({ type: "wallet", from: WALLET_A });
    assert.equal(h.s, before);
  });
  it("send refuses when review.p.from !== current from: execute is NOT called", async () => {
    const h = harness();
    await h.toReview("3");
    assert.equal(h.s.review!.p.from, WALLET_A);
    // Screen's wallet is now B, but a stale review for A is still held.
    await runSend(h.s, WALLET_B, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeTon.length, 0);
    assert.equal(h.s.error, WALLET_CHANGED_MESSAGE);
    // And a review whose p.from differs from the state's own wallet is refused too.
    const forged: SendState = { ...h.s, error: null, review: { asset: "GRAM", p: preparedTon(WALLET_B, 3n * G) } };
    h.s = forged;
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeTon.length, 0);
    assert.equal(h.calls.executeJetton.length, 0);
    assert.equal(h.s.error, WALLET_CHANGED_MESSAGE);
  });
  it("prepare answering for another wallet never reaches review", async () => {
    const h = harness({ prepareFrom: WALLET_B });
    await h.toReview("1");
    assert.notEqual(h.s.step, "review");
    assert.equal(h.s.review, null);
    assert.equal(h.s.error, WALLET_CHANGED_MESSAGE);
  });
  it("late results for the old wallet are dropped after a switch", async () => {
    let release!: () => void;
    const h = harness({ prepareGate: new Promise<void>((r) => { release = r; }) });
    const pending = h.toReview("1");
    await Promise.resolve();
    h.dispatch({ type: "wallet", from: WALLET_B });
    release();
    await pending;
    assert.equal(h.s.from, WALLET_B);
    assert.equal(h.s.review, null);
    assert.equal(h.s.step, "to");
    assert.equal(h.s.busy, null);
  });
});

describe("TON Send flow: unknown outcome", () => {
  it("unknown cannot be closed or navigated until Refresh TON activity, which clears amount and review", async () => {
    const h = harness({ tonResult: { status: "unknown" }, seqno: 8 });
    await h.toReview("4");
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.s.unknown, true);
    assert.equal(h.s.result, UNKNOWN_RESULT_MESSAGE);
    assert.equal(h.calls.done, 0, "no automatic activity refresh on unknown");
    assert.equal(canLeave(h.s), false);
    const locked = h.s;
    for (const a of [{ type: "back" }, { type: "asset", asset: "USDT" }, { type: "key", key: "5" }, { type: "amount", value: "9" },
      { type: "to", value: "x" }, { type: "comment", value: "y" }, { type: "go", step: "to" }] as SendAction[]) {
      h.dispatch(a);
      assert.equal(h.s, locked, `${a.type} ignored while unknown`);
    }
    assert.equal(sendBlock(h.s, false), UNKNOWN_RESULT_MESSAGE);
    // A resend from this state is refused.
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    await runPrepare(h.s, WALLET_A, BAL, h.deps, h.dispatch);
    assert.equal(h.calls.executeTon.length, 1);
    assert.equal(h.calls.prepareTon.length, 1);
    await runRefresh(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.s.unknown, false);
    assert.equal(h.s.amount, "");
    assert.equal(h.s.review, null);
    assert.equal(h.s.result, null);
    assert.equal(h.s.step, "amount");
    assert.equal(canLeave(h.s), true);
  });
  it("refresh does nothing when there is no unknown outcome", async () => {
    const h = harness();
    await h.toReview("1");
    const before = h.s;
    h.dispatch({ type: "refresh", from: WALLET_A });
    assert.equal(h.s, before);
    await runRefresh(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.s, before);
  });
});

describe("TON Send flow: busy navigation", () => {
  it("back/close and edits are disabled while preparing; review only after prepare resolves", async () => {
    let release!: () => void;
    const h = harness({ prepareGate: new Promise<void>((r) => { release = r; }) });
    const pending = h.toReview("1");
    await Promise.resolve();
    assert.equal(h.s.busy, "Checking the wallet…");
    assert.equal(canLeave(h.s), false);
    const busy = h.s;
    for (const a of [{ type: "back" }, { type: "asset", asset: "USDT" }, { type: "key", key: "9" }, { type: "amount", value: "9" }, { type: "to", value: "x" }, { type: "go", step: "to" }] as SendAction[]) {
      h.dispatch(a);
      assert.equal(h.s, busy, `${a.type} ignored while busy`);
    }
    // A second Review tap while busy does not prepare again.
    await runPrepare(h.s, WALLET_A, BAL, h.deps, h.dispatch);
    release();
    await pending;
    assert.equal(h.calls.prepareTon.length, 1);
    assert.equal(h.s.step, "review");
    assert.equal(canLeave(h.s), true);
  });
  it("back/close disabled while sending (phase updates keep it busy)", async () => {
    const h = harness();
    await h.toReview("1");
    let seenBusy: SendState | null = null;
    const deps: SendDeps = { ...h.deps, executeTon: async (input) => { input.onPhase("confirming"); seenBusy = h.s; return { status: "expired" }; } };
    await runSend(h.s, WALLET_A, deps, h.dispatch, h.onDone);
    assert.ok(seenBusy);
    assert.equal((seenBusy as SendState).busy, "Waiting for TON to confirm…");
    assert.equal(canLeave(seenBusy as SendState), false);
    assert.equal(sendReducer(seenBusy as SendState, { type: "back" }), seenBusy);
    // A client `expired` is device-clock based: the outcome stays unresolved behind Refresh.
    assert.equal(h.s.busy, null);
    assert.equal(h.s.unknown, true);
    assert.equal(h.s.result, NOT_CONFIRMED_MESSAGE);
  });
  it("another TON send in flight: message shown, prepare and execute refused", async () => {
    const h = harness({ inFlight: true });
    assert.equal(sendBlock(h.s, true), IN_FLIGHT_MESSAGE);
    await h.toReview("1");
    assert.equal(h.calls.prepareTon.length, 0);
    assert.equal(h.s.error, IN_FLIGHT_MESSAGE);
    // Reached review before the other send started: send is still refused.
    const ok = harness();
    await ok.toReview("1");
    await runSend(ok.s, WALLET_A, { ...ok.deps, inFlight: () => true }, ok.dispatch, ok.onDone);
    assert.equal(ok.calls.executeTon.length, 0);
    assert.equal(ok.s.error, IN_FLIGHT_MESSAGE);
  });
});

describe("TON Send flow: edits invalidate", () => {
  it("asset switch clears the amount and any review", async () => {
    const h = harness();
    await h.toReview("1.123456789");
    assert.equal(h.s.step, "review");
    h.dispatch({ type: "asset", asset: "USDT" });
    assert.equal(h.s.asset, "USDT");
    assert.equal(h.s.amount, "");
    assert.equal(h.s.review, null);
    assert.notEqual(h.s.step, "review");
    h.dispatch({ type: "key", key: "5" });
    h.dispatch({ type: "asset", asset: "GRAM" });
    assert.equal(h.s.amount, "");
  });
  it("recipient edit invalidates the review and returns to the recipient step", async () => {
    const h = harness();
    await h.toReview("1");
    assert.ok(h.s.review);
    h.dispatch({ type: "to", value: OTHER_UQ + "x" });
    assert.equal(h.s.review, null);
    assert.equal(h.s.step, "to");
    await runSend(h.s, WALLET_A, h.deps, h.dispatch, h.onDone);
    assert.equal(h.calls.executeTon.length, 0, "no review, no send");
  });
  it("comment edit and amount edit also drop the review", async () => {
    const h = harness();
    await h.toReview("1");
    h.dispatch({ type: "comment", value: "new memo" });
    assert.equal(h.s.review, null);
    const h2 = harness();
    await h2.toReview("1");
    h2.dispatch({ type: "amount", value: "2" });
    assert.equal(h2.s.review, null);
    assert.equal(h2.s.step, "amount");
  });
  it("back from review drops the review", async () => {
    const h = harness();
    await h.toReview("1");
    h.dispatch({ type: "back" });
    assert.equal(h.s.step, "amount");
    assert.equal(h.s.review, null);
    h.dispatch({ type: "back" });
    assert.equal(h.s.step, "to");
  });
  it("review is never entered by navigation, only by a successful prepare", () => {
    const h = harness();
    h.dispatch({ type: "go", step: "review" });
    assert.equal(h.s.step, "to");
  });
});

describe("TON Send flow: who may send", () => {
  it("locked, no-phrase (private-key import) and loading wallets get no send flow", () => {
    assert.equal(tonSendGate(tonWalletState("locked"), false), "locked");
    assert.equal(tonSendGate(tonWalletState("locked"), true), "locked");
    assert.equal(tonSendGate(tonWalletState("no-phrase"), true), "no-phrase");
    assert.equal(tonSendGate(tonWalletState(null), true), "loading");
    assert.equal(tonSendGate(tonWalletState("ok"), false), "locked", "phrase wallet but not unlocked");
    assert.equal(tonSendGate(tonWalletState("ok"), true), "ready");
    assert.match(TON_NO_PHRASE_NOTE, /\S/);
  });
});
