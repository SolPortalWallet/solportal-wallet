// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Slice-2 testnet proxy: pinned host, strict schema, validate-before-budget. Fake upstream only. */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { handleTonClaimMainnet, handleTonClaimTestnet } from "./ton-claim-testnet.server.ts";
import { buildTonClaimSweep, tonClaimAddress } from "./ton-claim-link.ts";
import { TON_BROADCAST_NOT_SENT } from "./ton-send.ts";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const RECIP = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 200 - i), "testnet");
const ADDR = tonClaimAddress(SEED, "testnet");
const MAINNET = tonClaimAddress(SEED, "mainnet");
const NOW = 1_800_000_000;

const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-claim-testnet", {
  method: "POST",
  headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" },
  body: JSON.stringify(body),
});
const reqIp = (body: unknown, ip: string) => new Request("https://app.solportalwallet.com/api/ton-claim-testnet", {
  method: "POST",
  headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": ip },
  body: JSON.stringify(body),
});
afterEach(() => setRateStore(null));

function fake(over: { state?: string; balance?: string; status?: number; sendOk?: boolean; walletId?: number } = {}) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchFn = (async (url: string, init?: { headers?: Record<string, string> }) => {
    headers.push(init?.headers ?? {});
    const u = String(url);
    urls.push(u);
    if (over.status) return new Response(JSON.stringify({ ok: false }), { status: over.status });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("getAddressInformation"))
      return json({ ok: true, result: { state: over.state ?? "uninit", balance: over.balance ?? "1050000000", last_transaction_id: { lt: "42" }, sync_utime: NOW } });
    if (u.includes("getWalletInformation"))
      return json({ ok: true, result: { wallet: true, wallet_id: over.walletId ?? 698983193, wallet_type: "v4 r2", seqno: 2 } });
    if (u.includes("estimateFee"))
      return json({ ok: true, result: { source_fees: { in_fwd_fee: "1000000", storage_fee: "0", gas_fee: "3000000", fwd_fee: "1000000" } } });
    if (u.includes("sendBoc")) return json({ ok: over.sendOk ?? true, result: {} });
    if (u.includes("getTransactions")) return json({ ok: true, result: [] });
    return json({ ok: false });
  }) as unknown as typeof fetch;
  return { urls, headers, deps: { fetch: fetchFn, env: {}, sleep: async () => {} } };
}

