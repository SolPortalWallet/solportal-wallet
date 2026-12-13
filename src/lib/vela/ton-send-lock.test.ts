// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// The wallet-scoped unknown-send lock and the synchronous send gate, driven through the real
// reducer + controller (ton-send-flow.ts) with mocked prepare/execute/seqno clients and an
// in-memory Storage. No network, no signer, no browser.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import {
  IN_FLIGHT_MESSAGE, LOCK_UNREADABLE_MESSAGE, REFRESH_FAILED_MESSAGE, REFRESH_PENDING_MESSAGE, UNKNOWN_RESULT_MESSAGE,
  canClose, canLeave, initialSendState, runPrepare, runRefresh, runSend, sendReducer, type SendAction, type SendDeps, type SendState,
} from "./ton-send-flow.ts";
import { TON_SEND_LOCK_PREFIX, createSendLocks, parseSendLock, type SendLocks } from "./ton-send-lock.ts";
import { recipientState, type SendBalances } from "./ton-send-rules.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import type { PreparedTonTransfer, TonTransferResult, TonWalletState } from "./ton-send-client.ts";
import type { PreparedUsdt, UsdtResult } from "./ton-jetton-client.ts";

const G = 1_000_000_000n;
const WALLET_A = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public abandon-phrase vector
const WALLET_A_EQ = Address.parse(WALLET_A).toString({ bounceable: true, urlSafe: true });
const WALLET_B = Address.parse(`0:${"2".repeat(64)}`).toString({ bounceable: false, urlSafe: true });
const OTHER_UQ = Address.parse(`0:${"1".repeat(64)}`).toString({ bounceable: false, urlSafe: true });
const OTHER = recipientState(OTHER_UQ, WALLET_A);
assert.ok(OTHER.ok);
const DEST = OTHER.address;
const BAL: SendBalances = { gramNano: 100n * G, usdtUnits: 40_000_000n };
const SIGNED_SEQNO = 7;
const ID_A = tonAddressIdentity(WALLET_A)!;

/** A Storage stand-in. `fail` makes the named method throw (private mode, quota, blocked). */
class MemStore {
  map = new Map<string, string>();
  fail: { get?: boolean; set?: boolean; remove?: boolean } = {};
  getItem(k: string) { if (this.fail.get) throw new Error("blocked"); return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.fail.set) throw new Error("quota"); this.map.set(k, v); }
  removeItem(k: string) { if (this.fail.remove) throw new Error("blocked"); this.map.delete(k); }
}

const walletState = (seqno = SIGNED_SEQNO): TonWalletState => ({ state: "active", balanceNano: (100n * G).toString(), seqno, lastLt: "1", syncUtime: 1, destinationState: "active" });
const preparedTon = (from: string, amountNano: bigint): PreparedTonTransfer => ({ from, to: DEST, bounceable: false, amountNano, comment: null, state: walletState() });
const preparedUsdt = (from: string, amountUnits: bigint): PreparedUsdt =>
  ({ from, to: DEST, amountUnits, comment: null, state: walletState(), wallet: { jettonWallet: DEST, units: "40000000", deployed: true } });

/**
 * One mounted Send screen. `store` is the device's localStorage (shared across mounts and
 * reloads); `locks` is the app's lock book (shared across mounts, new on reload); `gate` is
 * the screen controller's gate.
 */
