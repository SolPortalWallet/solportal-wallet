// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Deployed TON contract code hashes (2026-12-16, B-M1 narrowed): every pin
 * against its exact captured Toncenter cell, the pure shape judge, and
 * adversarial quote/wallet cases — a valid different cell at each position,
 * another coin's real code, frozen/missing/junk, 429 first and mid-check,
 * warm-cache mismatch, exact call counts, handler 409 vs 502/429. Fake
 * Toncenter only; no network, no funds. A pin is first-use trust: these
 * tests prove change detection, never that the captured code is safe. */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { readFileSync } from "node:fs";
import {
  DEDUST_FACTORY, DEDUST_NATIVE_VAULT, DEDUST_NATIVE_VAULT_CODE_HASH, TRADABLE_JETTONS,
  dedustJetton, stonfiJetton, tradableJetton,
} from "./mainnet-core.ts";
import { TON_CODE_BOC_BY_ADDRESS } from "./ton-code-hash-fixtures.ts";
import { activeAccountCodeHash, codeHashOf } from "./gram-staking.server.ts";
import { dedustQuoteCost, handleDedustQuote, readDedustQuote } from "./dedust-quote.server.ts";
import { handleStonfiQuote, readStonfiQuote } from "./stonfi-quote.server.ts";
import { handleTonSend, readPinnedJettonWallet } from "./ton-send.server.ts";
import { pinnedJetton } from "./ton-jetton-registry.ts";
import { derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { TONCENTER_COST } from "../upstream-budget.server.ts";

const NOW = 1_700_000_000_000;
const USDT = dedustJetton("usdt")!;
const DOGS = dedustJetton("dogs")!;
const MAJOR = stonfiJetton("major")!;
const STORM = stonfiJetton("storm")!;
const VOLYA = stonfiJetton("volya")!;
const CHANGED = "Contracts changed since SolPortal verified them. Nothing was sent.";
/** A valid one-cell BoC that is none of the pins. */
const OTHER_CELL = ton.beginCell().storeUint(9, 8).endCell().toBoc().toString("base64");
/** Two roots, hand-built BoC (cells 1 and 2): never one code cell. */
const MULTI_ROOT = Buffer.from("b5ee9c720101020200060001000201000202", "hex").toString("base64");
afterEach(() => setRateStore(null));

type Spec = { status?: number; state?: string; code?: string | null; ok?: boolean; network?: boolean };
const cell = (c: { toBoc(): Buffer }) => ({ type: "cell", value: c.toBoc().toString("base64") });
const addr = (a: string) => cell(ton.beginCell().storeAddress(ton.Address.parse(a)).endCell());
const num = (n: bigint | number) => ({ type: "num", value: `0x${BigInt(n).toString(16)}` });

/**
 * Fake Toncenter serving the captured code for every pinned address unless
 * overridden, VOLYA's getters/pool/simulate for the one legit v2.1 quote,
 * and recording every call so "no later call" is asserted, not assumed.
 */
function fake(over: Record<string, Spec> = {}) {
  const calls: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    const u = String(url);
    if (u.includes("getAddressInformation")) {
      const address = new URL(u).searchParams.get("address") ?? "";
      calls.push(`account:${address}`);
      const o = over[address] ?? {};
      if (o.network) throw new Error("down");
      if (o.status) return json({ ok: false }, o.status);
      return json({ ok: o.ok ?? true, result: {
        state: o.state ?? "active", balance: "0", last_transaction_id: { lt: "10" }, sync_utime: 1_700_000_000,
        ...("code" in o ? (o.code === null ? {} : { code: o.code }) : { code: TON_CODE_BOC_BY_ADDRESS[address] }),
      } });
    }
    if (u.includes("api.ston.fi")) {
      calls.push("simulate");
      return json({
        offer_address: "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", ask_address: VOLYA.master,
        offer_jetton_wallet: VOLYA.routerPtonWallet, ask_jetton_wallet: VOLYA.routerJettonWallet,
        router_address: VOLYA.router, pool_address: VOLYA.pool, offer_units: "1000000000", ask_units: "51179971225360",
        router: { address: VOLYA.router, major_version: 2, minor_version: 1, router_type: "ConstantProduct", is_locked: false,
          pton_master_address: "EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S", pton_wallet_address: VOLYA.routerPtonWallet,
          pton_version: "2.1", pool_creation_enabled: false, liquidity_provision_disabled: true },
      });
    }
    if (u.includes("getWalletInformation")) {
      calls.push("getWalletInformation");
      return json({ ok: true, result: { wallet: true, wallet_id: 698983191, wallet_type: "v4 r2", seqno: 3 } });
    }
    const b = JSON.parse(init?.body ?? "{}") as { method: string; address: string };
    calls.push(b.method);
    switch (b.method) {
      case "get_router_version": return json({ exit_code: 0, stack: [num(2n), num(1n), cell(ton.beginCell().storeStringTail("noprovision").endCell())] });
      case "get_liquidity_provision_disabled": return json({ exit_code: 0, stack: [{ type: "num", value: "-0x1" }] });
      case "get_pool_type": return json({ exit_code: 0, stack: [cell(ton.beginCell().storeStringTail("constant_product").endCell())] });
      case "get_pool_data": return json({ exit_code: 0, stack: [num(0n), addr(VOLYA.router), num(1n),
        num(136580308539319320n), num(2646313082652n), addr(VOLYA.routerJettonWallet), addr(VOLYA.routerPtonWallet),
        num(20), num(10), addr(VOLYA.router), num(0n), num(0n)] });
      default: return json({ exit_code: 11, stack: [] });
    }
  }) as unknown as typeof fetch;
  return { calls, deps: { fetch: fetchFn, now: NOW, env: {}, cache: new Map(), sleep: async () => {} } };
}
const dedustReq = { jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
const DEDUST_POSITIONS = [USDT.pool, DEDUST_NATIVE_VAULT, USDT.jettonVault, USDT.master];

describe("pins and captured fixtures", () => {
  it("35 new pins, hash format, review date, DOGS pool kept different", () => {
    const fresh: string[] = [DEDUST_NATIVE_VAULT_CODE_HASH];
    for (const e of TRADABLE_JETTONS) {
      assert.equal(e.codeHashReviewDate, "2026-12-16", e.id);
      fresh.push(e.masterCodeHash);
      if (e.venue === "dedust") fresh.push(e.poolCodeHash, e.jettonVaultCodeHash);
      else if (e.stonfiRouter.version === "2.2") fresh.push(e.stonfiRouter.routerCodeHash, e.stonfiRouter.poolCodeHash);
      // VOLYA's router/pool pins predate the capture and matched on it.
    }
    assert.equal(fresh.length, 35);
    for (const h of [...fresh, VOLYA.stonfiRouter.routerCodeHash, VOLYA.stonfiRouter.poolCodeHash,
      ...TRADABLE_JETTONS.map((e) => e.walletCodeHash)])
      assert.match(h, /^[0-9a-f]{64}$/);
    assert.notEqual(DOGS.poolCodeHash, USDT.poolCodeHash, "pools are per coin, never one constant");
    assert.deepEqual([TONCENTER_COST.dedustQuoteWarm, TONCENTER_COST.dedustQuoteCold,
      TONCENTER_COST.stonfiQuote, TONCENTER_COST.stonfiQuoteV21, TONCENTER_COST.jettonWallet], [7, 12, 5, 7, 3]);
  });
  it("every fixture hashes to its pin: 37 contracts + one deployed wallet per coin", () => {
    const expected = new Map<string, string>([[DEDUST_NATIVE_VAULT, DEDUST_NATIVE_VAULT_CODE_HASH]]);
    for (const e of TRADABLE_JETTONS) {
      expected.set(e.master, e.masterCodeHash);
      if (e.venue === "dedust") {
        expected.set(e.pool, e.poolCodeHash);
        expected.set(e.jettonVault, e.jettonVaultCodeHash);
        // The captured deployed wallet was the jetton vault's own.
        expected.set(derivePinnedJettonWallet(ton, e, ton.Address.parse(e.jettonVault)).toString(), e.walletCodeHash);
      } else {
        expected.set(e.router, e.stonfiRouter.routerCodeHash);
        expected.set(e.pool, e.stonfiRouter.poolCodeHash);
        expected.set(e.routerJettonWallet, e.walletCodeHash);
      }
    }
    assert.equal(expected.size, 49);
    assert.deepEqual(Object.keys(TON_CODE_BOC_BY_ADDRESS).sort(), [...expected.keys()].sort(),
      "no fixture without a pin, no pin without a fixture");
    for (const [address, pin] of expected)
      assert.equal(codeHashOf(ton, TON_CODE_BOC_BY_ADDRESS[address]!), pin, address);
    // Test cells never ship: no production module imports the fixture.
    for (const f of ["./dedust-quote.server.ts", "./stonfi-quote.server.ts", "./ton-send.server.ts", "./gram-staking.server.ts", "./mainnet-core.ts"])
      assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /ton-code-hash-fixtures/, f);
  });
  it("pure judge: only 2xx + ok + active + one bounded cell hashes", () => {
    const good = TON_CODE_BOC_BY_ADDRESS[USDT.pool]!;
    const at = (r: { status: number; json: unknown } | null) => activeAccountCodeHash(ton, r);
    const body = (result: unknown, ok: unknown = true) => ({ status: 200, json: { ok, result } });
    assert.equal(at(body({ state: "active", code: good })), USDT.poolCodeHash);
    assert.equal(at({ status: 299, json: { ok: true, result: { state: "active", code: good } } }), USDT.poolCodeHash);
    for (const bad of [
      null, { status: 199, json: { ok: true, result: { state: "active", code: good } } },
      { status: 300, json: { ok: true, result: { state: "active", code: good } } },
      { status: 500, json: { ok: true, result: { state: "active", code: good } } },
      body({ state: "active", code: good }, false), body({ state: "frozen", code: good }),
      body({ state: "uninitialized", code: good }), body({ state: "active" }),
      body({ state: "active", code: "" }), body({ state: "active", code: 7 }),
      body({ state: "active", code: "A".repeat(131_073) }), body({ state: "active", code: "not-a-boc!!" }),
      body({ state: "active", code: MULTI_ROOT }), body(null), { status: 200, json: null },
    ]) assert.equal(at(bad), null, JSON.stringify(bad)?.slice(0, 90));
    assert.equal(ton.Cell.fromBoc(Buffer.from(MULTI_ROOT, "base64")).length, 2, "the multi-root case is real");
  });
});

