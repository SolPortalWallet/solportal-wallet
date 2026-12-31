import { buildJettonSendLedger, jettonSendAsset } from "./ton-jetton-send.ts";
// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// The wallet-scoped unknown-send lock and the synchronous send gate, driven through the real
// reducer + controller (ton-send-flow.ts) with mocked prepare/execute/seqno clients and an
// in-memory Storage. No network, no signer, no browser.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import {
  IN_FLIGHT_MESSAGE, LOCK_STUCK_MESSAGE, LOCK_UNREADABLE_MESSAGE, LOCK_WRITE_FAILED_MESSAGE, RECOVERY_NEEDS_CHECK_MESSAGE, REFRESH_FAILED_MESSAGE,
  NOT_CONFIRMED_MESSAGE, REFRESH_PENDING_MESSAGE, UNKNOWN_RESULT_MESSAGE, canClose, canLeave, initialSendState, lockOpen, runCheckActivity, runPrepare, runRecover,
  runRefresh, runSend, sendReducer, type SendAction, type SendDeps, type SendState,
} from "./ton-send-flow.ts";
import { TON_LOCK_EXPIRY_RECHECK_MS, TON_SEND_LOCK_PREFIX, createSendLocks, parseSendLock, sameSendLock, sendLockExpiryCandidate, sendLockResolved, sendLockSeqnoAdvanced, type SendLockStateRead, type SendLocks } from "./ton-send-lock.ts";
import { recipientState, type SendBalances } from "./ton-send-rules.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import { TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, type PreparedTonTransfer, type TonBeforeBroadcast, type TonTransferResult, type TonWalletState } from "./ton-send-client.ts";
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

const VALID_UNTIL = 1_800_000_120; // what the mocked clients "signed" (chain time + 120)
const walletState = (seqno = SIGNED_SEQNO): TonWalletState => ({ state: "active", balanceNano: (100n * G).toString(), seqno, lastLt: "1", syncUtime: 1, destinationState: "active" });
const preparedTon = (from: string, amountNano: bigint): PreparedTonTransfer => ({ from, to: DEST, bounceable: false, amountNano, comment: null, state: walletState() });
const preparedUsdt = (from: string, amountUnits: bigint): PreparedUsdt =>
  ({ from, to: DEST, amountUnits, comment: null, state: walletState(), wallet: { jettonWallet: DEST, units: "40000000", deployed: true }, asset: jettonSendAsset("usdt")!, ledger: (() => { const l = buildJettonSendLedger({ asset: jettonSendAsset("usdt")!, amountUnits, destination: DEST, balanceUnits: 40_000_000n, capSharePct: 1, valueGram: 1 }); if (!l.ok) throw new Error(l.reason); return l.value; })(), valueGram: 1, capSharePct: 1 });

type Outcome<R> = R | Error | (() => Promise<R>);

/**
 * One mounted Send screen. `store` is the device's localStorage (shared across mounts and
 * reloads); `locks` is the app's lock book (shared across mounts, new on reload); `gate` is
 * the screen controller's gate.
 *
 * The mocked execute clients behave like the real ones (ton-send-client.ts / ton-jetton-client.ts):
 * `preError` is thrown before the hook (validation, fee, changed wallet: nothing sent); otherwise
 * beforeBroadcast is awaited with the signed { seqno, validUntil }, a throw there stops before
 * broadcast (calls.broadcast stays 0), and only then the outcome is returned or thrown.
 * `noHook` models a client that never calls the hook.
 */
function screen(o: {
  store: MemStore; locks?: SendLocks; from?: string;
  tonResult?: Outcome<TonTransferResult>;
  usdtResult?: Outcome<UsdtResult>;
  preError?: Error;
  signed?: { seqno?: number; validUntil?: number };
  noHook?: boolean;
  seqno?: () => Promise<number | null>;
  state?: () => Promise<SendLockStateRead | null>;
  inFlight?: () => boolean;
  wait?: (ms: number) => Promise<void>;
}) {
  const locks = o.locks ?? createSendLocks(() => o.store);
  let from = o.from ?? WALLET_A;
  let state: SendState = initialSendState(from, "GRAM", lockOpen(locks.read(from))); // the screen's lazy init
  const calls = { prepareTon: 0, prepareJetton: 0, executeTon: 0, executeJetton: 0, broadcast: 0, hook: [] as { seqno: number; validUntil: number }[], readState: 0, waits: [] as number[], done: 0, dispatched: [] as SendAction[] };
  async function client<R>(i: { expectedState: TonWalletState; beforeBroadcast: TonBeforeBroadcast }, r: Outcome<R>): Promise<R> {
    if (o.preError) throw o.preError;
    if (!o.noHook) {
      const signed = { seqno: o.signed?.seqno ?? i.expectedState.seqno, validUntil: o.signed?.validUntil ?? VALID_UNTIL };
      calls.hook.push(signed);
      await i.beforeBroadcast(signed);
    }
    calls.broadcast++;
    if (typeof r === "function") return (r as () => Promise<R>)();
    if (r instanceof Error) throw r;
    return r;
  }
  const deps: SendDeps = {
    prepareTon: async (i) => { calls.prepareTon++; return preparedTon(i.from, i.amountNano); },
    prepareJetton: async (i) => { calls.prepareJetton++; return preparedUsdt(i.from, i.amountUnits); },
    executeTon: async (i) => {
      calls.executeTon++; i.onPhase("sending");
      return client<TonTransferResult>(i, o.tonResult ?? { status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never });
    },
    executeJetton: async (i) => {
      calls.executeJetton++;
      return client<UsdtResult>(i, o.usdtResult ?? { status: "confirmed", hash: "fedcba9876543210" });
    },
    inFlight: o.inFlight ?? (() => false),
    errText: (e) => (e instanceof Error ? e.message : "error"),
    lock: locks,
    readState: async () => {
      calls.readState++;
      if (o.state) return o.state();
      const n = await (o.seqno ?? (async () => null))();
      return n === null ? null : { seqno: n, syncUtime: null };
    },
    wait: async (ms) => { calls.waits.push(ms); if (o.wait) await o.wait(ms); },
    gate: { held: false },
  };
  const dispatch = (a: SendAction) => { calls.dispatched.push(a); state = sendReducer(state, a); };
  return {
    get s() { return state; }, calls, deps, dispatch, locks,
    onDone: () => { calls.done++; },
    /** The screen's useEffect on a `from` prop change. */
    switchTo(next: string) { from = next; dispatch({ type: "wallet", from: next, locked: lockOpen(locks.read(next)) }); },
    async review(asset: "GRAM" | "USDT" = "GRAM", keys = "1") {
      dispatch({ type: "asset", asset });
      dispatch({ type: "to", value: OTHER_UQ });
      dispatch({ type: "go", step: "amount" });
      for (const k of keys) dispatch({ type: "key", key: k as never });
      await runPrepare(state, from, BAL, deps, dispatch);
    },
    send() { return runSend(state, from, deps, dispatch, () => { calls.done++; }); },
    refresh() { return runRefresh(state, from, deps, dispatch, () => { calls.done++; }); },
    checkActivity() { runCheckActivity(state, from, dispatch, () => { calls.done++; }); },
    recover() { return runRecover(state, from, deps, dispatch, () => { calls.done++; }); },
  };
}

/** Run a send to an unknown outcome on a fresh screen; returns that screen. */
async function unknownSend(store: MemStore, locks?: SendLocks, asset: "GRAM" | "USDT" = "GRAM") {
  const sc = screen({ store, locks, tonResult: { status: "unknown" }, usdtResult: { status: "unknown" } });
  await sc.review(asset);
  await sc.send();
  assert.equal(sc.s.unknown, true);
  assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
  return sc;
}