function screen(o: {
  store: MemStore; locks?: SendLocks; from?: string;
  tonResult?: TonTransferResult | Error | (() => Promise<TonTransferResult>);
  usdtResult?: UsdtResult | Error;
  seqno?: () => Promise<number | null>;
  inFlight?: () => boolean;
}) {
  const locks = o.locks ?? createSendLocks(() => o.store);
  let from = o.from ?? WALLET_A;
  let state: SendState = initialSendState(from, "GRAM", locks.read(from).locked); // the screen's lazy init
  const calls = { prepareTon: 0, prepareUsdt: 0, executeTon: 0, executeUsdt: 0, readSeqno: 0, done: 0, dispatched: [] as SendAction[] };
  const deps: SendDeps = {
    prepareTon: async (i) => { calls.prepareTon++; return preparedTon(i.from, i.amountNano); },
    prepareUsdt: async (i) => { calls.prepareUsdt++; return preparedUsdt(i.from, i.amountUnits); },
    executeTon: async (i) => {
      calls.executeTon++; i.onPhase("sending");
      const r = o.tonResult ?? { status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never };
      if (typeof r === "function") return r();
      if (r instanceof Error) throw r; return r;
    },
    executeUsdt: async () => {
      calls.executeUsdt++;
      const r = o.usdtResult ?? { status: "confirmed", hash: "fedcba9876543210" };
      if (r instanceof Error) throw r; return r;
    },
    inFlight: o.inFlight ?? (() => false),
    errText: (e) => (e instanceof Error ? e.message : "error"),
    lock: locks,
    readSeqno: async () => { calls.readSeqno++; return (o.seqno ?? (async () => null))(); },
    gate: { held: false },
  };
  const dispatch = (a: SendAction) => { calls.dispatched.push(a); state = sendReducer(state, a); };
  return {
    get s() { return state; }, calls, deps, dispatch, locks,
    onDone: () => { calls.done++; },
    /** The screen's useEffect on a `from` prop change. */
    switchTo(next: string) { from = next; dispatch({ type: "wallet", from: next, locked: locks.read(next).locked }); },
    async review(asset: "GRAM" | "USDT" = "GRAM", keys = "1") {
      dispatch({ type: "asset", asset });
      dispatch({ type: "to", value: OTHER_UQ });
      dispatch({ type: "go", step: "amount" });
      for (const k of keys) dispatch({ type: "key", key: k as never });
      await runPrepare(state, from, BAL, deps, dispatch);
    },
    send() { return runSend(state, from, deps, dispatch, () => { calls.done++; }); },
    refresh() { return runRefresh(state, from, deps, dispatch, () => { calls.done++; }); },
  };
}

/** Run a GRAM send to an unknown outcome on a fresh screen; returns that screen. */
async function unknownSend(store: MemStore, locks?: SendLocks, asset: "GRAM" | "USDT" = "GRAM") {
  const sc = screen({ store, locks, tonResult: { status: "unknown" }, usdtResult: { status: "unknown" } });
  await sc.review(asset);
  await sc.send();
  assert.equal(sc.s.unknown, true);
  assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
  return sc;
}

describe("unknown-send lock: what is stored", () => {
  it("only { v, from, asset, seqno } under one per-wallet key; seqno is the reviewed (= signed) seqno", async () => {
    const store = new MemStore();
    await unknownSend(store);
    assert.deepEqual([...store.map.keys()], [TON_SEND_LOCK_PREFIX + ID_A]);
    const saved = JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!);
    assert.deepEqual(saved, { v: 1, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO });
    assert.deepEqual(Object.keys(saved).sort(), ["asset", "from", "seqno", "v"]);
  });
  it("USDT unknown records asset USDT with the same wallet seqno", async () => {
    const store = new MemStore();
    await unknownSend(store, undefined, "USDT");
    assert.equal(JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!).asset, "USDT");
  });
  it("confirmed, failed, expired and pre-broadcast errors write no lock", async () => {
    for (const r of [{ status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never }, { status: "failed" }, { status: "expired" }, new Error("Nothing was sent.")] as (TonTransferResult | Error)[]) {
      const store = new MemStore();
      const sc = screen({ store, tonResult: r });
      await sc.review();
      await sc.send();
      assert.equal(store.map.size, 0);
      assert.equal(sc.locks.read(WALLET_A).locked, false);
      assert.equal(sc.s.unknown, false);
    }
  });
});

