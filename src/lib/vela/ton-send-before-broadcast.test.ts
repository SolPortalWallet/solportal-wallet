import { jettonSendAsset } from "./ton-jetton-send.ts";
// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// The pre-broadcast wallet lock end to end: the REAL Send controller (ton-send-flow.ts), the
// REAL lock book (ton-send-lock.ts) and the REAL GRAM / USDT prepare + execute clients, with a
// fake /api/ton-send, a fake signer and an in-memory Storage. No network, no keys, no funds.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Address } from "@ton/core";
import {
  LOCK_WRITE_FAILED_MESSAGE, NOT_CONFIRMED_MESSAGE, REFRESH_PENDING_MESSAGE, UNKNOWN_RESULT_MESSAGE, initialSendState, lockOpen, runPrepare, runRefresh, runSend,
  sendReducer, type SendAction, type SendDeps, type SendState,
} from "./ton-send-flow.ts";
import { TON_SEND_LOCK_PREFIX, createSendLocks } from "./ton-send-lock.ts";
import { TON_NOT_SENT_MESSAGE, TON_REJECTED_MESSAGE, executeTonTransfer, prepareTonTransfer, tonTransferInFlight, type TonWalletState } from "./ton-send-client.ts";
import { executeJettonTransfer, prepareJettonTransfer } from "./ton-jetton-client.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import type { SendBalances } from "./ton-send-rules.ts";

const FROM = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const TO = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const JW = new Address(0, Buffer.alloc(32, 9)).toString();
const KEY = TON_SEND_LOCK_PREFIX + tonAddressIdentity(FROM)!;
const STATE: TonWalletState = { state: "active", balanceNano: "100000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: "active" };
const SIGNED_VALID_UNTIL = 1_120; // syncUtime 1000 + 120, computed by the client (tonValidUntil)
const BAL: SendBalances = { gramNano: 100_000_000_000n, usdtUnits: 40_000_000n };

class MemStore {
  map = new Map<string, string>();
  fail: { set?: boolean; remove?: boolean } = {};
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.fail.set) throw new Error("quota"); this.map.set(k, v); }
  removeItem(k: string) { if (this.fail.remove) throw new Error("blocked"); this.map.delete(k); }
}

type Reply = (n: number) => unknown;

/** One Send screen on the real clients. `broadcast` sees the device storage at the moment of broadcast. */
function realScreen(o: { store: MemStore; replies?: Partial<Record<string, Reply>>; atBroadcast?: (store: MemStore) => void; readState?: SendDeps["readState"] }) {
  let now = 1_000;
  const counts = new Map<string, number>();
  const signed: { seqno: number; validUntil: number }[] = [];
  const waits: number[] = [];
  const replies: Record<string, Reply> = {
    state: () => STATE,
    jetton: (n) => ({ id: "usdt", jettonWallet: JW, units: n <= 2 ? "40000000" : "39000000", deployed: true }),
    fee: () => ({ feeNano: "5000000" }),
    broadcast: () => ({ outcome: "accepted" }),
    confirm: () => ({ seqno: 4, windowComplete: true, txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: TO, valueNano: "1000000000" }, { destination: JW, valueNano: "100000000" }] }] }),
    ...o.replies,
  };
  const api = async (body: Record<string, unknown>) => {
    const a = String(body.action);
    const n = (counts.get(a) ?? 0) + 1; counts.set(a, n);
    if (a === "broadcast") o.atBroadcast?.(o.store);
    return replies[a]!(n);
  };
  const sign = async (args: { seqno: number; validUntil: number }) => {
    signed.push({ seqno: args.seqno, validUntil: args.validUntil });
    return { boc: "BOC", estimateBody: "UNSIGNED", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM };
  };
  const cdeps = { api, sign, sleep: async (ms: number) => { now += ms / 1000; }, nowSeconds: () => now, fetchPrices: async () => [{ solPerUnit: 0.1, atMs: now * 1000 }, { solPerUnit: 0.1, atMs: now * 1000 }] as const, nowMs: () => now * 1000 };
  const locks = createSendLocks(() => o.store);
  let state: SendState = initialSendState(FROM, "GRAM", lockOpen(locks.read(FROM)));
  const deps: SendDeps = {
    prepareTon: (i) => prepareTonTransfer(i, cdeps),
    prepareJetton: (i) => prepareJettonTransfer(i, cdeps),
    executeTon: (i) => executeTonTransfer(i, cdeps),
    executeJetton: (i) => executeJettonTransfer(i, { ...cdeps, queryId: () => 7n }),
    inFlight: tonTransferInFlight,
    errText: (e) => (e instanceof Error ? e.message : "error"),
    lock: locks,
    readState: o.readState ?? (async () => null),
    wait: async (ms) => { waits.push(ms); },
    gate: { held: false },
  };
  const dispatch = (a: SendAction) => { state = sendReducer(state, a); };
  let done = 0;
  return {
    get s() { return state; }, deps, locks, signed, waits, get done() { return done; },
    count: (a: string) => counts.get(a) ?? 0,
    async review(asset: "GRAM" | "USDT", to = TO) {
      dispatch({ type: "asset", asset });
      dispatch({ type: "to", value: to });
      dispatch({ type: "go", step: "amount" });
      dispatch({ type: "amount", value: "1" });
      await runPrepare(state, FROM, BAL, deps, dispatch);
    },
    send() { return runSend(state, FROM, deps, dispatch, () => { done++; }); },
    refresh() { return runRefresh(state, FROM, deps, dispatch, () => { done++; }); },
  };
}

