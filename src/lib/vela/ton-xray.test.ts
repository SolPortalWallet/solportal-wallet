// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MemoryRateStore, resetRateStoreCache, setRateStore, type RateConsume } from "../rate-store.ts";
import { PINNED_JETTONS } from "./ton-jetton-registry.ts";
import { tonAddressIdentity } from "./ton-parse.ts";
import { formatXrayAmount, formatXrayExact, parseClientTonXray, parseTonAccount } from "./ton-xray.ts";
import { clearTonXrayCache, handleTonXray, parseXrayPinned } from "./ton-xray.server.ts";

const UQ = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const EQ = "EQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-U9d";
const RAW = tonAddressIdentity(UQ)!;
const USDT = PINNED_JETTONS.find((e) => e.id === "usdt")!;
const FAKE = `0:${"11".repeat(32)}`;
const get = (q: string, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  new Request(`https://app.solportalwallet.com/api/ton-xray?${q}`, { headers });
const account = { ok: true, result: { state: "active", balance: "1500000000", last_transaction_id: { lt: "42" }, sync_utime: 1_765_000_000 } };
const wallets = (rows: unknown[], metadata: unknown = {}) => ({ jetton_wallets: rows, metadata, address_book: {} });
const row = (jetton: string, balance = "1000000", owner = RAW) => ({ jetton, balance, owner });
const goodWallets = wallets(
  [row(tonAddressIdentity(USDT.master)!), row(FAKE, "999")],
  { [FAKE]: { token_info: [{ type: "jetton_masters", symbol: "US\u202eDT", name: "Fake\u0000 Tether", is_scam: true }] } },
);

class CountingStore extends MemoryRateStore {
  consumes: RateConsume[][] = [];
  override async consume(now: number, ops: RateConsume[]) { this.consumes.push(ops); return super.consume(now, ops); }
}
let store: CountingStore;
beforeEach(() => { resetRateStoreCache(); store = new CountingStore(); setRateStore(store); clearTonXrayCache(); });

function fake(over: { account?: unknown; wallets?: unknown; txs?: unknown; fail?: string } = {}) {
  const calls: string[] = []; const headers: Record<string, string>[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url); calls.push(u); headers.push((init?.headers ?? {}) as Record<string, string>);
    if (over.fail && u.includes(over.fail)) return new Response("{}", { status: 429 });
    const body = u.includes("getAddressInformation") ? over.account ?? account
      : u.includes("jetton/wallets") ? over.wallets ?? goodWallets
      : over.txs ?? { ok: true, result: [] };
    if (body === "throw") throw new Error("timeout");
    return Response.json(body);
  }) as typeof fetch;
  return { calls, headers, f };
}
const run = (q: string, f: typeof fetch, env: NodeJS.Dict<string> = {}) =>
  handleTonXray(get(q), { fetch: f, env, sleep: async () => {} });

describe("TON X-ray parsers", () => {
  it("account: states, huge/zero exact, malformed/negative null", () => {
    for (const [s, want] of [["active", "active"], ["frozen", "frozen"], ["uninitialized", "uninitialized"], ["uninit", "uninitialized"], ["nonexist", "uninitialized"]] as const)
      assert.equal(parseTonAccount({ ok: true, result: { state: s, balance: "0" } })?.state, want);
    assert.equal(parseTonAccount({ ok: true, result: { state: "uninitialized", balance: "123456789012345678901234567890" } })?.balanceNano, "123456789012345678901234567890");
    for (const bad of [null, {}, { ok: false, result: {} }, { ok: true, result: { state: "weird", balance: "1" } },
      { ok: true, result: { state: "active", balance: "-1" } }, { ok: true, result: { state: "active", balance: "1.5" } },
      { ok: true, result: { state: "active", balance: "1".repeat(41) } }]) assert.equal(parseTonAccount(bad), null);
  });
  it("pinned by master only: copycat, owner mismatch, zero and conflicts dropped", () => {
    const m = tonAddressIdentity(USDT.master)!;
    assert.deepEqual(parseXrayPinned(wallets([row(FAKE), row(m, "5", FAKE), row(m, "0")]), UQ), []);
    assert.deepEqual(parseXrayPinned(wallets([row(m, "5"), row(m, "6")]), UQ), []);
    assert.equal(parseXrayPinned(wallets([row(m, "1500000"), row(m, "1500000")]), UQ)?.[0]?.amount, "1.5");
    assert.equal(parseXrayPinned({}, UQ), null);
  });
  it("amounts: phone vectors, commas, truncation marked, tiny non-zero never zero, no float", () => {
    // Joe's 2026-12-13 busy-wallet screenshot, exact values.
    assert.equal(formatXrayAmount("1800538.191782789"), "≈1,800,538.19");
    assert.equal(formatXrayExact("1800538.191782789"), "1,800,538.191782789");
    assert.equal(formatXrayAmount("38634687.196366"), "≈38,634,687.19");
    assert.equal(formatXrayAmount("659660226.655403289"), "≈659,660,226.65");
    assert.equal(formatXrayAmount("4516802672.132862593"), "≈4,516,802,672.13");
    assert.equal(formatXrayExact("8459000000000"), "8,459,000,000,000");
    assert.equal(formatXrayExact("353399168425409585680031709"), "353,399,168,425,409,585,680,031,709");
    assert.equal(formatXrayAmount("0"), "0");
    assert.equal(formatXrayAmount("0.000000001"), "0.000000001");
    assert.equal(formatXrayAmount("0.000012345"), "≈0.00001234");
    assert.equal(formatXrayAmount("999.99999"), "≈999.9999"); // truncated, never rounded up
    assert.equal(formatXrayAmount("1000.001"), "≈1,000");
    assert.equal(formatXrayAmount("1.5000"), "1.5");
    assert.equal(formatXrayAmount("12345678901234567890.123456789"), "≈12,345,678,901,234,567,890.12");
    for (const bad of ["", "-1", "1e9", "1,000", "1.", ".5", "NaN", "1".repeat(41)]) {
      assert.equal(formatXrayAmount(bad), "—", bad); assert.equal(formatXrayExact(bad), "—", bad);
    }
  });
  it("client re-parser drops junk rows and keeps null parts null", () => {
    const p = parseClientTonXray({ address: UQ, account: null, at: 1, jettons: { known: [{ id: "usdt", symbol: "USDT", name: "x", master: "junk", amount: "1", units: "1" }], other: [{ master: FAKE, symbol: null, name: null, units: "0", indexerScam: false }], otherTotal: 1, scamFlagged: 0, truncated: false } });
    assert.equal(p?.account, null); assert.deepEqual(p?.jettons?.known, []); assert.deepEqual(p?.jettons?.other, []);
    assert.equal(parseClientTonXray({ address: "junk" }), null);
  });
});