describe("unknown-send lock: survives", () => {
  it("remount: a new screen for the same wallet opens locked and refuses prepare and execute", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    const again = screen({ store, locks: first.locks });
    assert.equal(again.s.unknown, true);
    assert.equal(again.s.result, UNKNOWN_RESULT_MESSAGE);
    await runPrepare({ ...initialSendState(WALLET_A), to: OTHER_UQ, step: "amount", amount: "1" }, WALLET_A, BAL, again.deps, again.dispatch);
    assert.equal(again.calls.prepareTon, 0);
  });
  it("reload: a fresh lock book reading the same storage is still locked", async () => {
    const store = new MemStore();
    await unknownSend(store);
    const reloaded = screen({ store, locks: createSendLocks(() => store) });
    assert.equal(reloaded.s.unknown, true);
    assert.deepEqual(reloaded.locks.read(WALLET_A), { locked: true, lock: { v: 1, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO } });
  });
  it("lock / unlock: the screen unmounts behind the unlock gate; after unlocking it mounts locked again", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    // tonSendGate("locked") renders no SendFlow; unlocking mounts a new one.
    const afterUnlock = screen({ store, locks: first.locks });
    assert.equal(afterUnlock.s.unknown, true);
    assert.equal(canLeave(afterUnlock.s), false);
  });
  it("wallet switch away and back: B is usable, A comes back locked", async () => {
    const store = new MemStore();
    const sc = await unknownSend(store);
    sc.switchTo(WALLET_B);
    assert.equal(sc.s.unknown, false);
    assert.equal(sc.s.from, WALLET_B);
    sc.switchTo(WALLET_A);
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
  });
  it("the EQ form of the same wallet is the same lock", async () => {
    const store = new MemStore();
    const sc = await unknownSend(store);
    assert.equal(sc.locks.read(WALLET_A_EQ).locked, true);
  });
  it("a write storage refuses (private mode) still holds for this session via the mirror", async () => {
    const store = new MemStore();
    store.fail.set = true;
    const sc = await unknownSend(store);
    assert.equal(store.map.size, 0);
    sc.switchTo(WALLET_B);
    sc.switchTo(WALLET_A);
    assert.equal(sc.s.unknown, true);
    assert.equal(screen({ store, locks: sc.locks }).s.unknown, true);
  });
});

describe("unknown-send lock: other wallets and both assets", () => {
  it("another wallet stays fully usable: prepare, send, confirmed", async () => {
    const store = new MemStore();
    const a = await unknownSend(store);
    const b = screen({ store, locks: a.locks, from: WALLET_B });
    assert.equal(b.s.unknown, false);
    await b.review();
    assert.equal(b.s.step, "review");
    await b.send();
    assert.equal(b.calls.executeTon, 1);
    assert.match(b.s.result!, /^Sent 1 GRAM/);
  });
  it("GRAM and USDT prepare are both refused for the locked wallet (clients never called)", async () => {
    const store = new MemStore();
    const a = await unknownSend(store);
    for (const asset of ["GRAM", "USDT"] as const) {
      const sc = screen({ store, locks: a.locks });
      const typed: SendState = { ...initialSendState(WALLET_A, asset), to: OTHER_UQ, step: "amount", amount: "1" };
      await runPrepare(typed, WALLET_A, BAL, sc.deps, sc.dispatch);
      assert.equal(sc.calls.prepareTon + sc.calls.prepareUsdt, 0, asset);
      assert.equal(sc.s.unknown, true);
    }
  });
  it("GRAM and USDT execute are both refused for a review held from before the lock appeared", async () => {
    const store = new MemStore();
    const locks = createSendLocks(() => store);
    for (const asset of ["GRAM", "USDT"] as const) {
      const sc = screen({ store, locks });
      await sc.review(asset);
      assert.equal(sc.s.step, "review");
      // Another screen for this wallet hits an unknown outcome meanwhile.
      locks.set({ from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO });
      await sc.send();
      assert.equal(sc.calls.executeTon + sc.calls.executeUsdt, 0, asset);
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
      locks.clear(WALLET_A);
    }
  });
});