describe("unknown-send lock: what is stored", () => {
  it("only { v: 2, from, asset, seqno, validUntil } under one per-wallet key; seqno and validUntil exactly as signed", async () => {
    const store = new MemStore();
    const sc = await unknownSend(store);
    assert.deepEqual(sc.calls.hook, [{ seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL }]);
    assert.deepEqual([...store.map.keys()], [TON_SEND_LOCK_PREFIX + ID_A]);
    const saved = JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!);
    assert.deepEqual(saved, { v: 2, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL });
    assert.deepEqual(Object.keys(saved).sort(), ["asset", "from", "seqno", "v", "validUntil"]);
  });
  it("USDT unknown records asset USDT with the same wallet seqno", async () => {
    const store = new MemStore();
    await unknownSend(store, undefined, "USDT");
    assert.equal(JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!).asset, "USDT");
  });
  it("confirmed and failed clear the pre-broadcast lock (expired does not); a pre-hook error never writes one", async () => {
    for (const r of [{ status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never }, { status: "failed" }] as TonTransferResult[]) {
      const store = new MemStore();
      const sc = screen({ store, tonResult: r });
      await sc.review();
      await sc.send();
      assert.equal(sc.calls.broadcast, 1, r.status);
      assert.equal(store.map.size, 0, r.status);
      assert.equal(sc.locks.read(WALLET_A).locked, false);
      assert.equal(sc.s.unknown, false);
      assert.equal(sc.calls.done, 1);
    }
    const store = new MemStore();
    const sc = screen({ store, preError: new Error("Nothing was sent.") });
    await sc.review();
    await sc.send();
    assert.equal(sc.calls.hook.length, 0);
    assert.equal(sc.calls.broadcast, 0);
    assert.equal(store.map.size, 0);
    assert.equal(sc.s.error, "Nothing was sent.");
    assert.equal(sc.s.unknown, false);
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
    assert.deepEqual(reloaded.locks.read(WALLET_A), { locked: true, lock: { v: 2, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL } });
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
  it("a seqno-only (v1) fallback lock storage refuses still holds for this session via the mirror", async () => {
    // Only reachable with a client that reports unknown without calling beforeBroadcast.
    const store = new MemStore();
    store.fail.set = true;
    const sc = screen({ store, noHook: true, tonResult: { status: "unknown" } });
    await sc.review();
    await sc.send();
    assert.equal(sc.s.unknown, true);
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
      assert.equal(sc.calls.prepareTon + sc.calls.prepareJetton, 0, asset);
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
      assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 0, asset);
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
      locks.clear(WALLET_A);
    }
  });
});

describe("unknown-send lock: fails closed", () => {
  const corrupt = ["{", "null", "[]", '"x"', JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7 }),
    JSON.stringify({ v: 3, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: 9 }), JSON.stringify({ v: 1, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: 9 }),
    JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: 0 }), JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: -5 }),
    JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: 1.5 }), JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: "9" }),
    JSON.stringify({ v: 2, from: WALLET_B, asset: "GRAM", seqno: 7, validUntil: 9 }),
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
    assert.equal(sc.calls.readState, 0);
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
      assert.equal(sc.calls.readState, 1);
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
    const locks: SendLocks = { ...first.locks, clearIfSame: (f, l) => { clears++; return first.locks.clearIfSame(f, l); } };
    const sc = screen({ store, locks, seqno: async () => SIGNED_SEQNO + 1 });
    await Promise.all([sc.refresh(), sc.refresh()]); // double tap on Refresh
    assert.equal(clears, 1);
    assert.equal(sc.calls.readState, 1);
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
  it("no device-clock unlock: an equal seqno with no chain time never clears, however often Refresh is tapped", async () => {
    // The controller takes no clock at all; only the state read's syncUtime can prove expiry.
    const store = new MemStore();
    const first = await unknownSend(store);
    const sc = screen({ store, locks: first.locks, seqno: async () => SIGNED_SEQNO });
    for (let i = 0; i < 3; i++) await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 0, "never resent");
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
      assert.equal(asset === "GRAM" ? sc.calls.executeTon : sc.calls.executeJetton, 1);
      assert.match(sc.s.result!, new RegExp(`^Sent 1 ${asset}`));
      assert.equal(sc.calls.done, 1);
      assert.equal(store.map.size, 0);
    }
  });
});

describe("expiry unlock: chain time from the state read only", () => {
  const v2 = { v: 2 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL };
  const v1 = { v: 1 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO };
  it("sendLockResolved: the exact rule", () => {
    const cases: [typeof v2 | typeof v1, SendLockStateRead | null, boolean, string][] = [
      [v2, { seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL + 31 }, true, "equal seqno, chain time > validUntil + 30"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL + 30 }, false, "== validUntil + 30"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL }, false, "== validUntil"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL - 100 }, false, "before validUntil"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: null }, false, "missing syncUtime"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: Number.NaN }, false, "NaN syncUtime"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: 1.5e9 + 0.5 }, false, "fractional syncUtime"],
      [v2, { seqno: SIGNED_SEQNO, syncUtime: "9999999999" as never }, false, "string syncUtime"],
      [v2, { seqno: SIGNED_SEQNO + 1, syncUtime: null }, true, "seqno advanced"],
      [v2, { seqno: SIGNED_SEQNO - 1, syncUtime: VALID_UNTIL + 10_000 }, false, "stale lower seqno, even long after"],
      [v2, { seqno: Number.NaN, syncUtime: VALID_UNTIL + 10_000 }, false, "missing seqno"],
      [v2, null, false, "failed read"],
      [v1, { seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL + 10_000_000 }, false, "v1 never expiry-unlocks"],
      [v1, { seqno: SIGNED_SEQNO + 1, syncUtime: null }, true, "v1 seqno advance"],
    ];
    // One read: only a seqno advance resolves. Two identical reads: the expiry rows resolve too.
    for (const [lock, read, want, why] of cases) {
      const advance = !!read && Number.isSafeInteger(read.seqno) && read.seqno > SIGNED_SEQNO;
      assert.equal(sendLockResolved(lock, read), want && advance, `single read: ${why}`);
      assert.equal(sendLockResolved(lock, read, read), want, `two reads: ${why}`);
    }
  });
  it("Refresh: equal seqno + syncUtime > validUntil + 30 clears; == +30, less, or missing stays locked", async () => {
    for (const [syncUtime, clears] of [[VALID_UNTIL + 31, true], [VALID_UNTIL + 30, false], [VALID_UNTIL, false], [null, false]] as [number | null, boolean][]) {
      const store = new MemStore();
      const first = await unknownSend(store);
      const sc = screen({ store, locks: first.locks, state: async () => ({ seqno: SIGNED_SEQNO, syncUtime }) });
      await sc.refresh();
      assert.equal(sc.s.unknown, !clears, String(syncUtime));
      assert.equal(store.map.size, clears ? 0 : 1);
      assert.equal(sc.calls.done, clears ? 1 : 0);
      assert.equal(sc.calls.readState, clears ? 2 : 1, "two reads only when the first looks expired");
      assert.deepEqual(sc.calls.waits, clears ? [TON_LOCK_EXPIRY_RECHECK_MS] : []);
      if (!clears) assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
    }
  });
  it("Refresh: lower/stale seqno with a late chain time, a failed read, and a throwing read stay locked", async () => {
    const reads: (() => Promise<SendLockStateRead | null>)[] = [
      async () => ({ seqno: SIGNED_SEQNO - 1, syncUtime: VALID_UNTIL + 9999 }),
      async () => null,
      async () => { throw new Error("502"); },
      async () => ({ seqno: -1, syncUtime: VALID_UNTIL + 9999 }),
    ];
    for (const state of reads) {
      const store = new MemStore();
      const first = await unknownSend(store);
      const sc = screen({ store, locks: first.locks, state });
      await sc.refresh();
      assert.equal(sc.s.unknown, true);
      assert.ok([REFRESH_PENDING_MESSAGE, REFRESH_FAILED_MESSAGE].includes(sc.s.error!));
      assert.equal(createSendLocks(() => store).read(WALLET_A).locked, true);
    }
  });
  it("a v1 lock written by #235 is still read, never expiry-unlocks, and clears on a seqno advance", async () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, JSON.stringify({ v: 1, from: WALLET_A, asset: "USDT", seqno: SIGNED_SEQNO }));
    let read: SendLockStateRead = { seqno: SIGNED_SEQNO, syncUtime: 4_000_000_000 };
    const sc = screen({ store, state: async () => read });
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.corrupt, false);
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
    read = { seqno: SIGNED_SEQNO + 1, syncUtime: null };
    await sc.refresh();
    assert.equal(sc.s.unknown, false);
    assert.equal(store.map.size, 0);
  });
});