describe("/api/ton-xray", () => {
  it("403 and bad/testnet/masterchain/checksum before upstream or charge", async () => {
    const { calls, f } = fake();
    assert.equal((await handleTonXray(get(`address=${UQ}`, {}), { fetch: f, env: {} })).status, 403);
    for (const a of ["junk", "kQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-fTX", `-1:${"11".repeat(32)}`, `${UQ.slice(0, -1)}A`])
      assert.equal((await run(`address=${encodeURIComponent(a)}`, f)).status, 400, a);
    assert.equal((await run(`address=${UQ}&detail=nope`, f)).status, 400);
    assert.equal(calls.length, 0); assert.equal(store.consumes.length, 0);
  });
  it("core: exactly 2 Toncenter calls, indexer USDT + flagged copycat, bidi stripped, no key header", async () => {
    const { calls, headers, f } = fake();
    const body = await (await run(`address=${UQ}`, f)).json();
    assert.equal(calls.length, 2);
    assert.ok(calls.every((u) => u.startsWith("https://toncenter.com/")));
    assert.match(calls[0]!, /getAddressInformation/); assert.match(calls[1]!, /jetton\/wallets\?.*exclude_zero_balance=true&limit=100/);
    assert.equal(body.jettons.known[0].id, "usdt"); assert.equal(body.jettons.known[0].amount, "1");
    assert.equal(body.jettons.other[0].symbol, "USDT"); assert.equal(body.jettons.other[0].indexerScam, true);
    assert.equal(body.jettons.scamFlagged, 1);
    assert.ok(headers.every((h) => !("X-API-Key" in h)));
    // EQ and raw are the same cache entry: zero calls, zero new charge.
    await run(`address=${EQ}`, f); await run(`address=${encodeURIComponent(RAW)}`, f);
    assert.equal(calls.length, 2); assert.equal(store.consumes.length, 1);
  });
  it("key header only from env; activity is one tap-only call and cached", async () => {
    const { calls, headers, f } = fake();
    await run(`address=${UQ}&detail=activity`, f, { TONCENTER_API_KEY: "test-key" });
    await run(`address=${encodeURIComponent(RAW)}&detail=activity`, f);
    assert.equal(calls.length, 1); assert.match(calls[0]!, /getTransactions\?.*limit=20/);
    assert.equal(headers[0]!["X-API-Key"], "test-key");
  });
  it("429/timeout parts are null, never zero; truncation at 100 visible", async () => {
    let body = await (await run(`address=${UQ}`, fake({ fail: "getAddressInformation" }).f)).json();
    assert.equal(body.account, null); assert.ok(body.jettons);
    clearTonXrayCache();
    body = await (await run(`address=${UQ}`, fake({ wallets: "throw" }).f)).json();
    assert.ok(body.account); assert.equal(body.jettons, null);
    clearTonXrayCache();
    const rows = Array.from({ length: 100 }, (_, i) => row(`0:${(i + 1).toString(16).padStart(64, "0")}`, "1"));
    body = await (await run(`address=${UQ}`, fake({ wallets: wallets(rows) }).f)).json();
    assert.equal(body.jettons.truncated, true); assert.equal(body.jettons.other.length, 25); assert.equal(body.jettons.otherTotal, 100);
  });
  it("budget denial is busy with zero upstream calls", async () => {
    const now = Date.now();
    await store.consume(now, [{ key: "tonxray:global", limit: 120, windowMs: 60_000, n: 120 }]);
    const { calls, f } = fake();
    assert.equal((await handleTonXray(get(`address=${UQ}`), { fetch: f, env: {}, now, sleep: async () => {} })).status, 429);
    assert.equal(calls.length, 0);
  });
  it("copy and boundaries: no verdict promises, GRAM amounts, no Home read, no send/trade import", () => {
    const view = readFileSync(new URL("../../components/vela/ton-xray-view.tsx", import.meta.url), "utf8");
    const route = readFileSync(new URL("../../routes/ton-xray.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(view + route, /\b(score|grade|safe|rent|reclaim|cleanup|audited|earn|healthy)\b|risk-free/i);
    assert.match(view, /GRAM/); assert.doesNotMatch(view, /\} TON\b/);
    assert.doesNotMatch(readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8"), /ton-xray/);
    for (const file of ["./ton-send.server.ts", "./dedust-quote.server.ts", "./ton-jettons.server.ts"])
      assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /ton-xray|parseXrayPinned/);
    assert.doesNotMatch(view, /ton-jetton-registry|mainnet-core|from "@\/lib\/vela\/ton-jettons"/);
  });
});
