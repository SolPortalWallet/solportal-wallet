// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BlockhashExpiredError,
  isBlockhashExpired,
  landTransaction,
  LANDING_REQUEST_BUDGET,
  RequestBudget,
  type LandingClock,
  type LandingRpc,
  type LandingStatus,
} from "@/lib/vela/tx-landing";

function fakeClock(): LandingClock & { t: number } {
  const c = { t: 0, now: () => c.t, sleep: async (ms: number) => void (c.t += ms) };
  return c;
}

type Script = (t: number, polls: number) => { status: LandingStatus; blockHeight: number | null } | Error;

function fakeRpc(clock: { now(): number }, script: Script, opts: { failFirstSend?: Error } = {}) {
  const log: Array<{ at: number; kind: "send" | "rebroadcast" | "poll" }> = [];
  let polls = 0;
  const rpc: LandingRpc = {
    async send(_raw, { skipPreflight }) {
      log.push({ at: clock.now(), kind: skipPreflight ? "rebroadcast" : "send" });
      if (!skipPreflight && opts.failFirstSend) throw opts.failFirstSend;
      if (skipPreflight && log.length % 3 === 0) throw new Error("Transaction already processed");
      return "SIG";
    },
    async poll() {
      polls++;
      log.push({ at: clock.now(), kind: "poll" });
      const r = script(clock.now(), polls);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { rpc, log };
}

const raw = new Uint8Array([1, 2, 3]);

test("landing: first send uses preflight, then rebroadcasts the same bytes every ~2 s until confirmed", async () => {
  const clock = fakeClock();
  const { rpc, log } = fakeRpc(clock, (t) => ({ status: t >= 10_000 ? { err: null, confirmationStatus: "confirmed" } : null, blockHeight: 100 }));
  let sent: string | null = null;
  const r = await landTransaction({ raw, lastValidBlockHeight: 250, rpc, clock, onSent: (s) => (sent = s) });
  assert.equal(r.signature, "SIG");
  assert.equal(sent, "SIG");
  assert.equal(log[0]!.kind, "send");
  assert.equal(log.filter((l) => l.kind === "send").length, 1);
  const rebroadcasts = log.filter((l) => l.kind === "rebroadcast");
  assert.equal(rebroadcasts.length, 5); // t = 2..10 s; polls at 2,4,8,12 s → confirmed on the 12 s poll
  for (let i = 1; i < rebroadcasts.length; i++) assert.equal(rebroadcasts[i]!.at - rebroadcasts[i - 1]!.at, 2_000);
});

test("landing: a processed status keeps going; finalized counts as landed", async () => {
  const clock = fakeClock();
  const { rpc } = fakeRpc(clock, (_t, n) => ({ status: n < 3 ? { err: null, confirmationStatus: "processed" } : { err: null, confirmationStatus: "finalized" }, blockHeight: 1 }));
  const r = await landTransaction({ raw, lastValidBlockHeight: 10, rpc, clock });
  assert.equal(r.polls, 3); // processed, processed, finalized
});

test("landing: expires only once the block height passes lastValidBlockHeight with no status", async () => {
  const clock = fakeClock();
  // height climbs 1 block per 400 ms from 1000; last valid 1050 → passes at ~20.4 s
  const { rpc, log } = fakeRpc(clock, (t) => ({ status: null, blockHeight: 1000 + Math.floor(t / 400) }));
  await assert.rejects(landTransaction({ raw, lastValidBlockHeight: 1050, rpc, clock }), (e) => e instanceof BlockhashExpiredError && isBlockhashExpired(e));
  const lastPoll = log.filter((l) => l.kind === "poll").at(-1)!;
  assert.ok(lastPoll.at > 20_000 && lastPoll.at <= 24_000, `expired at ${lastPoll.at}`);
  assert.ok(log.filter((l) => l.kind === "rebroadcast").length >= 9);
  assert.match(new BlockhashExpiredError().message, /The network dropped it before confirming \(blockhash expired\)/);
});

test("landing: on-chain failure stops immediately; a failed poll is retried; first-send errors surface", async () => {
  const clock = fakeClock();
  const failing = fakeRpc(clock, (_t, n) => (n === 1 ? new Error("Load failed") : { status: { err: { InstructionError: [2, { Custom: 6001 }] } }, blockHeight: 1 }));
  await assert.rejects(landTransaction({ raw, lastValidBlockHeight: 10, rpc: failing.rpc, clock }), /Transaction failed on mainnet: .*6001/);

  const c2 = fakeClock();
  const pre = fakeRpc(c2, () => ({ status: null, blockHeight: 1 }), { failFirstSend: new Error("Simulation failed: insufficient lamports") });
  await assert.rejects(landTransaction({ raw, lastValidBlockHeight: 10, rpc: pre.rpc, clock: c2 }), /insufficient lamports/);
  assert.equal(pre.log.length, 1);
});

test("landing: never exceeds its request budget in any rolling minute (proxy is 60/min/IP)", async () => {
  const clock = fakeClock();
  // Never confirms and the height never passes: runs into the safety timeout.
  const { rpc, log } = fakeRpc(clock, () => ({ status: null, blockHeight: 1 }));
  await assert.rejects(landTransaction({ raw, lastValidBlockHeight: 10_000, rpc, clock }), /Still confirming/);
  for (const a of log) {
    const inWindow = log.filter((b) => b.at >= a.at && b.at - a.at < 60_000).length;
    assert.ok(inWindow <= LANDING_REQUEST_BUDGET, `${inWindow} requests in a minute`);
  }
  assert.ok(LANDING_REQUEST_BUDGET < 60);
  // polls come first: never a minute without a status check
  const polls = log.filter((l) => l.kind === "poll").map((l) => l.at);
  for (let i = 1; i < polls.length; i++) assert.ok(polls[i]! - polls[i - 1]! <= 4_000, `poll gap ${polls[i]! - polls[i - 1]!}`);
});

test("RequestBudget: sliding window", () => {
  let t = 0;
  const b = new RequestBudget(2, 1_000, () => t);
  assert.equal(b.take(), true);
  assert.equal(b.take(), true);
  assert.equal(b.take(), false);
  t = 999;
  assert.equal(b.take(), false);
  t = 1_000;
  assert.equal(b.take(), true);
  assert.equal(b.used(), 1);
});