describe("reload mid-broadcast (mocked clients through the real controller)", () => {
  for (const asset of ["GRAM", "USDT"] as const) {
    it(`${asset}: lock present after a simulated reload before the outcome; cleared on confirmed/failed, kept on unknown/expired`, async () => {
      const outcomes = asset === "GRAM"
        ? [{ status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never }, { status: "failed" }, { status: "expired" }, { status: "unknown" }] as TonTransferResult[]
        : [{ status: "confirmed", hash: "fedcba9876543210" }, { status: "failed" }, { status: "expired" }, { status: "unknown" }] as UsdtResult[];
      for (const outcome of outcomes) {
        const store = new MemStore();
        let release!: () => void;
        const pending = () => new Promise<never>((r) => { release = () => r(outcome as never); });
        const sc = screen({ store, tonResult: pending as never, usdtResult: pending as never });
        await sc.review(asset);
        const sending = sc.send();
        await new Promise((r) => setImmediate(r));
        // The page reloads here: new lock book, same storage.
        const after = screen({ store, locks: createSendLocks(() => store) });
        assert.equal(after.s.unknown, true, outcome.status);
        assert.deepEqual(after.locks.read(WALLET_A), { locked: true, lock: { v: 2, from: WALLET_A, asset, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL } });
        await runPrepare({ ...initialSendState(WALLET_A, asset), to: OTHER_UQ, step: "amount", amount: "1" }, WALLET_A, BAL, after.deps, after.dispatch);
        assert.equal(after.calls.prepareTon + after.calls.prepareJetton, 0);
        release();
        await sending;
        const kept = outcome.status === "unknown" || outcome.status === "expired"; // expired is device-clock based
        assert.equal(store.map.has(TON_SEND_LOCK_PREFIX + ID_A), kept, outcome.status);
        assert.equal(sc.s.unknown, kept);
        assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 1, "one send");
      }
    });
  }
  it("after the hook: not_sent / rejected clear; any other throw keeps the lock and shows unknown", async () => {
    for (const [err, clears] of [[new Error(TON_NOT_SENT_MESSAGE), true], [new Error(TON_REJECTED_MESSAGE), true], [new Error("socket hang up"), false], [new TypeError("x is undefined"), false], [new Error("TON refused the message."), false]] as [Error, boolean][]) {
      for (const asset of ["GRAM", "USDT"] as const) {
        const store = new MemStore();
        const sc = screen({ store, tonResult: err, usdtResult: err });
        await sc.review(asset);
        await sc.send();
        assert.equal(sc.calls.broadcast, 1);
        assert.equal(store.map.has(TON_SEND_LOCK_PREFIX + ID_A), !clears, `${asset} ${err.message}`);
        assert.equal(sc.s.unknown, !clears);
        if (clears) assert.equal(sc.s.error, err.message);
        else assert.equal(sc.s.result, UNKNOWN_RESULT_MESSAGE);
      }
    }
  });
  it("a resolved outcome whose clear storage refuses stays locked behind Refresh (fail closed)", async () => {
    const store = new MemStore();
    const sc = screen({ store, tonResult: { status: "failed" } });
    await sc.review();
    store.fail.remove = true;
    await sc.send();
    assert.equal(sc.s.unknown, true);
    assert.match(sc.s.result!, /didn't go out/);
    assert.equal(sc.s.error, LOCK_STUCK_MESSAGE);
    assert.equal(createSendLocks(() => store).read(WALLET_A).locked, true);
  });
  it("a client that reports unknown without the hook still gets the seqno-only v1 lock", async () => {
    const store = new MemStore();
    const sc = screen({ store, noHook: true, tonResult: { status: "unknown" } });
    await sc.review();
    await sc.send();
    assert.deepEqual(JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!), { v: 1, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO });
  });
});

describe("refused pre-broadcast lock write: zero broadcast calls", () => {
  // `corrupt`: storage now reads back something that isn't provably this send's record, so the
  // set-failure cleanup must not delete it (it could be another tab's): corrupt-lock recovery.
  const cases: [string, (store: MemStore) => SendLocks, boolean][] = [
    ["setItem throws", (st) => { st.fail.set = true; return createSendLocks(() => st); }, false],
    ["no storage at all", () => createSendLocks(() => null), false],
    ["read-back differs", (st) => createSendLocks(() => ({ getItem: (k) => (st.map.has(k) ? "{}" : null), setItem: (k, v) => st.setItem(k, v), removeItem: (k) => st.removeItem(k) })), true],
  ];
  for (const [name, make, corrupt] of cases) {
    it(name, async () => {
      for (const asset of ["GRAM", "USDT"] as const) {
        const store = new MemStore();
        const sc = screen({ store, locks: make(store) });
        await sc.review(asset);
        assert.equal(sc.s.step, "review");
        await sc.send();
        assert.equal(sc.calls.hook.length, 1, asset);
        assert.equal(sc.calls.broadcast, 0, asset);
        assert.equal(sc.s.error, LOCK_WRITE_FAILED_MESSAGE);
        assert.equal(sc.s.unknown, corrupt);
        assert.equal(sc.s.corrupt, corrupt);
        assert.equal(sc.deps.gate.held, false);
      }
    });
  }
  it("a hook seqno that differs from the reviewed seqno, or a bad validUntil, aborts", async () => {
    for (const signed of [{ seqno: SIGNED_SEQNO + 1 }, { validUntil: 0 }, { validUntil: 1.5 }]) {
      const store = new MemStore();
      const sc = screen({ store, signed });
      await sc.review();
      await sc.send();
      assert.equal(sc.calls.broadcast, 0, JSON.stringify(signed));
      assert.equal(store.map.size, 0);
      assert.equal(sc.s.error, LOCK_WRITE_FAILED_MESSAGE);
    }
  });
  it("a lock another tab wrote after the screen's check aborts the hook (not overwritten)", async () => {
    const store = new MemStore();
    const other = JSON.stringify({ v: 1, from: WALLET_A, asset: "USDT", seqno: 3 });
    let n = 0;
    const sc = screen({ store, inFlight: () => { if (++n === 2) store.map.set(TON_SEND_LOCK_PREFIX + ID_A, other); return false; } });
    await sc.review();
    await sc.send();
    assert.equal(sc.calls.broadcast, 0);
    assert.equal(store.map.get(TON_SEND_LOCK_PREFIX + ID_A), other);
  });
});