describe("unknown-send lock: fails closed", () => {
  const corrupt = ["{", "null", "[]", '"x"', JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7 }),
    JSON.stringify({ v: 1, from: WALLET_B, asset: "GRAM", seqno: 7 }), JSON.stringify({ v: 1, from: WALLET_A, asset: "SOL", seqno: 7 }),
    JSON.stringify({ v: 1, from: WALLET_A, asset: "GRAM", seqno: -1 }), JSON.stringify({ v: 1, from: WALLET_A, asset: "GRAM", seqno: 1.5 }),
    JSON.stringify({ v: 1, from: WALLET_A, asset: "GRAM" }), ""];
  it("corrupt, wrong-version, wrong-wallet or partial data reads as locked with no seqno", () => {
    for (const raw of corrupt) {
      const store = new MemStore();
      store.map.set(TON_SEND_LOCK_PREFIX + ID_A, raw);
      assert.deepEqual(createSendLocks(() => store).read(WALLET_A), { locked: true, lock: null }, raw);
      assert.equal(parseSendLock(raw, ID_A), null);
    }
  });
  it("a corrupt lock blocks prepare, and Refresh can't clear it (no seqno read is even made)", async () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{garbage");
    const sc = screen({ store, seqno: async () => 999 });
    assert.equal(sc.s.unknown, true);
    await runPrepare({ ...initialSendState(WALLET_A), to: OTHER_UQ, step: "amount", amount: "1" }, WALLET_A, BAL, sc.deps, sc.dispatch);
    assert.equal(sc.calls.prepareTon, 0);
    await sc.refresh();
    assert.equal(sc.calls.readSeqno, 0);
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A));
  });
  it("a storage read that throws reads as locked; an unparseable wallet address reads as locked", () => {
    const store = new MemStore();
    store.fail.get = true;
    assert.deepEqual(createSendLocks(() => store).read(WALLET_A), { locked: true, lock: null });
    assert.deepEqual(createSendLocks(() => new MemStore()).read("not-an-address"), { locked: true, lock: null });
  });
  it("another wallet's corrupt lock does not touch this wallet", () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + tonAddressIdentity(WALLET_B)!, "{");
    assert.deepEqual(createSendLocks(() => store).read(WALLET_A), { locked: false });
  });
});

describe("unknown-send lock: Refresh", () => {
  it("failed seqno read (null or throw) stays locked, onDone not called", async () => {
    for (const seqno of [async () => null, async () => { throw new Error("502"); }] as (() => Promise<number | null>)[]) {
      const store = new MemStore();
      const first = await unknownSend(store);
      const sc = screen({ store, locks: first.locks, seqno });
      await sc.refresh();
      assert.equal(sc.calls.readSeqno, 1);
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.busy, null);
      assert.equal(sc.s.error, REFRESH_FAILED_MESSAGE);
      assert.equal(sc.calls.done, 0);
      assert.equal(createSendLocks(() => store).read(WALLET_A).locked, true);
    }
  });
  it("inconclusive read (seqno unchanged, or stale below the signed seqno) stays locked", async () => {
    for (const n of [SIGNED_SEQNO, SIGNED_SEQNO - 1, 0]) {
      const store = new MemStore();
      const first = await unknownSend(store);
      const sc = screen({ store, locks: first.locks, seqno: async () => n });
      await sc.refresh();
      assert.equal(sc.s.unknown, true, `seqno ${n}`);
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
      assert.equal(sc.calls.done, 0);
      assert.equal(createSendLocks(() => store).read(WALLET_A).locked, true);
    }
  });
  it("seqno past the signed seqno clears the lock exactly once, unlocks the screen, then onDone", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    let clears = 0;
    const locks: SendLocks = { ...first.locks, clear: (f) => { clears++; return first.locks.clear(f); } };
    const sc = screen({ store, locks, seqno: async () => SIGNED_SEQNO + 1 });
    await Promise.all([sc.refresh(), sc.refresh()]); // double tap on Refresh
    assert.equal(clears, 1);
    assert.equal(sc.calls.readSeqno, 1);
    assert.equal(sc.calls.done, 1);
    assert.equal(sc.s.unknown, false);
    assert.equal(canLeave(sc.s), true);
    assert.equal(store.map.size, 0);
    assert.equal(createSendLocks(() => store).read(WALLET_A).locked, false); // after reload too
    await sc.refresh(); // nothing left to resolve
    assert.equal(clears, 1);
  });
  it("a removal storage refuses stays locked (fail closed)", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    store.fail.remove = true;
    const sc = screen({ store, locks: first.locks, seqno: async () => SIGNED_SEQNO + 5 });
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
    assert.equal(sc.calls.done, 0);
  });
  it("no time-based unlock: however much time passes, only a seqno read past the signed seqno clears", async () => {
    // The controller takes no clock at all; validUntil is not exposed by either execute client.
    const store = new MemStore();
    const first = await unknownSend(store);
    const sc = screen({ store, locks: first.locks, seqno: async () => SIGNED_SEQNO });
    for (let i = 0; i < 3; i++) await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.calls.executeTon + sc.calls.executeUsdt, 0, "never resent");
  });
  it("the unknown screen may be closed (the lock persists) but not navigated", async () => {
    const store = new MemStore();
    const sc = await unknownSend(store);
    assert.equal(canClose(sc.s), true);
    assert.equal(canLeave(sc.s), false);
    assert.equal(sendReducer(sc.s, { type: "back" }), sc.s);
  });
});

