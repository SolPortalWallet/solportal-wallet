// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** executeTonTransfer with a fake /api/ton-send and signer: no network, no keys, no funds. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { broadcastTonBoc, executeTonTransfer, prepareTonTransfer, tonSendApi, type TonWalletState } from "./ton-send-client.ts";
import { TON_BROADCAST_NOT_SENT } from "./ton-send.ts";

const FROM = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
const TO = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const STATE: TonWalletState = { state: "active", balanceNano: "100000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: "uninitialized" };

function harness(over: Partial<Record<string, (n: number) => unknown>> = {}) {
  const calls: Record<string, unknown>[] = [];
  const signed: Record<string, unknown>[] = [];
  let now = 1_000;
  const counts = new Map<string, number>();
  const replies: Record<string, (n: number) => unknown> = {
    state: () => STATE,
    fee: () => ({ feeNano: "5000000" }),
    broadcast: () => ({ outcome: "accepted" }),
    confirm: () => ({ seqno: 4, windowComplete: true, txs: [{ lt: "11", hash: "a".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: TO, valueNano: "50000000000" }] }] }),
    ...over,
  };
  const deps = {
    api: async (body: Record<string, unknown>) => {
      calls.push(body);
      const action = String(body.action);
      const n = (counts.get(action) ?? 0) + 1;
      counts.set(action, n);
      return replies[action]!(n);
    },
    sign: async (args: Record<string, unknown>) => {
      signed.push(args);
      return { boc: "BOC", estimateBody: "UNSIGNED", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM };
    },
    sleep: async (ms: number) => { now += ms / 1000; },
    nowSeconds: () => now,
  };
  return { calls, signed, deps, count: (a: string) => counts.get(a) ?? 0 };
}