describe("corrupt-lock recovery", () => {
  const ID_B = tonAddressIdentity(WALLET_B)!;
  it("requires the activity check, then the duplicate acknowledgment; clears only this wallet", async () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{garbage");
    store.map.set(TON_SEND_LOCK_PREFIX + ID_B, "{also-garbage");
    const sc = screen({ store, seqno: async () => 999 });
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.corrupt, true);
    await sc.recover();
    assert.equal(sc.s.error, RECOVERY_NEEDS_CHECK_MESSAGE);
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true }); // before the check: ignored
    assert.equal(sc.s.duplicateAck, false);
    await sc.recover();
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A));
    sc.checkActivity();
    assert.equal(sc.s.activityChecked, true);
    assert.equal(sc.calls.done, 1, "Home refetched activity");
    await sc.recover(); // checked but not acknowledged
    assert.equal(sc.s.error, RECOVERY_NEEDS_CHECK_MESSAGE);
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A));
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true });
    await sc.recover();
    assert.equal(store.map.has(TON_SEND_LOCK_PREFIX + ID_A), false);
    assert.equal(store.map.get(TON_SEND_LOCK_PREFIX + ID_B), "{also-garbage", "other wallet untouched");
    assert.equal(sc.s.unknown, false);
    assert.equal(sc.s.corrupt, false);
    assert.equal(sc.calls.readState, 0, "no state read used");
    assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 0, "nothing resent");
    sc.switchTo(WALLET_B);
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.corrupt, true);
    assert.equal(sc.s.activityChecked, false, "B starts its own recovery");
  });
  it("never offered for a valid lock: check, acknowledgment and recover do nothing; Refresh rules apply", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    const sc = screen({ store, locks: first.locks });
    assert.equal(sc.s.corrupt, false);
    sc.checkActivity();
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true });
    await sc.recover();
    assert.equal(sc.s.activityChecked, false);
    assert.equal(sc.s.duplicateAck, false);
    assert.equal(sc.calls.done, 0);
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A));
  });
  it("a lock that became readable before the final tap is not cleared by recovery", async () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{");
    const sc = screen({ store });
    sc.checkActivity();
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true });
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, JSON.stringify({ v: 2, from: WALLET_A, asset: "GRAM", seqno: 7, validUntil: VALID_UNTIL }));
    await sc.recover();
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A));
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.corrupt, false);
  });
  it("a removal storage refuses stays locked", async () => {
    const store = new MemStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{");
    store.fail.remove = true;
    const sc = screen({ store });
    sc.checkActivity();
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true });
    await sc.recover();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
  });
  it("Refresh on a corrupt lock flags it for recovery and reads nothing", async () => {
    const store = new MemStore();
    const first = await unknownSend(store);
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{");
    const sc = screen({ store, locks: createSendLocks(() => store) });
    const unflagged = { ...first.s, corrupt: false }; // a screen opened before the lock went bad
    await runRefresh(unflagged, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    assert.equal(sc.calls.readState, 0);
    assert.equal(sc.s.corrupt, true);
  });
});