describe("ton-claim-testnet proxy", () => {
  it("state reads only the pinned testnet host and keeps nonexist distinct", async () => {
    setRateStore(new FakeRateStore());
    const f = fake({ state: "nonexist", balance: "0" });
    const res = await handleTonClaimTestnet(req({ action: "state", address: ADDR }), f.deps);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { state: "nonexist", balanceNano: "0", lastLt: "42", syncUtime: NOW, seqno: 0 });
    assert.ok(f.urls.every((u) => u.startsWith("https://testnet.toncenter.com/api/v2/")));
  });

  it("refuses mainnet/raw addresses and host/network/seed/pin fields before budget", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const f = fake();
    for (const body of [
      { action: "state", address: MAINNET },
      { action: "state", address: "0:" + "ab".repeat(32) },
      { action: "state", address: ADDR, host: "toncenter.com" },
      { action: "state", address: ADDR, network: "mainnet" },
      { action: "state", address: ADDR, seed: "t1tAAAA" },
      { action: "broadcast", boc: "AAAA", feeWallet: ADDR },
      { action: "nope", address: ADDR },
    ]) assert.equal((await handleTonClaimTestnet(req(body), f.deps)).status, 400, JSON.stringify(body));
    assert.equal(f.urls.length, 0);
    assert.equal(store.calls.filter((c) => c.method === "consume").length, 0);
  });

  it("fee takes unsigned body only; signed body refused pre-budget", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
    const f = fake();
    const ok = await handleTonClaimTestnet(req({ action: "fee", address: ADDR, body: signed.estimateBody, initCode: signed.initCode, initData: signed.initData }), f.deps);
    assert.deepEqual(await ok.json(), { feeNano: "5000000" });
    const bad = await handleTonClaimTestnet(req({ action: "fee", address: ADDR, body: signed.boc }), f.deps);
    assert.equal(bad.status, 400);
  });

  it("broadcast validates single external BoC; upstream outcomes map honestly", async () => {
    setRateStore(new FakeRateStore());
    const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
    const f = fake();
    assert.deepEqual(await (await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc }), f.deps)).json(), { outcome: "accepted" });
    assert.ok(f.urls[0]!.startsWith("https://testnet.toncenter.com/"));
    // Estimate body alone is not an external message; junk and internal shapes refuse.
    for (const boc of [signed.estimateBody, "AAAA", "not-base64!!"])
      assert.equal((await handleTonClaimTestnet(req({ action: "broadcast", boc }), fake().deps)).status, 400);
    // Upstream 429 after the consume is unknown, never not_sent, with a
    // rate-limited code for the client notice (status only, no BoC/address).
    const busy = fake({ status: 429 });
    assert.deepEqual(await (await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc }), busy.deps)).json(),
      { outcome: "unknown", code: "rate_limited" });
    const down = fake({ status: 503 });
    assert.deepEqual(await (await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc }), down.deps)).json(),
      { outcome: "unknown", code: "upstream_unknown" });
  });

  it("budget denial is the one provably-not-sent broadcast answer", async () => {
    setRateStore({
      backend: "memory",
      consume: async () => ({ ok: false, failedKey: "tonclaimtestnet:global", retryAfterSec: 60 }),
      peek: async () => ({ ok: false, failedKey: "tonclaimtestnet:global", retryAfterSec: 60 }),
      reset: () => {},
    } as never);
    const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
    const f = fake();
    const res = await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc }), f.deps);
    assert.equal(res.status, 429);
    const j = (await res.json()) as { code?: string; outcome?: string };
    assert.equal(j.code, TON_BROADCAST_NOT_SENT);
    assert.equal(j.outcome, "not_sent");
    assert.equal(f.urls.length, 0);
  });

  it("confirm is one upstream call (txs only); upstream failure never fake empty", async () => {
    setRateStore(new FakeRateStore());
    const f = fake();
    const res = await handleTonClaimTestnet(req({ action: "confirm", address: ADDR, baselineLt: "42" }), f.deps);
    const j = (await res.json()) as { txs?: unknown[]; windowComplete?: boolean };
    assert.deepEqual(j.txs, []);
    assert.equal(j.windowComplete, false);
    assert.equal(f.urls.length, 1, "confirm must not also read account+seqno");
    assert.ok(f.urls[0]!.includes("getTransactions"));
    // archival=true both networks (2026-12-18: non-archival 500s whole-read
    // across a history gap, landed seals/sends read unknown).
    assert.ok(f.urls[0]!.includes("limit=100&archival=true"), f.urls[0]);
    const g = fake();
    const main = await handleTonClaimMainnet(req({ action: "confirm", address: MAINNET, baselineLt: "42" }), g.deps);
    assert.equal(main.status, 200);
    assert.ok(g.urls[0]!.startsWith("https://toncenter.com/api/v2/getTransactions"), g.urls[0]);
    assert.ok(g.urls[0]!.includes("limit=100&archival=true"), g.urls[0]);
    const down = await handleTonClaimTestnet(req({ action: "state", address: ADDR }), fake({ status: 503 }).deps);
    assert.equal(down.status, 502);
  });

  it("fee/confirm reads pace + retry on 429; broadcast never retries", async () => {
    setRateStore(new FakeRateStore());
    const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
    for (const body of [
      { action: "fee", address: ADDR, body: signed.estimateBody, initCode: signed.initCode, initData: signed.initData },
      { action: "confirm", address: ADDR, baselineLt: "42" },
    ]) {
      let calls = 0, sleeps = 0;
      const fetchFn = (async (url: string) => {
        calls++;
        if (calls === 1) return new Response(JSON.stringify({ ok: false }), { status: 429 });
        const u = String(url);
        const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
        if (u.includes("estimateFee")) return json({ ok: true, result: { source_fees: { in_fwd_fee: "1", storage_fee: "0", gas_fee: "0", fwd_fee: "0" } } });
        return json({ ok: true, result: [] });
      }) as unknown as typeof fetch;
      const res = await handleTonClaimTestnet(req(body), { fetch: fetchFn, env: {}, sleep: async () => { sleeps++; } });
      assert.equal(res.status, 200, JSON.stringify(body.action));
      assert.equal(calls, 2, `${body.action} retried once after 429`);
      assert.ok(sleeps >= 1, `${body.action} pacing slept`);
    }
    // Broadcast 429: exactly one upstream call, unknown + rate_limited.
    const busy = fake({ status: 429 });
    const res = await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc }), busy.deps);
    assert.deepEqual(await res.json(), { outcome: "unknown", code: "rate_limited" });
    assert.equal(busy.urls.length, 1);
  });

  it("mainnet key never sent to testnet host; testnet key sent exactly; pacing keys off testnet only", async () => {
    setRateStore(new FakeRateStore());
    // Only mainnet key in env: no X-API-Key upstream, read succeeds, pacing sleeps.
    let sleeps = 0;
    const f = fake({ state: "active" });
    const res = await handleTonClaimTestnet(req({ action: "state", address: ADDR }),
      { ...f.deps, env: { TONCENTER_API_KEY: "mainnet-key" }, sleep: async () => { sleeps++; } });
    assert.equal(res.status, 200);
    assert.ok(f.headers.every((h) => !("X-API-Key" in h)), "mainnet key leaked to testnet host");
    assert.ok(sleeps >= 1, "anonymous pacing must sleep despite mainnet key present");
    // Testnet key set: header carries exactly it, no pacing sleep.
    sleeps = 0;
    const g = fake({ state: "active" });
    const res2 = await handleTonClaimTestnet(req({ action: "state", address: ADDR }),
      { ...g.deps, env: { TONCENTER_API_KEY: "mainnet-key", TONCENTER_TESTNET_API_KEY: " testnet-key " }, sleep: async () => { sleeps++; } });
    assert.equal(res2.status, 200);
    assert.ok(g.headers.every((h) => h["X-API-Key"] === "testnet-key"));
    assert.equal(sleeps, 0);
  });

  it("status reads cannot starve broadcasts: own per-IP bucket, no global", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const f = fake();
    const deps = { ...f.deps, now: NOW * 1000 };
    // 30 status reads each from 2 IPs, both networks: 120 reads, all 200,
    // zero upstream calls — under the old shared bucket this filled the
    // global 60/min twice over and take-backs 429'd.
    for (const ip of ["203.0.113.1", "203.0.113.2"])
      for (let i = 0; i < 30; i++) {
        assert.equal((await handleTonClaimTestnet(reqIp({ action: "status" }, ip), deps)).status, 200);
        assert.equal((await handleTonClaimMainnet(reqIp({ action: "status" }, ip), deps)).status, 200);
      }
    assert.equal(f.urls.length, 0, "status never calls upstream");
    const statusOps = store.calls.flatMap((c) => c.ops ?? []).filter((o) => o.key.includes(":status:"));
    assert.ok(statusOps.length > 0 && statusOps.every((o) => !o.key.includes("global")));
    // 31st status read from one IP in the minute 429s; another IP unaffected.
    assert.equal((await handleTonClaimTestnet(reqIp({ action: "status" }, "203.0.113.1"), deps)).status, 429);
    assert.equal((await handleTonClaimTestnet(reqIp({ action: "status" }, "203.0.113.3"), deps)).status, 200);
    // A take-back broadcast from a third IP still reaches upstream.
    const signed = await buildTonClaimSweep({ seed: SEED, network: "testnet", recipient: RECIP, seqno: 0, validUntil: NOW + 120, deploy: true, nowSeconds: NOW });
    const res = await handleTonClaimTestnet(reqIp({ action: "broadcast", boc: signed.boc, purpose: "takeback" }, "203.0.113.3"), deps);
    assert.deepEqual(await res.json(), { outcome: "accepted" });
    // Strict schema / first-party / exact pause booleans unchanged.
    assert.equal((await handleTonClaimTestnet(reqIp({ action: "status", address: ADDR }, "203.0.113.4"), deps)).status, 400);
    const paused = await handleTonClaimTestnet(reqIp({ action: "status" }, "203.0.113.4"),
      { ...deps, env: { TON_CLAIM_SEAL_PAUSED: "1", TON_CLAIM_CLAIM_PAUSED: "true" } });
    assert.deepEqual(await paused.json(), { sealPaused: true, claimPaused: true });
  });

  it("seqno accepts claim 193 and sender 194, refuses main/other wallet ids", async () => {
    setRateStore(new FakeRateStore());
    for (const [id, ok] of [[698983193, true], [698983194, true], [698983192, false], [698983191, false], [42, false]] as const) {
      const res = await handleTonClaimTestnet(req({ action: "state", address: ADDR }), fake({ state: "active", walletId: id }).deps);
      assert.equal(res.status, ok ? 200 : 502, `wallet_id ${id}`);
      if (ok) assert.equal(((await res.json()) as { seqno?: number }).seqno, 2);
    }
  });
});
