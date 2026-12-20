// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Trade review USDT balance (phone, 2026-12-12): Home showed proven 0 USDT,
 * Review said "Couldn't read the USDT balance". Reproduced read-only that
 * night: state 200, 200, then get_wallet_address 429 (anonymous ~1 rps).
 * These replay that shape against a fake Toncenter. No network, no funds. */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as tonCore from "@ton/core";
import { Address, beginCell } from "@ton/core";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { USDT_MASTER, USDT_WALLET_CODE_HEX, deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";
import { handleTonSend } from "./ton-send.server.ts";
import { TON_BROADCAST_NOT_SENT } from "./ton-send.ts";

const OWNER = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public abandon-phrase vector
const JW = deriveUsdtJettonWallet(tonCore, Address.parse(OWNER)).toString();
const addrCell = (a: string) => ({ type: "cell", value: beginCell().storeAddress(Address.parse(a)).endCell().toBoc().toString("base64") });
const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-send", {
  method: "POST",
  headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" },
  body: JSON.stringify(body),
});
afterEach(() => setRateStore(null));

/** Active owner, configurable USDT wallet; `busy` answers 429 that many times first. */
function fake(over: { busy?: number; state?: string; named?: string; data?: unknown[]; status?: number } = {}) {
  let busy = over.busy ?? 0;
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const u = String(url);
    const method = u.includes("runGetMethod") ? (JSON.parse(init?.body ?? "{}") as { method: string }).method : u.split("/").pop()!.split("?")[0]!;
    calls.push(method);
    if (over.status) return new Response("{}", { status: over.status });
    if (busy > 0 && method === "get_wallet_address") { busy--; return new Response(JSON.stringify({ ok: false }), { status: 429 }); }
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "getWalletInformation") return json({ ok: true, result: { wallet: true, wallet_id: 698983191, wallet_type: "v4 r2", seqno: 3 } });
    if (method === "getAddressInformation") {
      const jetton = u.includes(encodeURIComponent(JW));
      return json({ ok: true, result: { state: jetton ? (over.state ?? "uninitialized") : "active", balance: jetton ? "0" : "2000000000", last_transaction_id: { lt: "10" }, sync_utime: 1_700_000_000, code: Buffer.from(USDT_WALLET_CODE_HEX, "hex").toString("base64") } });
    }
    if (method === "get_wallet_address") return json({ exit_code: 0, stack: [addrCell(over.named ?? JW)] });
    if (method === "get_wallet_data") return json({ exit_code: 0, stack: over.data ?? [{ type: "num", value: "0x0" }, addrCell(OWNER), addrCell(USDT_MASTER)] });
    if (method === "sendBoc") return json({ ok: true, result: {} });
    return json({ ok: false });
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  return { calls, sleeps, deps: { fetch: fetchFn, env: {}, sleep: async (ms: number) => { sleeps.push(ms); } } };
}