describe("chain proof only: client `expired` and split state reads (follow-up to #239)", () => {
  const PAST = VALID_UNTIL + 31; // chain time that, on its own, looks expired
  const NOT_YET = VALID_UNTIL + 30; // exactly +30: not expired
  const BANNED = /expired|send again|nothing was sent/i;
  /** Counts removals, so "clears exactly once" is checked on the storage itself. */
  class CountingStore extends MemStore {
    removes = 0;
    override removeItem(k: string) { this.removes++; super.removeItem(k); }
  }
  /** A locked screen (v2, signed seqno 7, validUntil VALID_UNTIL) whose Refresh reads come from `reads` in order. */
  async function lockedWith(asset: "GRAM" | "USDT", reads: (SendLockStateRead | null | Error)[], extra: { wait?: (ms: number) => Promise<void> } = {}) {
    const store = new CountingStore();
    const first = await unknownSend(store, undefined, asset);
    let i = 0;
    const sc = screen({
      store, locks: first.locks, wait: extra.wait,
      state: async () => { const r = reads[i++]; if (r instanceof Error) throw r; return r ?? null; },
    });
    assert.equal(sc.s.unknown, true);
    return { store, sc, first };
  }
  const stillLocked = (store: MemStore, why: string) => {
    assert.ok(store.map.has(TON_SEND_LOCK_PREFIX + ID_A), why);
    assert.equal(createSendLocks(() => store).read(WALLET_A).locked, true, why);
  };

  for (const asset of ["GRAM", "USDT"] as const) {
    it(`${asset}: fast device clock — the client says expired: lock kept, "Not confirmed yet" + Refresh, never cleared, never resent`, async () => {
      const store = new CountingStore();
      const sc = screen({ store, tonResult: { status: "expired" }, usdtResult: { status: "expired" }, state: async () => ({ seqno: SIGNED_SEQNO, syncUtime: VALID_UNTIL - 5 }) });
      await sc.review(asset);
      await sc.send();
      assert.equal(sc.calls.broadcast, 1);
      assert.equal(store.removes, 0, "no clear");
      assert.deepEqual(JSON.parse(store.map.get(TON_SEND_LOCK_PREFIX + ID_A)!), { v: 2, from: WALLET_A, asset, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL });
      assert.equal(sc.s.unknown, true, "Refresh shown, close/back/resend refused");
      assert.equal(sc.s.result, NOT_CONFIRMED_MESSAGE);
      assert.doesNotMatch(sc.s.result!, BANNED);
      assert.equal(canLeave(sc.s), false);
      assert.equal(sc.calls.done, 0, "not reported as resolved");
      // The chain says it is NOT past validUntil yet: Refresh keeps it.
      await sc.refresh();
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
      stillLocked(store, "chain not past validUntil");
      // A reopen still shows it locked, and a new send is refused before prepare/execute.
      const again = screen({ store, locks: sc.locks });
      assert.equal(again.s.unknown, true);
      await runPrepare({ ...initialSendState(WALLET_A, asset), to: OTHER_UQ, step: "amount", amount: "1" }, WALLET_A, BAL, again.deps, again.dispatch);
      await runSend({ ...initialSendState(WALLET_A, asset), step: "review", review: sc.s.review ?? { asset: "GRAM", p: preparedTon(WALLET_A, G) } }, WALLET_A, again.deps, again.dispatch, () => {});
      assert.equal(again.calls.prepareTon + again.calls.prepareJetton + again.calls.executeTon + again.calls.executeJetton, 0);
      assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 1);
    });

    it(`${asset}: both reads prove expiry → clears exactly once, after the injected wait`, async () => {
      const { store, sc } = await lockedWith(asset, [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST + 3 }]);
      await sc.refresh();
      assert.equal(sc.s.unknown, false);
      assert.equal(store.removes, 1, "one removal");
      assert.equal(store.map.size, 0);
      assert.equal(sc.calls.readState, 2);
      assert.deepEqual(sc.calls.waits, [TON_LOCK_EXPIRY_RECHECK_MS]);
      assert.ok(TON_LOCK_EXPIRY_RECHECK_MS >= 3_000);
      assert.equal(sc.calls.done, 1);
      await sc.refresh(); // nothing left to do
      assert.equal(store.removes, 1);
      assert.equal(sc.calls.readState, 2);
      assert.equal(sc.calls.executeTon + sc.calls.executeJetton, 0, "nothing resent");
    });

    it(`${asset}: equal syncUtime on both reads (≥, not >) clears`, async () => {
      const { store, sc } = await lockedWith(asset, [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST }]);
      await sc.refresh();
      assert.equal(sc.s.unknown, false);
      assert.equal(store.removes, 1);
    });

    const LOCKED: [string, (SendLockStateRead | null | Error)[], string, number][] = [
      // [why, reads, expected error, expected readState calls]
      ["null syncUtime on the first read", [{ seqno: SIGNED_SEQNO, syncUtime: null }, { seqno: SIGNED_SEQNO, syncUtime: PAST }], REFRESH_PENDING_MESSAGE, 1],
      ["null syncUtime on the second read", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: null }], REFRESH_PENDING_MESSAGE, 2],
      ["lagging node: lower seqno on the first read", [{ seqno: SIGNED_SEQNO - 1, syncUtime: PAST + 999 }, { seqno: SIGNED_SEQNO, syncUtime: PAST }], REFRESH_PENDING_MESSAGE, 1],
      ["lagging node: lower seqno on the second read", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO - 1, syncUtime: PAST + 5 }], REFRESH_PENDING_MESSAGE, 2],
      ["reads disagree: seqno differs (second higher)", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO + 1, syncUtime: PAST + 5 }], REFRESH_PENDING_MESSAGE, 2],
      ["reads disagree: syncUtime goes backwards", [{ seqno: SIGNED_SEQNO, syncUtime: PAST + 10 }, { seqno: SIGNED_SEQNO, syncUtime: PAST + 9 }], REFRESH_PENDING_MESSAGE, 2],
      ["second read fails (null)", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, null], REFRESH_FAILED_MESSAGE, 2],
      ["second read throws", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, new Error("502")], REFRESH_FAILED_MESSAGE, 2],
      ["second read has an invalid seqno", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: Number.NaN, syncUtime: PAST + 5 }], REFRESH_FAILED_MESSAGE, 2],
      ["only the first read proves (second at exactly +30)", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: NOT_YET }], REFRESH_PENDING_MESSAGE, 2],
      ["second read has a fractional syncUtime", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST + 0.5 }], REFRESH_PENDING_MESSAGE, 2],
      ["exactly validUntil + 30 on both reads", [{ seqno: SIGNED_SEQNO, syncUtime: NOT_YET }, { seqno: SIGNED_SEQNO, syncUtime: NOT_YET }], REFRESH_PENDING_MESSAGE, 1],
      ["first read fails", [null, { seqno: SIGNED_SEQNO, syncUtime: PAST }], REFRESH_FAILED_MESSAGE, 1],
    ];
    for (const [why, reads, error, readCalls] of LOCKED) {
      it(`${asset}: ${why} → stays locked`, async () => {
        const { store, sc } = await lockedWith(asset, reads);
        await sc.refresh();
        assert.equal(sc.s.unknown, true, why);
        assert.equal(sc.s.error, error, why);
        assert.equal(store.removes, 0, why);
        stillLocked(store, why);
        assert.equal(sc.calls.readState, readCalls, why);
        assert.equal(sc.calls.done, 0);
        assert.equal(sc.calls.executeTon + sc.calls.executeJetton + sc.calls.prepareTon + sc.calls.prepareJetton, 0, "never resent");
      });
    }

    it(`${asset}: a seqno advance clears on one read, without the wait`, async () => {
      const { store, sc } = await lockedWith(asset, [{ seqno: SIGNED_SEQNO + 1, syncUtime: null }]);
      await sc.refresh();
      assert.equal(sc.s.unknown, false);
      assert.equal(store.removes, 1);
      assert.equal(sc.calls.readState, 1);
      assert.deepEqual(sc.calls.waits, []);
    });
  }

  it("pure rule: a single read is only a candidate; higher, lower or v1 are never expiry candidates", () => {
    const v2 = { v: 2 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL };
    const v1 = { v: 1 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO };
    assert.equal(sendLockExpiryCandidate(v2, { seqno: SIGNED_SEQNO, syncUtime: PAST }), true);
    assert.equal(sendLockExpiryCandidate(v2, { seqno: SIGNED_SEQNO + 1, syncUtime: PAST }), false, "higher seqno is the advance path, not expiry");
    assert.equal(sendLockExpiryCandidate(v2, { seqno: SIGNED_SEQNO - 1, syncUtime: PAST }), false);
    assert.equal(sendLockExpiryCandidate(v2, { seqno: SIGNED_SEQNO, syncUtime: NOT_YET }), false);
    assert.equal(sendLockExpiryCandidate(v2, null), false);
    assert.equal(sendLockExpiryCandidate(v1, { seqno: SIGNED_SEQNO, syncUtime: 4_000_000_000 }), false);
    assert.equal(sendLockSeqnoAdvanced(v2, { seqno: SIGNED_SEQNO, syncUtime: PAST }), false);
    assert.equal(sendLockSeqnoAdvanced(v2, { seqno: SIGNED_SEQNO + 1, syncUtime: null }), true);
    const ok = { seqno: SIGNED_SEQNO, syncUtime: PAST };
    assert.equal(sendLockResolved(v2, ok), false, "one read never proves expiry");
    assert.equal(sendLockResolved(v2, ok, null), false);
    assert.equal(sendLockResolved(v2, ok, ok), true);
    assert.equal(sendLockResolved(v2, ok, { seqno: SIGNED_SEQNO + 1, syncUtime: PAST + 1 }), false, "reads disagree on seqno");
    assert.equal(sendLockResolved(v2, ok, { seqno: SIGNED_SEQNO, syncUtime: PAST - 1 }), false, "syncUtime regressed below the first (still > +30)");
  });

  it("a v1 lock never expiry-unlocks, even with two agreeing reads far past any validUntil", async () => {
    const store = new CountingStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, JSON.stringify({ v: 1, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO }));
    const sc = screen({ store, state: async () => ({ seqno: SIGNED_SEQNO, syncUtime: 4_000_000_000 }) });
    await sc.refresh();
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(store.removes, 0);
    assert.deepEqual(sc.calls.waits, [], "v1 never starts the expiry check");
    assert.equal(sendLockResolved({ v: 1, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO }, { seqno: SIGNED_SEQNO, syncUtime: 4_000_000_000 }, { seqno: SIGNED_SEQNO, syncUtime: 4_000_000_001 }), false);
  });

  it("the lock turning corrupt during the wait goes to recovery, not an unlock", async () => {
    const store = new CountingStore();
    await unknownSend(store);
    const sc = screen({
      store, locks: createSendLocks(() => store), state: async () => ({ seqno: SIGNED_SEQNO, syncUtime: PAST }),
      wait: async () => { store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{garbage"); },
    });
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.corrupt, true, "recovery offered");
    assert.equal(sc.s.busy, null);
    assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
    assert.equal(store.removes, 0);
    assert.equal(store.map.get(TON_SEND_LOCK_PREFIX + ID_A), "{garbage");
    assert.equal(sc.calls.readState, 1, "no second read");
  });

  it("a different lock written during the wait (another send) is not cleared by this Refresh", async () => {
    const store = new CountingStore();
    const first = await unknownSend(store);
    const locks = createSendLocks(() => store); // fresh book: reads storage, no session mirror
    const sc = screen({
      store, locks, state: async () => ({ seqno: SIGNED_SEQNO, syncUtime: PAST }),
      wait: async () => { store.map.set(TON_SEND_LOCK_PREFIX + ID_A, JSON.stringify({ v: 2, from: WALLET_A, asset: "USDT", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL + 500 })); },
    });
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
    assert.equal(store.removes, 0);
    assert.equal(sc.calls.readState, 1);
    assert.equal(first.calls.executeTon, 1);
  });

  it("a wait that rejects stays locked", async () => {
    const { store, sc } = await lockedWith("GRAM", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST }], { wait: async () => { throw new Error("timer"); } });
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(store.removes, 0);
    assert.equal(sc.calls.readState, 1);
  });

  it("double-tap Refresh during the wait: one check (two reads), one clear", async () => {
    let release!: () => void;
    const { store, sc } = await lockedWith("GRAM", [{ seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST }, { seqno: SIGNED_SEQNO, syncUtime: PAST }], {
      wait: () => new Promise<void>((r) => { release = r; }),
    });
    const snapshot = sc.s;
    const a = runRefresh(snapshot, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    await new Promise((r) => setImmediate(r));
    const b = runRefresh(snapshot, WALLET_A, sc.deps, sc.dispatch, sc.onDone);
    await b;
    release();
    await a;
    assert.equal(sc.calls.readState, 2);
    assert.equal(store.removes, 1);
    assert.equal(sc.calls.done, 1);
    assert.equal(sc.s.unknown, false);
  });

  it("corrupt-lock recovery is unchanged: Refresh never clears it, recovery still does", async () => {
    const store = new CountingStore();
    store.map.set(TON_SEND_LOCK_PREFIX + ID_A, "{garbage");
    const sc = screen({ store, state: async () => ({ seqno: SIGNED_SEQNO + 5, syncUtime: PAST }) });
    assert.equal(sc.s.corrupt, true);
    await sc.refresh();
    assert.equal(store.removes, 0);
    assert.equal(sc.calls.readState, 0);
    sc.checkActivity();
    sc.dispatch({ type: "duplicate_ack", from: WALLET_A, value: true });
    await sc.recover();
    assert.equal(store.removes, 1);
    assert.equal(sc.s.unknown, false);
  });
});