describe("synchronous gate: double tap / concurrent confirm", () => {
  it("two Send taps from the same idle review snapshot: execute once, busy and result not clobbered", async () => {
    let release!: (r: TonTransferResult) => void;
    let executing = false; // what tonTransferInFlight would report once execute has started
    const store = new MemStore();
    const sc = screen({
      store, inFlight: () => executing,
      tonResult: () => { executing = true; return new Promise<TonTransferResult>((r) => { release = (v) => { executing = false; r(v); }; }); },
    });
    await sc.review();
    const snapshot = sc.s;
    assert.equal(snapshot.busy, null);
    const first = runSend(snapshot, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    const second = runSend(snapshot, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    await second;
    assert.equal(sc.calls.executeTon, 1);
    assert.notEqual(sc.s.busy, null, "busy kept by the real attempt");
    assert.equal(sc.s.error, null, "no in-flight failure dispatched over it");
    assert.ok(!sc.calls.dispatched.some((a) => a.type === "failed"));
    release({ status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never });
    await first;
    assert.match(sc.s.result!, /^Sent 1 GRAM/);
    assert.equal(sc.calls.executeTon, 1);
  });
  it("two Review taps from the same snapshot: prepare once", async () => {
    const store = new MemStore();
    const sc = screen({ store });
    const typed: SendState = { ...initialSendState(WALLET_A), to: OTHER_UQ, step: "amount", amount: "1" };
    await Promise.all([runPrepare(typed, WALLET_A, BAL, sc.deps, sc.dispatch), runPrepare(typed, WALLET_A, BAL, sc.deps, sc.dispatch)]);
    assert.equal(sc.calls.prepareTon, 1);
    assert.equal(sc.s.step, "review");
  });
  it("Send tapped while Review is still preparing does nothing", async () => {
    const store = new MemStore();
    const sc = screen({ store });
    await sc.review();
    const reviewed = sc.s;
    sc.deps.gate.held = true; // an attempt from this screen is in progress
    await runSend(reviewed, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    assert.equal(sc.calls.executeTon, 0);
    assert.equal(sc.s, reviewed);
  });
  it("the gate is released after success, error and unknown", async () => {
    for (const r of [{ status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never }, new Error("x"), { status: "unknown" }] as (TonTransferResult | Error)[]) {
      const sc = screen({ store: new MemStore(), tonResult: r });
      await sc.review();
      await sc.send();
      assert.equal(sc.deps.gate.held, false);
    }
  });
  it("another app path's send in flight (not this screen's) still shows the in-flight message", async () => {
    const sc = screen({ store: new MemStore(), inFlight: () => true });
    const typed: SendState = { ...initialSendState(WALLET_A), to: OTHER_UQ, step: "amount", amount: "1" };
    await runPrepare(typed, WALLET_A, BAL, sc.deps, sc.dispatch);
    assert.equal(sc.s.error, IN_FLIGHT_MESSAGE);
    assert.equal(sc.calls.prepareTon, 0);
  });
});

describe("normal send still works", () => {
  it("GRAM and USDT: prepare once, execute once, confirmed, onDone, no lock", async () => {
    for (const asset of ["GRAM", "USDT"] as const) {
      const store = new MemStore();
      const sc = screen({ store });
      await sc.review(asset);
      await sc.send();
      assert.equal(asset === "GRAM" ? sc.calls.executeTon : sc.calls.executeUsdt, 1);
      assert.match(sc.s.result!, new RegExp(`^Sent 1 ${asset}`));
      assert.equal(sc.calls.done, 1);
      assert.equal(store.map.size, 0);
    }
  });
});