describe("executeTonTransfer", () => {
  it("signs once with no comment, the bounce table and the exact nanotons, then confirms", async () => {
    const h = harness();
    const phases: string[] = [];
    const r = await executeTonTransfer(
      { from: FROM, destination: TO, amountNano: 50_000_000_000n, onPhase: (p) => phases.push(p) },
      h.deps,
    );
    assert.deepEqual(r.status === "confirmed" ? [r.status, r.hash, r.lt] : [r.status], ["confirmed", "a".repeat(64), "11"]);
    assert.equal(h.signed.length, 1);
    assert.deepEqual(h.signed[0], {
      destination: TO, amountNano: 50_000_000_000n, bounce: false, comment: null,
      seqno: 3, validUntil: 1_120, deploy: false,
    });
    assert.equal(h.count("broadcast"), 1);
    assert.deepEqual(phases, ["signing", "sending", "confirming"]);
  });

  it("prepare checks fresh state without signing; a moved seqno then refuses", async () => {
    const h = harness({ state: (n) => (n === 1 ? STATE : { ...STATE, seqno: 4 }) });
    const prepared = await prepareTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n, comment: " hi " }, h.deps);
    assert.equal(prepared.comment, "hi");
    assert.equal(h.signed.length, 0);
    await assert.rejects(
      executeTonTransfer({ from: FROM, destination: TO, amountNano: prepared.amountNano, comment: prepared.comment, expectedState: prepared.state }, h.deps),
      /wallet changed since review/,
    );
    assert.equal(h.signed.length, 0);
    assert.equal(h.count("broadcast"), 0);
  });

  it("refuses before broadcast: cap, raw address, own address, frozen, reserve, high fee, mismatch", async () => {
    const h = harness();
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 75_000_000_001n }, h.deps), /75 GRAM/);
    await assert.rejects(executeTonTransfer({ from: FROM, destination: `0:${"a".repeat(64)}`, amountNano: 1n }, h.deps), /raw form/);
    await assert.rejects(executeTonTransfer({ from: FROM, destination: FROM, amountNano: 1n }, h.deps), /own TON address/);
    assert.equal(h.calls.length, 0);
    const frozen = harness({ state: () => ({ ...STATE, state: "frozen" }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, frozen.deps), /frozen/);
    const poor = harness({ state: () => ({ ...STATE, balanceNano: "50010000000" }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, poor.deps), /0\.05 GRAM/);
    const pricey = harness({ fee: () => ({ feeNano: "60000000" }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, pricey.deps), /unusually high/);
    assert.equal(pricey.count("broadcast"), 0);
    const wrong = harness();
    wrong.deps.sign = async () => ({ boc: "B", estimateBody: "B", bodyHash: "c".repeat(64), initCode: null, initData: null, from: TO });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, wrong.deps), /Wallet mismatch/);
    assert.equal(wrong.count("broadcast"), 0);
  });

  it("an explicit refusal throws; a lost answer polls once-broadcast to unknown, never resends", async () => {
    const refused = harness({ broadcast: () => ({ outcome: "rejected" }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, refused.deps), /TON refused/);
    const lost = harness({
      broadcast: () => { throw new Error("connection lost"); },
      confirm: () => { throw new Error("429"); },
    });
    const r = await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, lost.deps);
    assert.deepEqual(r, { status: "unknown" });
    assert.equal(lost.count("broadcast"), 1, "ambiguous is never retried or rebuilt");
    assert.equal(lost.signed.length, 1);
  });

  it("only the exact structured 429 is not sent; bare 429, 5xx and lost answers stay unknown", async () => {
    const real = globalThis.fetch;
    let reply = () => new Response("{}", { status: 500 });
    globalThis.fetch = (async () => reply()) as typeof fetch;
    const json = (v: unknown, status: number) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    try {
      reply = () => json({ error: "busy", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 429);
      assert.deepEqual(await tonSendApi({ action: "broadcast", boc: "AAAA" }), { outcome: "not_sent" });
      // Same body on a read, or under any other status, proves nothing.
      await assert.rejects(tonSendApi({ action: "state", address: FROM }), /busy/);
      reply = () => json({ error: "busy", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 500);
      assert.equal(await broadcastTonBoc(tonSendApi, "AAAA"), "unknown");
      for (const r of [
        () => json({ error: "Too many TON requests. Wait a minute." }, 429), // proxy/stale server
        () => json({ outcome: "not_sent" }, 429), // no code
        () => json({ code: TON_BROADCAST_NOT_SENT }, 429), // no outcome
        () => json({ code: "other", outcome: "not_sent" }, 429),
        () => new Response("<html>429</html>", { status: 429 }),
        () => json({ error: "down" }, 502),
      ]) { reply = r; assert.equal(await broadcastTonBoc(tonSendApi, "AAAA"), "unknown"); }
      reply = () => json({ outcome: "unknown" }, 200); // upstream 429/5xx, server-side
      assert.equal(await broadcastTonBoc(tonSendApi, "AAAA"), "unknown");
      reply = () => json({ code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 200);
      assert.equal(await broadcastTonBoc(tonSendApi, "AAAA"), "unknown");
      reply = () => json({ outcome: "surprise" }, 200);
      assert.equal(await broadcastTonBoc(tonSendApi, "AAAA"), "unknown");
    } finally { globalThis.fetch = real; }
    assert.equal(await broadcastTonBoc(async () => { throw new Error("lost"); }, "AAAA"), "unknown");
    // The plain send stops cleanly on not-sent: no confirm polling, one attempt.
    const h = harness({ broadcast: () => ({ outcome: "not_sent" }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, h.deps), /Nothing was sent — wait a minute/);
    assert.equal(h.count("broadcast"), 1);
    assert.equal(h.count("confirm"), 0);
  });

  it("expired needs proof the seqno never moved; a bump with no out message is failed", async () => {
    const expired = harness({ confirm: () => ({ seqno: 3, txs: [] }) });
    assert.deepEqual(await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, expired.deps), { status: "expired" });
    const baseline = { lt: "10", hash: "d".repeat(64), inBodyHash: null, outs: [] };
    const failed = harness({ confirm: () => ({ seqno: 4, windowComplete: true, txs: [baseline] }) });
    assert.deepEqual(await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, failed.deps), { status: "failed" });
    // Same seqno bump, but the window never reached the baseline (busy wallet) or the
    // read failed: unknown, never failed — the send may be in the part nobody saw.
    const truncated = harness({ confirm: () => ({ seqno: 4, windowComplete: false, txs: [] }) });
    assert.deepEqual(await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, truncated.deps), { status: "unknown" });
    // A concurrent same-destination/same-value send (different body) cannot confirm this one.
    const concurrent = harness({ confirm: () => ({ seqno: 4, windowComplete: true, txs: [
      { lt: "11", hash: "a".repeat(64), inBodyHash: "e".repeat(64), outs: [{ destination: TO, valueNano: "50000000000" }] }, baseline] }) });
    assert.deepEqual(await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, concurrent.deps), { status: "failed" });
  });

  it("no fee estimate means no broadcast, after brief retries; only the unsigned body is asked about", async () => {
    const missing = harness({ fee: () => ({ feeNano: null }) });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, missing.deps), /Couldn't check the TON network fee/);
    assert.equal(missing.count("fee"), 3);
    assert.equal(missing.count("broadcast"), 0);
    const down = harness({ fee: () => { throw new Error("429"); } });
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, down.deps), /nothing was sent/);
    assert.equal(down.count("broadcast"), 0);
    const ok = harness();
    await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, ok.deps);
    assert.equal(ok.calls.find((c) => c.action === "fee")!.body, "UNSIGNED");
  });

  it("RPC time far from the device clock refuses before signing", async () => {
    for (const syncUtime of [1_000 + 86_400, 1_000 - 86_400]) {
      const h = harness({ state: () => ({ ...STATE, syncUtime }) });
      await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, h.deps), /clock disagree/);
      assert.equal(h.signed.length + h.count("broadcast"), 0);
    }
  });

  it("a first send deploys, and only one transfer runs at a time", async () => {
    const fresh = harness({ state: () => ({ ...STATE, state: "uninitialized", seqno: 0 }) });
    await executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, fresh.deps);
    assert.equal(fresh.signed[0]!.deploy, true);
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const slow = harness();
    const realApi = slow.deps.api;
    slow.deps.api = async (body) => { if (body.action === "state") await gate; return realApi(body); };
    const first = executeTonTransfer({ from: FROM, destination: TO, amountNano: 50_000_000_000n }, slow.deps);
    await assert.rejects(executeTonTransfer({ from: FROM, destination: TO, amountNano: 1n }, harness().deps), /already in progress/);
    release();
    assert.equal((await first).status, "confirmed");
  });
});