describe("cross-tab: Refresh removes only the exact lock it proved (compare-and-delete against storage)", () => {
  // Every case uses the REAL lock book of the tab that sent (createSendLocks with its session
  // mirror populated by the send), wired into the controller as the screen does, and a shared
  // MemStore standing in for localStorage. "Another tab" writes to that storage directly, so
  // this tab's mirror never sees it.
  const PAST = VALID_UNTIL + 31;
  const KEY = TON_SEND_LOCK_PREFIX + ID_A;
  class CountingStore extends MemStore {
    removes = 0;
    override removeItem(k: string) { this.removes++; super.removeItem(k); }
  }
  const NEWER = (asset: "GRAM" | "USDT" = "GRAM", seqno = SIGNED_SEQNO, validUntil = VALID_UNTIL + 600) =>
    JSON.stringify({ v: 2, from: WALLET_A, asset, seqno, validUntil });
  /** The sending tab, locked on its own unknown send; its Refresh reads come from `reads` (a function may act as "the other tab" mid-read). */
  async function sendingTab(asset: "GRAM" | "USDT", reads: (() => SendLockStateRead | null)[], wait?: (ms: number) => Promise<void>) {
    const store = new CountingStore();
    const first = await unknownSend(store, undefined, asset);
    assert.deepEqual(first.locks.read(WALLET_A), { locked: true, lock: { v: 2, from: WALLET_A, asset, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL } }, "mirror holds the proven lock");
    let i = 0;
    const sc = screen({ store, locks: first.locks, wait, state: async () => reads[i++]() });
    return { store, sc, locks: first.locks };
  }
  const expiryRead = (t = PAST) => () => ({ seqno: SIGNED_SEQNO, syncUtime: t });

  for (const asset of ["GRAM", "USDT"] as const) {
    it(`${asset}: another tab replaces the lock during the 3 s wait → not cleared, this tab stays locked on the newer lock`, async () => {
      const { store, sc, locks } = await sendingTab(asset, [expiryRead(), expiryRead(PAST + 3)], async () => { store.map.set(KEY, NEWER(asset)); });
      await sc.refresh();
      assert.equal(store.removes, 0);
      assert.equal(store.map.get(KEY), NEWER(asset));
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
      assert.equal(sc.calls.done, 0);
      assert.deepEqual(locks.read(WALLET_A), { locked: true, lock: JSON.parse(NEWER(asset)) }, "mirror now follows storage");
    });

    it(`${asset}: another tab replaces the lock during a slow second read → not cleared`, async () => {
      const { store, sc, locks } = await sendingTab(asset, [expiryRead(), () => { store.map.set(KEY, NEWER(asset, SIGNED_SEQNO, VALID_UNTIL + 1)); return { seqno: SIGNED_SEQNO, syncUtime: PAST + 3 }; }]);
      await sc.refresh();
      assert.equal(sc.calls.readState, 2);
      assert.equal(store.removes, 0);
      assert.equal(store.map.get(KEY), NEWER(asset, SIGNED_SEQNO, VALID_UNTIL + 1), "validUntil differs by 1 s: still not ours");
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
      assert.equal(locks.read(WALLET_A).locked, true);
    });

    it(`${asset}: another tab locks a new send at the advanced seqno during the seqno-advance read → not cleared`, async () => {
      const { store, sc, locks } = await sendingTab(asset, [() => { store.map.set(KEY, NEWER(asset, SIGNED_SEQNO + 1)); return { seqno: SIGNED_SEQNO + 1, syncUtime: null }; }]);
      await sc.refresh();
      assert.equal(sc.calls.readState, 1);
      assert.deepEqual(sc.calls.waits, []);
      assert.equal(store.removes, 0);
      assert.equal(store.map.get(KEY), NEWER(asset, SIGNED_SEQNO + 1));
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
      assert.equal(locks.read(WALLET_A).locked, true);
    });

    it(`${asset}: normal clear still works with the mirrored book — expiry (two reads) and seqno advance`, async () => {
      const a = await sendingTab(asset, [expiryRead(), expiryRead(PAST + 3)]);
      await a.sc.refresh();
      assert.equal(a.sc.s.unknown, false);
      assert.equal(a.store.removes, 1);
      assert.equal(a.store.map.size, 0);
      assert.deepEqual(a.locks.read(WALLET_A), { locked: false });
      assert.equal(a.sc.calls.done, 1);
      const b = await sendingTab(asset, [() => ({ seqno: SIGNED_SEQNO + 1, syncUtime: null })]);
      await b.sc.refresh();
      assert.equal(b.sc.s.unknown, false);
      assert.equal(b.store.removes, 1);
      assert.deepEqual(b.locks.read(WALLET_A), { locked: false });
      assert.deepEqual(createSendLocks(() => b.store).read(WALLET_A), { locked: false }, "after reload too");
    });
  }

  for (const [path, reads] of [
    ["expiry (during the second read)", (mid: () => void) => [expiryRead(), () => { mid(); return { seqno: SIGNED_SEQNO, syncUtime: PAST + 3 }; }]],
    ["seqno advance (during the read)", (mid: () => void) => [() => { mid(); return { seqno: SIGNED_SEQNO + 1, syncUtime: null }; }]],
  ] as [string, (mid: () => void) => (() => SendLockStateRead)[]][]) {
    it(`${path}: the lock turns corrupt mid-check → not cleared, recovery offered`, async () => {
      const ref = {} as { store: CountingStore };
      const t = await sendingTab("GRAM", reads(() => { ref.store.map.set(KEY, "{garbage"); }));
      const store = (ref.store = t.store);
      await t.sc.refresh();
      assert.equal(store.removes, 0);
      assert.equal(store.map.get(KEY), "{garbage");
      assert.equal(t.sc.s.unknown, true);
      assert.equal(t.sc.s.corrupt, true, "existing corrupt-lock recovery");
      assert.equal(t.sc.s.busy, null);
      assert.equal(t.sc.s.error, LOCK_UNREADABLE_MESSAGE);
      assert.deepEqual(t.locks.read(WALLET_A), { locked: true, lock: null }, "mirror dropped: reads as corrupt");
    });

    it(`${path}: the storage read throws right before the clear → not cleared, still locked`, async () => {
      const ref = {} as { store: CountingStore };
      const t = await sendingTab("GRAM", reads(() => { ref.store.fail.get = true; }));
      const store = (ref.store = t.store);
      await t.sc.refresh();
      assert.equal(store.removes, 0);
      assert.equal(t.sc.s.unknown, true);
      assert.equal(t.sc.s.error, LOCK_UNREADABLE_MESSAGE);
      assert.equal(t.sc.calls.done, 0);
      assert.equal(t.locks.read(WALLET_A).locked, true, "mirror kept");
      store.fail.get = false;
      assert.ok(store.map.has(KEY), "record untouched");
    });

    it(`${path}: another tab removes the key mid-check → this Refresh removes nothing and does not report an unlock`, async () => {
      // Missing ≠ proven by us: the key was in storage, so someone else removed it (another
      // tab's own resolved outcome or recovery). Nothing to remove; this run reports "not
      // confirmed yet", the mirror follows storage, and the next Refresh finds it already
      // resolved through the existing `!locked` path.
      const ref = {} as { store: CountingStore };
      const t = await sendingTab("GRAM", reads(() => { ref.store.map.delete(KEY); }));
      const store = (ref.store = t.store);
      await t.sc.refresh();
      assert.equal(store.removes, 0);
      assert.equal(t.sc.s.unknown, true);
      assert.equal(t.sc.s.error, REFRESH_PENDING_MESSAGE);
      assert.equal(t.sc.calls.done, 0);
      assert.deepEqual(t.locks.read(WALLET_A), { locked: false }, "mirror follows storage");
    });
  }

  it("storage that throws on every read stays fail-closed (as on main): Refresh does not clear, mirror kept", async () => {
    const s = new MemStore();
    s.fail = { get: true, set: true, remove: true };
    const locks = createSendLocks(() => s);
    assert.equal(locks.set({ from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL }), false);
    const sc = screen({ store: s, locks, state: async () => ({ seqno: SIGNED_SEQNO + 1, syncUtime: null }) });
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
    assert.deepEqual(locks.read(WALLET_A), { locked: true, lock: { v: 2, from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL } });
  });

  it("mirror-only (no localStorage at all): Refresh clears its own proven lock, nothing else", async () => {
    for (const mk of [() => null]) {
      const s = mk();
      const locks = createSendLocks(() => s);
      assert.equal(locks.set({ from: WALLET_A, asset: "USDT", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL }), false, "storage refused");
      const sc = screen({ store: new MemStore(), locks, state: async () => ({ seqno: SIGNED_SEQNO + 1, syncUtime: null }) });
      assert.equal(sc.s.unknown, true);
      await sc.refresh();
      assert.equal(sc.s.unknown, false, "own proven lock cleared");
      assert.deepEqual(locks.read(WALLET_A), { locked: false });
      // This tab re-locks (its own newer send) while a Refresh proving the older lock is waiting: not cleared.
      locks.set({ from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL });
      const sc2 = screen({
        store: new MemStore(), locks, state: async () => ({ seqno: SIGNED_SEQNO, syncUtime: PAST }),
        wait: async () => {},
      });
      const proven = { v: 2 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL };
      locks.set({ from: WALLET_A, asset: "GRAM", seqno: SIGNED_SEQNO + 1, validUntil: VALID_UNTIL + 60 });
      assert.equal(locks.clearIfSame(WALLET_A, proven), "changed");
      assert.equal(locks.read(WALLET_A).locked, true);
      assert.equal(sc2.s.unknown, true);
    }
  });

  it("Safari-private shape (reads work, writes throw): the v1 fallback lock lives only in the mirror and Refresh clears it on a seqno advance", async () => {
    const store = new CountingStore();
    store.fail.set = true;
    const sc = screen({ store, noHook: true, tonResult: { status: "unknown" }, seqno: async () => SIGNED_SEQNO + 1 });
    await sc.review();
    await sc.send();
    assert.equal(sc.s.unknown, true);
    assert.equal(store.map.size, 0);
    await sc.refresh();
    assert.equal(sc.s.unknown, false);
    assert.deepEqual(sc.locks.read(WALLET_A), { locked: false });
  });

  it("Safari-private shape: a lock another tab put in readable storage wins over this tab's mirror-only lock", async () => {
    const store = new CountingStore();
    store.fail.set = true;
    const sc = screen({ store, noHook: true, tonResult: { status: "unknown" }, seqno: async () => { store.map.set(KEY, NEWER("USDT", SIGNED_SEQNO + 1)); return SIGNED_SEQNO + 1; } });
    await sc.review();
    await sc.send();
    await sc.refresh();
    assert.equal(sc.s.unknown, true);
    assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE);
    assert.equal(store.removes, 0);
    assert.deepEqual(sc.locks.read(WALLET_A), { locked: true, lock: JSON.parse(NEWER("USDT", SIGNED_SEQNO + 1)) });
  });

  it("a book whose storage worked earlier and now throws never falls back to the mirror", () => {
    const store = new MemStore();
    const locks = createSendLocks(() => store);
    const lock = { v: 2 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL };
    assert.equal(locks.set(lock), true);
    store.fail.get = true;
    assert.equal(locks.clearIfSame(WALLET_A, lock), "unreadable");
    store.fail.get = false;
    assert.ok(store.map.has(KEY));
    assert.equal(locks.read(WALLET_A).locked, true);
  });

  it("clearIfSame: exact match on every field; another wallet's lock is never touched", () => {
    const base = { v: 2 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL };
    const variants = [
      { ...base, seqno: SIGNED_SEQNO + 1 }, { ...base, validUntil: VALID_UNTIL + 1 }, { ...base, asset: "USDT" as const },
      { ...base, from: WALLET_A_EQ }, { v: 1 as const, from: WALLET_A, asset: "GRAM" as const, seqno: SIGNED_SEQNO },
    ];
    for (const other of variants) {
      assert.equal(sameSendLock(base, other), false, JSON.stringify(other));
      const store = new CountingStore();
      store.map.set(KEY, JSON.stringify(other));
      const locks = createSendLocks(() => store);
      assert.equal(locks.clearIfSame(WALLET_A, base), "changed", JSON.stringify(other));
      assert.equal(store.removes, 0);
      assert.deepEqual(locks.read(WALLET_A), { locked: true, lock: other });
    }
    assert.equal(sameSendLock(base, { ...base }), true);
    const store = new CountingStore();
    const keyB = TON_SEND_LOCK_PREFIX + tonAddressIdentity(WALLET_B)!;
    store.map.set(keyB, JSON.stringify({ ...base, from: WALLET_B }));
    store.map.set(KEY, JSON.stringify(base));
    assert.equal(createSendLocks(() => store).clearIfSame(WALLET_A, base), "cleared");
    assert.ok(store.map.has(keyB), "wallet B untouched");
    assert.equal(createSendLocks(() => store).clearIfSame(WALLET_A, { ...base, from: WALLET_B }), "unreadable", "a proven lock for another wallet is refused");
    assert.ok(store.map.has(keyB));
  });
});