describe("DeDust code checks", () => {
  it("a valid different cell at each position: code-changed, no later call", async () => {
    for (const [i, address] of DEDUST_POSITIONS.entries()) {
      const f = fake({ [address]: { code: OTHER_CELL } });
      assert.equal(await readDedustQuote(f.deps, dedustReq), "code-changed", address);
      assert.deepEqual(f.calls, DEDUST_POSITIONS.slice(0, i + 1).map((a) => `account:${a}`),
        "no identity, readiness, reserves or estimate after a mismatch");
    }
  });
  it("another coin's real code is still changed code", async () => {
    // DOGS' pool cell at USDT's pool; NOT's master cell at USDT's master.
    const pool = fake({ [USDT.pool]: { code: TON_CODE_BOC_BY_ADDRESS[DOGS.pool] } });
    assert.equal(await readDedustQuote(pool.deps, dedustReq), "code-changed");
    assert.equal(pool.calls.length, 1);
    const master = fake({ [USDT.master]: { code: TON_CODE_BOC_BY_ADDRESS[tradableJetton("not")!.master] } });
    assert.equal(await readDedustQuote(master.deps, dedustReq), "code-changed");
    assert.equal(master.calls.length, 4);
  });
  it("frozen/uninitialized/missing/oversize/junk/multi/non-2xx/network: unavailable, never named", async () => {
    for (const spec of [{ state: "frozen" }, { state: "uninitialized" }, { code: null },
      { code: "A".repeat(131_073) }, { code: "not-a-boc!!" }, { code: MULTI_ROOT },
      { status: 500 }, { status: 403 }, { ok: false }, { network: true }] as Spec[]) {
      const f = fake({ [USDT.pool]: spec });
      assert.equal(await readDedustQuote(f.deps, dedustReq), null, JSON.stringify(spec).slice(0, 60));
      assert.equal(f.calls.length, 1);
    }
  });
  it("429 first and mid-check hard-stops; warm identity never skips the check", async () => {
    const first = fake({ [USDT.pool]: { status: 429 } });
    assert.equal(await readDedustQuote(first.deps, dedustReq), "rate-limited");
    assert.equal(first.calls.length, 1);
    const mid = fake({ [USDT.master]: { status: 429 } });
    assert.equal(await readDedustQuote(mid.deps, dedustReq), "rate-limited");
    assert.equal(mid.calls.length, 4, "no identity or estimate after a mid-check 429");
    const warm = fake({ [USDT.master]: { code: OTHER_CELL } });
    warm.deps.cache.set(`${DEDUST_FACTORY}|usdt`,
      { pool: USDT.pool, nativeVault: DEDUST_NATIVE_VAULT, jettonVault: USDT.jettonVault, nativeIndex: 0, atMs: NOW });
    assert.equal(dedustQuoteCost(warm.deps, NOW, "usdt"), 7);
    assert.equal(await readDedustQuote(warm.deps, dedustReq), "code-changed");
    assert.equal(warm.calls.length, 4, "warm mismatch refuses with no estimate");
  });
});