const ASSETS = ["GRAM", "USDT"] as const;

describe("pre-broadcast lock with the real GRAM and USDT clients", () => {
  it("the lock is in storage at the moment of broadcast, with exactly the signed seqno and validUntil", async () => {
    for (const asset of ASSETS) {
      const store = new MemStore();
      let atBroadcast: unknown = null;
      const sc = realScreen({ store, atBroadcast: (st) => { atBroadcast = JSON.parse(st.map.get(KEY) ?? "null"); } });
      await sc.review(asset);
      assert.equal(sc.s.step, "review", asset);
      await sc.send();
      assert.equal(sc.count("broadcast"), 1, asset);
      assert.deepEqual(sc.signed, [{ seqno: 3, validUntil: SIGNED_VALID_UNTIL }], asset);
      assert.deepEqual(atBroadcast, { v: 2, from: FROM, asset, seqno: sc.signed[0]!.seqno, validUntil: sc.signed[0]!.validUntil }, asset);
      // confirmed: cleared, normal result, one send
      assert.equal(store.map.size, 0, asset);
      assert.equal(sc.s.unknown, false, asset);
      assert.match(sc.s.result!, new RegExp(`^Sent 1 ${asset}`));
      assert.equal(sc.done, 1);
    }
  });

  it("reload mid-broadcast: a fresh lock book (new page) finds the lock and opens the Send screen locked", async () => {
    for (const asset of ASSETS) {
      const store = new MemStore();
      let reloaded: ReturnType<typeof initialSendState> | null = null;
      const sc = realScreen({
        store,
        atBroadcast: (st) => { const fresh = createSendLocks(() => st); reloaded = initialSendState(FROM, "GRAM", lockOpen(fresh.read(FROM))); },
        replies: { broadcast: () => { throw new Error("tab closed"); }, confirm: () => ({ seqno: null, txs: [] }) },
      });
      await sc.review(asset);
      await sc.send();
      assert.equal(reloaded!.unknown, true, asset);
      assert.equal(reloaded!.result, UNKNOWN_RESULT_MESSAGE);
      assert.equal(reloaded!.corrupt, false);
      // The lost answer resolved as unknown: the pre-broadcast lock is kept, never resent.
      assert.equal(sc.s.unknown, true, asset);
      assert.equal(sc.count("broadcast"), 1);
      assert.deepEqual(JSON.parse(store.map.get(KEY)!), { v: 2, from: FROM, asset, seqno: 3, validUntil: SIGNED_VALID_UNTIL });
    }
  });

  it("a refused lock write aborts before broadcast: zero broadcast calls, nothing signed is sent, no lock left", async () => {
    for (const asset of ASSETS) {
      const store = new MemStore();
      store.fail.set = true;
      const sc = realScreen({ store });
      await sc.review(asset);
      await sc.send();
      assert.equal(sc.count("broadcast"), 0, asset);
      assert.equal(sc.s.error, LOCK_WRITE_FAILED_MESSAGE);
      assert.equal(sc.s.unknown, false);
      assert.equal(sc.locks.read(FROM).locked, false, "session mirror dropped too");
      assert.equal(tonTransferInFlight(), false, "client released its in-flight flag");
      assert.equal(sc.deps.gate.held, false);
    }
  });

  it("not_sent (structured budget denial) and rejected (explicit upstream refusal) clear the lock", async () => {
    const shapes: [string, Reply, string][] = [
      ["not_sent", () => ({ outcome: "not_sent" }), TON_NOT_SENT_MESSAGE],
      ["rejected", () => ({ outcome: "rejected" }), TON_REJECTED_MESSAGE],
    ];
    for (const asset of ASSETS) for (const [name, broadcast, message] of shapes) {
      const store = new MemStore();
      let lockedAtBroadcast = false;
      const sc = realScreen({ store, replies: { broadcast }, atBroadcast: (st) => { lockedAtBroadcast = st.map.has(KEY); } });
      await sc.review(asset);
      await sc.send();
      assert.equal(lockedAtBroadcast, true, `${asset} ${name}`);
      assert.equal(sc.count("broadcast"), 1);
      assert.equal(store.map.size, 0, `${asset} ${name}`);
      assert.equal(sc.s.unknown, false);
      assert.equal(sc.s.error, message);
    }
  });

  it("an equal seqno read with chain time past validUntil + 30 later clears the kept lock; at +30 it stays", async () => {
    for (const asset of ASSETS) {
      const store = new MemStore();
      let chain = SIGNED_VALID_UNTIL + 30;
      const sc = realScreen({
        store,
        replies: { broadcast: () => { throw new Error("lost"); }, confirm: () => ({ seqno: null, txs: [] }) },
        readState: async () => ({ seqno: 3, syncUtime: chain }),
      });
      await sc.review(asset);
      await sc.send();
      assert.equal(sc.s.unknown, true);
      await sc.refresh();
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE, asset);
      assert.ok(store.map.has(KEY));
      chain = SIGNED_VALID_UNTIL + 31;
      await sc.refresh();
      assert.equal(sc.s.unknown, false, asset);
      assert.equal(store.map.size, 0);
      assert.equal(sc.count("broadcast"), 1, "never resent");
    }
  });

  it("fast device clock on the real clients: they call it expired from the device clock; the lock stays until two chain reads prove it", async () => {
    for (const asset of ASSETS) {
      const store = new MemStore();
      let chain = SIGNED_VALID_UNTIL - 20; // the chain is still inside validUntil
      const sc = realScreen({
        store,
        // Accepted, never matched, seqno unchanged: the client's device clock (advanced by its sleeps) passes validUntil + 30.
        replies: { confirm: () => ({ seqno: 3, txs: [], windowComplete: true }) },
        readState: async () => ({ seqno: 3, syncUtime: chain }),
      });
      await sc.review(asset);
      await sc.send();
      assert.equal(sc.count("broadcast"), 1, asset);
      assert.equal(sc.s.unknown, true, `${asset}: not resolved by a device-clock expiry`);
      assert.equal(sc.s.result, NOT_CONFIRMED_MESSAGE);
      assert.doesNotMatch(sc.s.result!, /expired|send again|nothing was sent/i);
      assert.deepEqual(JSON.parse(store.map.get(KEY)!), { v: 2, from: FROM, asset, seqno: 3, validUntil: SIGNED_VALID_UNTIL });
      assert.equal(sc.done, 0);
      await sc.refresh();
      assert.equal(sc.s.error, REFRESH_PENDING_MESSAGE, asset);
      assert.ok(store.map.has(KEY));
      assert.deepEqual(sc.waits, []);
      chain = SIGNED_VALID_UNTIL + 31;
      await sc.refresh();
      assert.equal(sc.s.unknown, false, asset);
      assert.deepEqual(sc.waits, [3_000]);
      assert.equal(store.map.size, 0);
      assert.equal(sc.count("broadcast"), 1, "never resent");
    }
  });

  it("own address is still refused by both clients before the hook: no lock, no broadcast", async () => {
    const EQ = Address.parse(FROM).toString({ bounceable: true, urlSafe: true });
    for (const asset of ASSETS) {
      const store = new MemStore();
      const sc = realScreen({ store });
      // Straight to execute with a review for our own address (the controller's own recipient check is bypassed on purpose).
      const p = asset === "GRAM"
        ? { asset, p: { from: FROM, to: EQ, bounceable: true, amountNano: 1n, comment: null, state: STATE } }
        : { asset, p: { from: FROM, to: EQ, amountUnits: 1n, comment: null, state: STATE, asset: jettonSendAsset("usdt")!, wallet: { jettonWallet: JW, units: "40000000", deployed: true } } };
      const reviewed = { ...initialSendState(FROM, asset), step: "review" as const, review: p as SendState["review"] };
      const dispatched: SendAction[] = [];
      await runSend(reviewed, FROM, sc.deps, (a) => dispatched.push(a), () => {});
      assert.equal(sc.count("broadcast"), 0, asset);
      assert.equal(sc.signed.length, 0);
      assert.equal(store.map.size, 0);
      const failed = dispatched.find((a) => a.type === "failed");
      assert.match(failed && failed.type === "failed" ? failed.error : "", /own TON address/);
    }
  });
});