describe("cross-tab: runSend releases only the exact record it armed (compare-and-delete after execute)", () => {
  // Tab A is the REAL controller with its REAL lock book (createSendLocks, mirror populated by
  // its own beforeBroadcast). "Tab B" writes the shared MemStore (localStorage) directly while
  // A's execute (or A's errText) is still awaited, as another tab of the app would: it saw the
  // seqno advance, legitimately cleared A's lock and locked a newer send of its own.
  const KEY = TON_SEND_LOCK_PREFIX + ID_A;
  class CountingStore extends MemStore {
    removes = 0;
    override removeItem(k: string) { this.removes++; super.removeItem(k); }
  }
  const A_RECORD = (asset: "GRAM" | "USDT") => ({ v: 2 as const, from: WALLET_A, asset, seqno: SIGNED_SEQNO, validUntil: VALID_UNTIL });
  const B_LOCK = (asset: "GRAM" | "USDT") => JSON.stringify({ v: 2, from: WALLET_A, asset, seqno: SIGNED_SEQNO + 1, validUntil: VALID_UNTIL + 600 });
  const CONFIRMED = { GRAM: { status: "confirmed", hash: "abcdef0123456789", lt: "2", tx: {} as never } as TonTransferResult, USDT: { status: "confirmed", hash: "fedcba9876543210" } as UsdtResult };
  type Kind = "confirmed" | "failed" | "not_sent" | "rejected";
  const KINDS: Kind[] = ["confirmed", "failed", "not_sent", "rejected"];
  /** The execute outcome for `kind`, after `during` ran (tab B acting while A's execute is awaited). */
  function outcome(asset: "GRAM" | "USDT", kind: Kind, during: () => void) {
    return async () => {
      during();
      if (kind === "not_sent") throw new Error(TON_NOT_SENT_MESSAGE);
      if (kind === "rejected") throw new Error(TON_REJECTED_MESSAGE);
      return kind === "confirmed" ? CONFIRMED[asset] : { status: "failed" as const };
    };
  }
  async function tabA(asset: "GRAM" | "USDT", kind: Kind, during: (store: CountingStore) => void) {
    const store = new CountingStore();
    const ref = { store };
    const run = outcome(asset, kind, () => {
      // At this point A's pre-broadcast lock is in storage exactly as armed.
      assert.deepEqual(JSON.parse(store.map.get(KEY)!), A_RECORD(asset), "A's armed record is in storage during execute");
      during(ref.store);
    });
    const sc = screen({ store, tonResult: run as never, usdtResult: run as never });
    await sc.review(asset);
    await sc.send();
    assert.equal(sc.calls.broadcast, 1, "one broadcast");
    return { store, sc };
  }
  async function prepareRefused(sc: ReturnType<typeof screen>, asset: "GRAM" | "USDT") {
    const before = sc.calls.prepareTon + sc.calls.prepareJetton;
    await runPrepare({ ...initialSendState(WALLET_A, asset), to: OTHER_UQ, step: "amount", amount: "1" }, WALLET_A, BAL, sc.deps, sc.dispatch);
    assert.equal(sc.calls.prepareTon + sc.calls.prepareJetton, before, "prepare refused: wallet still locked");
  }

  for (const asset of ["GRAM", "USDT"] as const) {
    for (const kind of KINDS) {
      it(`${asset} ${kind}: tab B clears A's lock and locks a newer send during A's execute → B's lock stays, A stays locked on it`, async () => {
        const { store, sc } = await tabA(asset, kind, (st) => { st.map.delete(KEY); st.map.set(KEY, B_LOCK(asset)); });
        assert.equal(store.map.get(KEY), B_LOCK(asset), "B's newer lock is still in storage");
        assert.equal(store.removes, 0, "A removed nothing");
        assert.equal(sc.s.unknown, true, "A's screen stays locked");
        assert.equal(sc.s.corrupt, false);
        assert.equal(sc.s.error, LOCK_STUCK_MESSAGE);
        if (kind === "confirmed") assert.match(sc.s.result!, /^Sent /, "A's own confirmed outcome stays on screen");
        assert.deepEqual(sc.locks.read(WALLET_A), { locked: true, lock: JSON.parse(B_LOCK(asset)) }, "A's mirror adopted B's lock");
        assert.equal(sc.deps.gate.held, false);
        await prepareRefused(sc, asset);
        // A's later Refresh works on B's lock under the existing rules: an unadvanced seqno keeps it.
        const again = screen({ store, locks: sc.locks, state: async () => ({ seqno: SIGNED_SEQNO + 1, syncUtime: null }) });
        await again.refresh();
        assert.equal(store.map.get(KEY), B_LOCK(asset), "B's lock still held until its own seqno moves");
        assert.equal(again.s.unknown, true);
      });
    }

    it(`${asset} not_sent: tab B replaces the lock during A's errText await → B's lock stays`, async () => {
      const store = new CountingStore();
      const sc = screen({ store, tonResult: new Error(TON_NOT_SENT_MESSAGE), usdtResult: new Error(TON_NOT_SENT_MESSAGE) });
      sc.deps.errText = async (e) => { store.map.set(KEY, B_LOCK(asset)); return e instanceof Error ? e.message : "error"; };
      await sc.review(asset);
      await sc.send();
      assert.equal(store.map.get(KEY), B_LOCK(asset));
      assert.equal(store.removes, 0);
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.error, LOCK_STUCK_MESSAGE);
      await prepareRefused(sc, asset);
    });

    it(`${asset}: B uses its own real lock book (clearIfSame of A's record, then set) → A's release leaves B's lock`, async () => {
      const { store, sc } = await tabA(asset, "confirmed", (st) => {
        const tabB = createSendLocks(() => st);
        assert.equal(tabB.clearIfSame(WALLET_A, A_RECORD(asset)), "cleared");
        assert.equal(tabB.set({ from: WALLET_A, asset, seqno: SIGNED_SEQNO + 1, validUntil: VALID_UNTIL + 600 }), true);
      });
      assert.equal(store.map.get(KEY), B_LOCK(asset));
      assert.equal(store.removes, 1, "only B's own clear of A's record");
      assert.equal(sc.s.unknown, true);
    });

    for (const kind of KINDS) {
      it(`${asset} ${kind}: no other tab → A's exact record is cleared and the wallet is free`, async () => {
        const { store, sc } = await tabA(asset, kind, () => {});
        assert.equal(store.map.has(KEY), false);
        assert.equal(store.removes, 1);
        assert.equal(sc.s.unknown, false);
        assert.deepEqual(sc.locks.read(WALLET_A), { locked: false });
        if (kind === "not_sent") assert.equal(sc.s.error, TON_NOT_SENT_MESSAGE);
        if (kind === "rejected") assert.equal(sc.s.error, TON_REJECTED_MESSAGE);
      });
    }
  }

  for (const kind of ["confirmed", "failed", "not_sent"] as Kind[]) {
    it(`${kind}: key missing at release (another tab already cleared it) → nothing removed, A stays paused; the existing Refresh path then resolves it`, async () => {
      const { store, sc } = await tabA("GRAM", kind, (st) => { st.map.delete(KEY); });
      assert.equal(store.removes, 0);
      assert.equal(sc.s.unknown, true, "not reported as an unlock by the send");
      assert.equal(sc.s.error, LOCK_STUCK_MESSAGE);
      assert.deepEqual(sc.locks.read(WALLET_A), { locked: false }, "mirror follows storage");
      const reads = sc.calls.readState;
      await sc.refresh();
      assert.equal(sc.s.unknown, false, "existing Refresh `!locked` path");
      assert.equal(sc.calls.readState, reads, "no chain read, nothing cleared");
      assert.equal(store.removes, 0);
    });

    it(`${kind}: corrupt record at release → not removed, A goes to corrupt-lock recovery`, async () => {
      const { store, sc } = await tabA("USDT", kind, (st) => { st.map.set(KEY, "{not json"); });
      assert.equal(store.map.get(KEY), "{not json");
      assert.equal(store.removes, 0);
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.corrupt, true);
      assert.equal(sc.s.error, LOCK_UNREADABLE_MESSAGE);
      if (kind === "confirmed") assert.match(sc.s.result!, /^Sent /);
      assert.deepEqual(sc.locks.read(WALLET_A), { locked: true, lock: null });
      await prepareRefused(sc, "USDT");
    });

    it(`${kind}: storage read throws at release → nothing removed, A stays locked on its own record`, async () => {
      const { store, sc } = await tabA("GRAM", kind, (st) => { st.fail.get = true; });
      store.fail.get = false;
      assert.equal(store.removes, 0);
      assert.deepEqual(JSON.parse(store.map.get(KEY)!), A_RECORD("GRAM"), "record untouched");
      assert.equal(sc.s.unknown, true);
      assert.equal(sc.s.error, LOCK_STUCK_MESSAGE);
      assert.deepEqual(sc.locks.read(WALLET_A), { locked: true, lock: A_RECORD("GRAM") });
    });
  }

  for (const asset of ["GRAM", "USDT"] as const) {
    it(`${asset}: set-failure with another tab's lock in storage → not removed, zero broadcasts, A locked on it`, async () => {
      for (const shape of ["setItem throws after B wrote", "setItem lost to B's write"] as const) {
        const store = new CountingStore();
        const sc = screen({ store });
        await sc.review(asset);
        store.setItem = (k: string) => { store.map.set(k, B_LOCK(asset)); if (shape === "setItem throws after B wrote") throw new Error("quota"); };
        await sc.send();
        assert.equal(sc.calls.hook.length, 1, shape);
        assert.equal(sc.calls.broadcast, 0, shape);
        assert.equal(store.map.get(KEY), B_LOCK(asset), shape);
        assert.equal(store.removes, 0, shape);
        assert.equal(sc.s.error, LOCK_WRITE_FAILED_MESSAGE, shape);
        assert.equal(sc.s.unknown, true, shape);
        assert.deepEqual(sc.locks.read(WALLET_A), { locked: true, lock: JSON.parse(B_LOCK(asset)) }, shape);
        assert.equal(sc.deps.gate.held, false);
      }
    });
  }

  it("beforeBroadcast never ran (pre-hook error): nothing is cleared, even a lock another tab wrote meanwhile", async () => {
    const store = new CountingStore();
    const sc = screen({ store, preError: new Error("Fee estimate failed.") });
    sc.deps.errText = async (e) => { store.map.set(KEY, B_LOCK("GRAM")); return e instanceof Error ? e.message : "error"; };
    await sc.review();
    await sc.send();
    assert.equal(sc.calls.broadcast, 0);
    assert.equal(store.map.get(KEY), B_LOCK("GRAM"));
    assert.equal(store.removes, 0);
    assert.equal(sc.s.error, "Fee estimate failed.");
    await prepareRefused(sc, "GRAM");
  });
});
