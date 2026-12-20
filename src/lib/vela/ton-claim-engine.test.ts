// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Slice-2 engine against a fake API: status honesty, one broadcast, ambiguous block. */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deriveTonClaimStatus, executeTonClaimSweep, resetTonClaimEngineForTests, tonClaimReserveVerdict,
  type TonClaimApi, type TonClaimState,
} from "./ton-claim-engine.ts";
import { buildTonClaimSweep, tonClaimAddress } from "./ton-claim-link.ts";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const RECIP = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 200 - i), "testnet");
const NOW = 1_800_000_000;
beforeEach(() => resetTonClaimEngineForTests());

const state = (over: Partial<TonClaimState> = {}): TonClaimState => ({
  state: "uninit", balanceNano: "1050000000", lastLt: "42", syncUtime: NOW, seqno: 0, ...over,
});

describe("ton claim engine status", () => {
  it("nonexist/empty, waiting deploy, active seqno, frozen", () => {
    assert.deepEqual(deriveTonClaimStatus(state({ state: "nonexist", balanceNano: "0" })), { kind: "empty", accountState: "nonexist", syncUtime: NOW, seqno: 0 });
    assert.deepEqual(deriveTonClaimStatus(state()), { kind: "waiting", balanceNano: 1050000000n, deploy: true, seqno: 0, lastLt: "42" });
    assert.equal(deriveTonClaimStatus(state({ state: "active", seqno: 3 })).kind, "waiting");
    assert.deepEqual(deriveTonClaimStatus(state({ state: "frozen" })), { kind: "frozen", balanceNano: 1050000000n });
    assert.throws(() => deriveTonClaimStatus(state({ balanceNano: "junk" })), /Couldn't read/);
  });

  it("reserve verdict needs worst fee + 50% margin inside 0.05 GRAM", () => {
    assert.equal(tonClaimReserveVerdict([5_000_000n, 8_000_000n]).ok, true);
    assert.equal(tonClaimReserveVerdict([40_000_000n]).ok, false);
    assert.throws(() => tonClaimReserveVerdict([]), /No fee/);
  });
});

describe("ton claim engine sweep", () => {
  function fakeApi(over: { fee?: string; outcome?: string; confirm?: boolean } = {}) {
    const calls: string[] = [];
    let bodyHash = "";
    const api: TonClaimApi = async (body) => {
      calls.push(String(body.action));
      if (body.action === "state") return state();
      if (body.action === "fee") return { feeNano: over.fee ?? "5000000" };
      if (body.action === "broadcast") {
        // Bind confirm to the exact signed body the engine built.
        const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
        bodyHash = signed.bodyHash;
        assert.equal(body.boc, signed.boc);
        return { outcome: over.outcome ?? "accepted" };
      }
      if (body.action === "confirm")
        return { txs: over.confirm === false ? [] : [{ lt: "43", hash: "ab".repeat(32), inBodyHash: bodyHash, outs: [{ destination: RECIP, valueNano: "1045000000" }] }] };
      throw new Error("bad action");
    };
    return { api, calls };
  }
  const deps = (api: TonClaimApi) => ({ api, sleep: async () => {}, nowSeconds: () => NOW, polls: 2 });

  it("confirmed: state -> fee -> one broadcast -> body-hash confirm", async () => {
    const f = fakeApi();
    const r = await executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(f.api));
    assert.equal(r.status, "confirmed");
    assert.deepEqual(f.calls, ["state", "fee", "broadcast", "confirm"]);
  });

  it("empty link and over-reserve fee refuse before broadcast", async () => {
    const empty: TonClaimApi = async () => state({ state: "nonexist", balanceNano: "0" });
    await assert.rejects(executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(empty)), /empty/);
    const f = fakeApi({ fee: "60000000" });
    await assert.rejects(executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(f.api)), /above this link's reserve/);
    assert.ok(!f.calls.includes("broadcast"));
  });

  it("rejected/not_sent throw (nothing sent); unknown polls, never rebroadcasts, then blocks retry", async () => {
    await assert.rejects(executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(fakeApi({ outcome: "rejected" }).api)), /refused/);
    await assert.rejects(executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(fakeApi({ outcome: "not_sent" }).api)), /Nothing was sent/);
    const f = fakeApi({ outcome: "unknown", confirm: false });
    const r = await executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(f.api));
    assert.equal(r.status, "unknown");
    assert.equal(f.calls.filter((c) => c === "broadcast").length, 1);
    await assert.rejects(executeTonClaimSweep({ seed: SEED, recipient: RECIP }, deps(f.api)), /may still land/);
  });

  it("mainnet recipient refused before any API call", async () => {
    let called = false;
    const api: TonClaimApi = async () => { called = true; return state(); };
    await assert.rejects(
      executeTonClaimSweep({ seed: SEED, recipient: tonClaimAddress(SEED, "mainnet") }, deps(api)),
      /mainnet TON address/,
    );
    assert.equal(called, false);
  });
});