describe("STON.fi code checks", () => {
  const majorReq = { jettonId: "major" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
  const volyaReq = { jettonId: "volya" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, slippageBps: 50 };
  it("v2.2 and VOLYA: a valid different cell at each position, no pool read or simulate", async () => {
    for (const [entry, req] of [[MAJOR, majorReq], [VOLYA, volyaReq]] as const) {
      const positions = [entry.router, entry.pool, entry.master];
      for (const [i, address] of positions.entries()) {
        const f = fake({ [address]: { code: OTHER_CELL } });
        assert.equal(await readStonfiQuote(f.deps, req), "code-changed", `${entry.id} ${address}`);
        assert.deepEqual(f.calls, positions.slice(0, i + 1).map((a) => `account:${a}`));
      }
    }
  });
  it("wrong coin, frozen/junk, 429 first and mid-check", async () => {
    // VOLYA's router cell on a v2.2 pin, and STORM's master cell for MAJOR.
    assert.equal(await readStonfiQuote(fake({ [MAJOR.router]: { code: TON_CODE_BOC_BY_ADDRESS[VOLYA.router] } }).deps, majorReq), "code-changed");
    assert.equal(await readStonfiQuote(fake({ [MAJOR.master]: { code: TON_CODE_BOC_BY_ADDRESS[STORM.master] } }).deps, majorReq), "code-changed");
    for (const spec of [{ state: "frozen" }, { code: null }, { code: MULTI_ROOT }, { status: 500 }, { network: true }] as Spec[]) {
      const f = fake({ [MAJOR.pool]: spec });
      assert.equal(await readStonfiQuote(f.deps, majorReq), null);
      assert.equal(f.calls.length, 2, "no master, pool data or simulate after a junk pool");
    }
    const first = fake({ [MAJOR.router]: { status: 429 } });
    assert.equal(await readStonfiQuote(first.deps, majorReq), "rate-limited");
    assert.equal(first.calls.length, 1);
    const mid = fake({ [VOLYA.master]: { status: 429 } });
    assert.equal(await readStonfiQuote(mid.deps, volyaReq), "rate-limited");
    assert.equal(mid.calls.length, 3, "no version/LP getter after a mid-check 429");
  });
  it("legit VOLYA quote exact: 7 Toncenter calls in order, then simulate", async () => {
    const f = fake();
    const q = await readStonfiQuote({ ...f.deps, now: 1000 }, volyaReq);
    assert.ok(q && q !== "rate-limited" && q !== "thin" && q !== "sell-cap" && q !== "code-changed");
    assert.equal(q.amountOut, "51179971225359");
    assert.deepEqual(f.calls, [`account:${VOLYA.router}`, `account:${VOLYA.pool}`, `account:${VOLYA.master}`,
      "get_router_version", "get_liquidity_provision_disabled", "get_pool_type", "get_pool_data", "simulate"]);
  });
});

describe("handler refusals", () => {
  const post = (path: string, body: unknown) => new Request(`https://app.solportalwallet.com/api/${path}`, {
    method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" },
    body: JSON.stringify(body),
  });
  it("409 changed vs 502 unavailable vs 429 busy, both venues, exact words", async () => {
    const cases = [
      { run: (f: ReturnType<typeof fake>) => handleDedustQuote(post("dedust-quote", { jettonId: "usdt", direction: "TON_TO_JETTON", amountUnits: "1000000000" }), f.deps), at: USDT.pool },
      { run: (f: ReturnType<typeof fake>) => handleStonfiQuote(post("stonfi-quote", { jettonId: "major", direction: "TON_TO_JETTON", amountUnits: "1000000000" }), f.deps), at: MAJOR.router },
    ];
    for (const c of cases) {
      setRateStore(new FakeRateStore());
      const changed = await c.run(fake({ [c.at]: { code: OTHER_CELL } }));
      assert.equal(changed.status, 409);
      assert.deepEqual(await changed.json(), { error: CHANGED });
      setRateStore(new FakeRateStore());
      assert.equal((await c.run(fake({ [c.at]: { state: "frozen" } }))).status, 502);
      setRateStore(new FakeRateStore());
      // Busy through the bounded paced retries: 429, never a made-up change.
      assert.equal((await c.run(fake({ [c.at]: { status: 429 } }))).status, 429);
    }
  });
});

describe("the user's deployed jetton wallet", () => {
  const OWNER = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY"; // public vector
  function walletFake(id: string, spec: Spec) {
    const pins = tradableJetton(id)!;
    const jw = derivePinnedJettonWallet(ton, pins, ton.Address.parse(OWNER)).toString();
    const calls: string[] = [];
    const fetchFn = (async (url: string, init?: { body?: string }) => {
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (String(url).includes("getAddressInformation")) {
        calls.push("account");
        return json({ ok: true, result: { state: spec.state ?? "active", balance: "0", last_transaction_id: { lt: "0" }, sync_utime: 1,
          ...("code" in spec ? (spec.code === null ? {} : { code: spec.code }) : { code: Buffer.from(pins.walletCodeHex, "hex").toString("base64") }) } }, spec.status ?? 200);
      }
      const b = JSON.parse(init?.body ?? "{}") as { method: string };
      calls.push(b.method);
      return b.method === "get_wallet_address"
        ? json({ exit_code: 0, stack: [addr(jw)] })
        : json({ exit_code: 0, stack: [num(123n), addr(OWNER), addr(pins.master)] });
    }) as unknown as typeof fetch;
    return { calls, jw, deps: { fetch: fetchFn, env: {} } };
  }
  it("library and ordinary wallets read; uninitialized stays proven zero", async () => {
    for (const id of ["not", "fish"]) { // library-reference cell, then ordinary
      const f = walletFake(id, {});
      assert.deepEqual(await readPinnedJettonWallet(f.deps, pinnedJetton(id)!, OWNER),
        { jettonWallet: f.jw, units: "123", deployed: true }, id);
      assert.deepEqual(f.calls, ["get_wallet_address", "account", "get_wallet_data"], "cost 3, unchanged");
      const un = walletFake(id, { state: "uninitialized", code: null });
      assert.deepEqual(await readPinnedJettonWallet(un.deps, pinnedJetton(id)!, OWNER),
        { jettonWallet: f.jw, units: "0", deployed: false }, id);
    }
  });
  it("wrong/missing/junk/frozen code: unavailable, no get_wallet_data, no named throw", async () => {
    for (const spec of [{ code: OTHER_CELL }, { code: null }, { code: "not-a-boc!!" },
      { code: MULTI_ROOT }, { code: "A".repeat(131_073) }, { state: "frozen" }, { status: 500 }, { status: 429 }] as Spec[]) {
      const f = walletFake("not", spec);
      assert.equal(await readPinnedJettonWallet(f.deps, pinnedJetton("not")!, OWNER), null);
      assert.deepEqual(f.calls, ["get_wallet_address", "account"]);
    }
    // Another coin's real wallet code (FISH's) at NOT's wallet refuses too.
    const fish = tradableJetton("fish")!;
    const f = walletFake("not", { code: Buffer.from(fish.walletCodeHex, "hex").toString("base64") });
    assert.equal(await readPinnedJettonWallet(f.deps, pinnedJetton("not")!, OWNER), null);
    assert.deepEqual(f.calls, ["get_wallet_address", "account"]);
  });
  it("the state answer never carries the internal code field", async () => {
    setRateStore(new FakeRateStore());
    const f = fake({ [OWNER]: { code: TON_CODE_BOC_BY_ADDRESS[USDT.pool] } });
    const res = await handleTonSend(new Request("https://app.solportalwallet.com/api/ton-send", {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7" },
      body: JSON.stringify({ action: "state", address: OWNER }),
    }), f.deps);
    assert.equal(res.status, 200);
    const body = await res.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["balanceNano", "destinationState", "lastLt", "seqno", "state", "syncUtime"]);
    assert.ok(!("code" in body));
  });
});