describe("ton-send read pacing (Trade USDT balance)", () => {
  it("exact phone shape: state ok, USDT derivation 429s once, review still reads proven 0", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const f = fake({ busy: 1 });
    assert.equal((await handleTonSend(req({ action: "state", address: OWNER }), f.deps)).status, 200);
    const res = await handleTonSend(req({ action: "usdt", address: OWNER }), f.deps);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { jettonWallet: JW, units: "0", deployed: false });
    // The one retry was charged one extra send-tier unit as it happened.
    const charges = store.calls.filter((c) => c.method === "consume").map((c) => c.ops?.find((o) => o.key === "upstream:toncenter")?.n);
    assert.deepEqual(charges, [2, 3, 1]);
    assert.ok(f.sleeps.some((ms) => ms >= 1_200)); // backoff clears the 1 s window
  });

  it("deployed zero and nonzero still read exactly; quiet request costs the old 3", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const zero = await handleTonSend(req({ action: "usdt", address: OWNER }), fake({ state: "active" }).deps);
    assert.deepEqual(await zero.json(), { jettonWallet: JW, units: "0", deployed: true });
    const data = [{ type: "num", value: "0xbebc20" }, addrCell(OWNER), addrCell(USDT_MASTER)];
    const some = await handleTonSend(req({ action: "usdt", address: OWNER }), fake({ state: "active", data }).deps);
    assert.deepEqual(await some.json(), { jettonWallet: JW, units: "12500000", deployed: true });
    assert.deepEqual(store.calls.filter((c) => c.method === "consume").map((c) => c.ops?.find((o) => o.key === "upstream:toncenter")?.n), [3, 3]);
  });

  it("a Toncenter that stays busy, frozen, malformed or lying still fails closed, bounded", async () => {
    setRateStore(new FakeRateStore());
    const busy = fake({ busy: 99 });
    assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), busy.deps)).status, 502);
    assert.equal(busy.calls.length, 3); // 1 + 2 retries, never a loop, never a fake 0
    assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), fake({ state: "frozen" }).deps)).status, 502);
    assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), fake({ state: "active", data: [{ type: "num", value: "-0x1" }, addrCell(OWNER), addrCell(USDT_MASTER)] }).deps)).status, 502);
    // A lying RPC naming another contract is still refused, retry or not.
    const other = new Address(0, Buffer.alloc(32, 9)).toString();
    assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), fake({ busy: 1, named: other }).deps)).status, 502);
    // Retry-After over 3 s is respected by not retrying at all.
    let calls = 0;
    const slow = (async () => { calls++; return new Response("{}", { status: 429, headers: { "retry-after": "30" } }); }) as unknown as typeof fetch;
    assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), { fetch: slow, env: {}, sleep: async () => {} })).status, 502);
    assert.equal(calls, 1);
  });

  it("a denied retry charge stops the retry: the shared ceiling is never exceeded", async () => {
    setRateStore(new FakeRateStore());
    process.env.UPSTREAM_TONCENTER_PER_MIN = "3"; // the USDT read itself spends it all
    try {
      const f = fake({ busy: 1 });
      assert.equal((await handleTonSend(req({ action: "usdt", address: OWNER }), f.deps)).status, 502);
      assert.equal(f.calls.length, 1); // no uncharged retry
    } finally { delete process.env.UPSTREAM_TONCENTER_PER_MIN; }
  });

  it("budget-denied broadcast is structured not-sent, zero upstream; reads stay plain 429", async () => {
    setRateStore(new FakeRateStore());
    process.env.UPSTREAM_TONCENTER_PER_IP_PER_MIN = "1"; // the first read spends it
    try {
      const f = fake();
      assert.equal((await handleTonSend(req({ action: "state", address: OWNER }), f.deps)).status, 200);
      const before = f.calls.length;
      const denied = await handleTonSend(req({ action: "broadcast", boc: "AAAA" }), f.deps);
      assert.equal(denied.status, 429);
      assert.deepEqual(await denied.json(), {
        error: "Too many TON requests. Wait a minute.", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent",
      });
      assert.equal(f.calls.length, before, "denied before Toncenter: provably not sent");
      // A denied read is not a broadcast result and carries no not-sent code.
      const read = await handleTonSend(req({ action: "state", address: OWNER }), f.deps);
      assert.equal(read.status, 429);
      assert.deepEqual(await read.json(), { error: "Too many TON requests. Wait a minute." });
      assert.equal(f.calls.length, before);
    } finally { delete process.env.UPSTREAM_TONCENTER_PER_IP_PER_MIN; }
  });

  // Confirm archival + pacing (phone, 2026-12-18): limit=100&archival=false
  // 500'd whole-read (lt not in db) across a history gap, so landed sends
  // sat in Waiting ~2.5 min then read unknown. Fake upstream only.
  function confirmFake(over: { txStatus?: number; txBusy?: number; txs?: unknown[] } = {}) {
    const urls: string[] = [];
    let txBusy = over.txBusy ?? 0;
    const fetchFn = (async (url: string) => {
      const u = String(url);
      urls.push(u);
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
      if (u.includes("getTransactions")) {
        if (txBusy > 0) { txBusy--; return json({ ok: false }, 429); }
        if (over.txStatus) return json({ ok: false, code: over.txStatus, error: "LITE_SERVER_UNKNOWN: cannot compute block with specified transaction: lt=123124330000009: lt not in db" }, over.txStatus);
        return json({ ok: true, result: over.txs ?? [] });
      }
      if (u.includes("getWalletInformation")) return json({ ok: true, result: { wallet: true, wallet_id: 698983191, wallet_type: "v4 r2", seqno: 3 } });
      if (u.includes("getAddressInformation")) return json({ ok: true, result: { state: "active", balance: "2000000000", last_transaction_id: { lt: "10" }, sync_utime: 1_700_000_000 } });
      return json({ ok: false });
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    return { urls, sleeps, deps: { fetch: fetchFn, env: {}, sleep: async (ms: number) => { sleeps.push(ms); } } };
  }
  const landedRow = (lt: string) => ({
    transaction_id: { lt, hash: Buffer.alloc(32, 7).toString("base64") },
    in_msg: { body_hash: Buffer.alloc(32, 9).toString("base64"), source: "", value: "0" },
    out_msgs: [{ destination: OWNER, value: "140000000" }],
  });

  it("confirm reads archival=true limit=100; pre-baseline archival rows cannot complete a match window wrongly", async () => {
    setRateStore(new FakeRateStore());
    const f = confirmFake({ txs: [landedRow("10")] }); // at baseline: old history, not this send
    const res = await handleTonSend(req({ action: "confirm", address: OWNER, baselineLt: "10" }), f.deps);
    assert.equal(res.status, 200);
    const j = (await res.json()) as { seqno?: number; txs?: { lt: string }[]; windowComplete?: boolean };
    assert.equal(j.seqno, 3);
    assert.deepEqual(j.txs?.map((t) => t.lt), ["10"]);
    assert.equal(j.windowComplete, true); // window provably reaches baseline
    const txUrl = f.urls.find((u) => u.includes("getTransactions"))!;
    assert.ok(txUrl.includes("limit=100&archival=true"), txUrl);
    assert.ok(!txUrl.includes("archival=false"));
  });

  it("tonight's exact 500 shape: txs empty, window incomplete, seqno still returned, retries bounded+charged", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const f = confirmFake({ txStatus: 500 });
    const res = await handleTonSend(req({ action: "confirm", address: OWNER, baselineLt: "10" }), f.deps);
    assert.equal(res.status, 200);
    const j = (await res.json()) as { seqno?: number; txs?: unknown[]; windowComplete?: boolean };
    assert.deepEqual(j.txs, []);
    assert.equal(j.windowComplete, false, "a broken read never proves failed");
    assert.equal(j.seqno, 3, "seqno evidence survives a broken tx read");
    assert.equal(f.urls.filter((u) => u.includes("getTransactions")).length, 3); // 1 + 2 paced retries, bounded
    const charges = store.calls.filter((c) => c.method === "consume").map((c) => c.ops?.find((o) => o.key === "upstream:toncenter")?.n);
    assert.deepEqual(charges, [3, 1, 1]); // confirm cost 3, each retry charged 1
  });

  it("confirm 429s pace + retry once charged, then succeed; malformed row drops window completeness", async () => {
    const store = new FakeRateStore(); setRateStore(store);
    const f = confirmFake({ txBusy: 1, txs: [landedRow("11")] });
    const res = await handleTonSend(req({ action: "confirm", address: OWNER, baselineLt: "10" }), f.deps);
    const j = (await res.json()) as { txs?: { lt: string }[]; windowComplete?: boolean };
    assert.deepEqual(j.txs?.map((t) => t.lt), ["11"]);
    assert.equal(j.windowComplete, false); // newest row only, baseline not reached
    assert.ok(f.sleeps.some((ms) => ms >= 1_200), "429 backoff slept");
    const charges = store.calls.filter((c) => c.method === "consume").map((c) => c.ops?.find((o) => o.key === "upstream:toncenter")?.n);
    assert.deepEqual(charges, [3, 1]);
    // Malformed archival row: dropped, so readOk false, window never complete.
    const g = confirmFake({ txs: [landedRow("10"), { transaction_id: { lt: "junk", hash: "!!" }, out_msgs: [] }] });
    const res2 = await handleTonSend(req({ action: "confirm", address: OWNER, baselineLt: "10" }), g.deps);
    const j2 = (await res2.json()) as { txs?: unknown[]; windowComplete?: boolean };
    assert.equal(j2.txs?.length, 1);
    assert.equal(j2.windowComplete, false, "malformed row dropped = incomplete window, never failed");
  });

  it("broadcast is never paced or retried: a 429 stays one ambiguous call", async () => {
    setRateStore(new FakeRateStore());
    const f = fake({ status: 429 });
    const res = await handleTonSend(req({ action: "broadcast", boc: "AAAA" }), f.deps);
    assert.deepEqual(await res.json(), { outcome: "unknown" });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.sleeps, []);
  });
});
