// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** USDT jetton: pure policy, signer vectors decoded back, server read with a fake
 * Toncenter (live-captured v3 shape), client with a fake API. No network, no funds. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as tonCore from "@ton/core";
import { Address, Cell, beginCell, loadMessage, loadMessageRelaxed } from "@ton/core";
import { USDT_MASTER, USDT_SEND_CAP_UNITS, USDT_WALLET_CODE_HASH, USDT_WALLET_CODE_HEX, deriveUsdtJettonWallet, formatUsdt, parseUsdtAmount, usdtBalanceCheck, usdtConfirmation } from "./ton-jetton.ts";
import { signTonJettonWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { readUsdtWallet } from "./ton-send.server.ts";
import { executeUsdtTransfer } from "./ton-jetton-client.ts";
import type { TonWalletState } from "./ton-send-client.ts";

const DEST = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const JW = new Address(0, Buffer.alloc(32, 9)).toString(); // bounceable jetton wallet stand-in

describe("USDT policy", () => {
  it("6 decimals exact, junk refused", () => {
    assert.equal(parseUsdtAmount("50"), USDT_SEND_CAP_UNITS);
    assert.equal(parseUsdtAmount("0.000001"), 1n);
    assert.equal(parseUsdtAmount(".5"), 500_000n);
    for (const bad of ["0", "-1", "1e3", "1.0000001", "", "abc"]) assert.equal(parseUsdtAmount(bad), null, bad);
    assert.equal(formatUsdt("12500000"), "12.5");
    assert.equal(formatUsdt("0"), "0");
  });
  it("needs USDT and 0.15 GRAM gas+fee", () => {
    assert.equal(usdtBalanceCheck(10n, 9n, 10n ** 12n).ok, false);
    assert.equal(usdtBalanceCheck(10n, 10n, 149_999_999n).ok, false);
    assert.equal(usdtBalanceCheck(10n, 10n, 150_000_000n).ok, true);
  });
  it("outer landing alone is never delivered; balance drop confirms; deadline is unknown", () => {
    const b = { beforeUnits: 100n, amountUnits: 40n, deadlineSeconds: 500, nowSeconds: 100 };
    assert.equal(usdtConfirmation({ ...b, outer: "confirmed", currentUnits: 100n }), "pending");
    assert.equal(usdtConfirmation({ ...b, outer: "confirmed", currentUnits: 60n }), "confirmed");
    assert.equal(usdtConfirmation({ ...b, outer: "confirmed", currentUnits: 100n, nowSeconds: 501 }), "unknown");
    assert.equal(usdtConfirmation({ ...b, outer: "expired", currentUnits: null }), "expired");
    assert.equal(usdtConfirmation({ ...b, outer: "pending", currentUnits: 60n }), "pending");
  });
});

describe("local USDT derivation (audit B-M2)", () => {
  // Captured 2026-12-12 from the pinned master's own get_wallet_address on mainnet:
  // four deployed wallets, then two undeployed owners. A deployed wallet's on-chain
  // code cell hashed to USDT_WALLET_CODE_HASH and its data was exactly
  // status:uint4, balance:Coins, owner, master; tonapi named the same wallet for
  // the fourth owner. TON docs' different data layout matched none of these.
  const VECTORS: [string, string][] = [
    ["EQBehRIx6FzdxsfsBvxVw5DZmgG-W-_M1UyNOzoOE4DPvn1D", "EQAAAABc7L3CPp_kFdUwre5mfvNbTT20zEkIi08xkXmob5lS"],
    ["EQA-q-yjb4Sp0L9FrrJQGL3Qx1AcJtq0BGyE6kJju86a27to", "EQAAAAQByB6u3tbbFEI3boBvkfKFsRrCnXEBtoSppFdyH9n2"],
    ["EQBluohcvAYxuN2wQp_TFJnL3MFc8TpAs18n7dLDgJZzAru4", "EQAAAAVOLBFORBDYLAxp05x456GOHyrq7XREcvvtr3opgSgj"],
    ["EQBpY9MNLFOnwqL2A8dqMuefpgrcUDED2t2uWWPaHNibyWWu", "EQAAAAaspKzFrhVPzoznjo4hH7iSM5ZtPQH_hz3LUy6RB44N"],
    ["EQAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB8Jh", "EQB118QGS7-Vav0autPcwAt7y2jql9GUWjpFJHYfNjn0_Roe"],
    ["EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c", "EQDDvpI0mkS3MrOXCJFc5PelbsWOm1fvDaFRW2ITx96vg2b2"],
  ];
  it("pinned code hashes to its pin and every on-chain vector derives exactly", () => {
    assert.equal(Cell.fromHex(USDT_WALLET_CODE_HEX).hash().toString("hex"), USDT_WALLET_CODE_HASH);
    for (const [owner, wallet] of VECTORS)
      assert.equal(deriveUsdtJettonWallet(tonCore, Address.parse(owner)).toString(), wallet, owner);
    // Bounceable/non-bounceable forms of one owner are one wallet; wc -1 refuses.
    assert.equal(
      deriveUsdtJettonWallet(tonCore, Address.parse(Address.parse(VECTORS[0]![0]).toString({ bounceable: false }))).toString(),
      VECTORS[0]![1]);
    assert.throws(() => deriveUsdtJettonWallet(tonCore, new Address(-1, Buffer.alloc(32))), /workchain 0/);
  });
});

describe("USDT signer", () => {
  const key = new Uint8Array(32).fill(1);
  let base = { prices: [{ solPerUnit: 0.1, atMs: (2_000_000_000 - 120) * 1000 }, { solPerUnit: 0.1, atMs: (2_000_000_000 - 120) * 1000 }] as const, nowMs: (2_000_000_000 - 120) * 1000, jettonWallet: JW, destination: DEST, amountUnits: 12_500_000n, queryId: 42n, comment: "memo-1" as string | null, seqno: 3, validUntil: 2_000_000_000, deploy: false };
  before(async () => {
    const own = (await tonConnectAccountWithKey(key)).friendly;
    base = { ...base, jettonWallet: deriveUsdtJettonWallet(tonCore, Address.parse(own)).toString() };
  });
  // The signer bounds expiry to device time; pin the clock to the vector's moment.
  const realNow = Date.now;
  before(() => { Date.now = () => (2_000_000_000 - 120) * 1000; });
  after(() => { Date.now = realNow; });
  it("cap enforced in the signer, boundary exact", async () => {
    await assert.rejects(signTonJettonWithKey(key, { ...base, amountUnits: USDT_SEND_CAP_UNITS + 1n }), /50 USDT/);
    assert.ok((await signTonJettonWithKey(key, { ...base, amountUnits: USDT_SEND_CAP_UNITS })).boc);
  });
  it("value cap and stale price refuse in signer, zero signature", async () => {
    const rich = [{ solPerUnit: 1, atMs: base.nowMs }, { solPerUnit: 1, atMs: base.nowMs }] as const;
    await assert.rejects(signTonJettonWithKey(key, { ...base, prices: rich, amountUnits: 26_000_000n }), /25 GRAM of value/);
    const stale = [{ solPerUnit: 0.1, atMs: base.nowMs - 121_000 }, { solPerUnit: 0.1, atMs: base.nowMs - 121_000 }] as const;
    await assert.rejects(signTonJettonWithKey(key, { ...base, prices: stale }), /price/i);
    await assert.rejects(signTonJettonWithKey(key, { ...base, jettonId: "not", amountUnits: 1n }), /Jetton wallet mismatch/);
  });
  it("TEP-74 body decodes back: op, query, units, dest, own response, no custom, 1 nanoton forward, comment ref; bounce true, 0.1 GRAM", async () => {
    const s = await signTonJettonWithKey(key, base);
    const ext = loadMessage(Cell.fromBase64(s.boc).beginParse());
    assert.equal(ext.info.type, "external-in");
    const body = ext.body.beginParse();
    body.loadBuffer(64); body.loadUint(32); body.loadUint(32); body.loadUint(32); body.loadUint(8);
    assert.equal(body.loadUint(8), 3); // send mode
    const inner = loadMessageRelaxed(body.loadRef().beginParse());
    assert.equal(inner.info.type, "internal");
    if (inner.info.type !== "internal") return;
    assert.equal(inner.info.dest.toString(), base.jettonWallet);
    assert.equal(inner.info.value.coins, 100_000_000n);
    assert.equal(inner.info.bounce, true);
    const t = inner.body.beginParse();
    assert.equal(t.loadUint(32), 0x0f8a7ea5);
    assert.equal(t.loadUintBig(64), 42n);
    assert.equal(t.loadCoins(), 12_500_000n);
    assert.equal(t.loadAddress().toRawString(), Address.parse(DEST).toRawString());
    assert.equal(t.loadAddress().toRawString(), Address.parse(s.from).toRawString());
    assert.equal(t.loadBit(), false); // custom payload none
    assert.equal(t.loadCoins(), 1n); // forward
    assert.equal(t.loadBit(), true); // forward payload in ref
    const comment = t.loadRef().beginParse();
    assert.equal(comment.loadUint(32), 0);
    assert.equal(comment.loadStringTail(), "memo-1");
  });
  it("no comment is inline-empty; self-send and raw addresses refused", async () => {
    const s = await signTonJettonWithKey(key, { ...base, comment: null });
    assert.ok(s.boc);
    await assert.rejects(signTonJettonWithKey(key, { ...base, destination: s.from }), /own TON/);
    await assert.rejects(signTonJettonWithKey(key, { ...base, jettonWallet: "0:" + "a".repeat(64) }), /full TON/);
    await assert.rejects(signTonJettonWithKey(key, { ...base, validUntil: base.validUntil + 86_400 }), /Bad message expiry/);
    // A lying server naming any other contract is refused in the signer itself.
    await assert.rejects(signTonJettonWithKey(key, { ...base, jettonWallet: JW }), /Jetton wallet mismatch/);
    await assert.rejects(signTonJettonWithKey(key, { ...base, jettonWallet: USDT_MASTER }), /Jetton wallet mismatch/);
  });
});

describe("readUsdtWallet", () => {
  const owner = DEST;
  const JW = deriveUsdtJettonWallet(tonCore, Address.parse(owner)).toString();
  const addrCell = (a: string) => ({ type: "cell", value: beginCell().storeAddress(Address.parse(a)).endCell().toBoc().toString("base64") });
  function fake(state: string, data?: unknown[], named = JW) {
    return (async (url: string, init?: { body?: string }) => {
      const json = (v: unknown) => ({ status: 200, json: async () => v });
      if (String(url).includes("getAddressInformation"))
        return json({ ok: true, result: { state, balance: "0", last_transaction_id: { lt: "0" }, sync_utime: 1, code: Buffer.from(USDT_WALLET_CODE_HEX, "hex").toString("base64") } });
      const body = JSON.parse(init?.body ?? "{}") as { method: string; address: string };
      if (body.method === "get_wallet_address") {
        assert.equal(body.address, USDT_MASTER); // pinned master only
        return json({ exit_code: 0, stack: [addrCell(named)] });
      }
      return json({ exit_code: 0, stack: data });
    }) as unknown as typeof fetch;
  }
  it("undeployed is proven 0; frozen is unavailable", async () => {
    assert.deepEqual(await readUsdtWallet({ fetch: fake("uninitialized") }, owner), { jettonWallet: JW, units: "0", deployed: false });
    assert.equal(await readUsdtWallet({ fetch: fake("frozen") }, owner), null);
    // Toncenter naming any contract but the locally derived wallet fails closed,
    // even with a fully fabricated active balance behind it.
    const other = new Address(0, Buffer.alloc(32, 9)).toString();
    const fabricated = [{ type: "num", value: "0xbebc20" }, addrCell(owner), addrCell(USDT_MASTER)];
    assert.equal(await readUsdtWallet({ fetch: fake("active", fabricated, other) }, owner), null);
    assert.equal(await readUsdtWallet({ fetch: fake("uninitialized", undefined, other) }, owner), null);
  });
  it("active balance only when owner and master match; hex numbers", async () => {
    const good = [{ type: "num", value: "0xbebc20" }, addrCell(owner), addrCell(USDT_MASTER), addrCell(JW)];
    assert.deepEqual(await readUsdtWallet({ fetch: fake("active", good) }, owner), { jettonWallet: JW, units: "12500000", deployed: true });
    const wrongOwner = [good[0], addrCell(JW), addrCell(USDT_MASTER)];
    assert.equal(await readUsdtWallet({ fetch: fake("active", wrongOwner) }, owner), null);
    const wrongMaster = [good[0], addrCell(owner), addrCell(JW)];
    assert.equal(await readUsdtWallet({ fetch: fake("active", wrongMaster) }, owner), null);
    assert.equal(await readUsdtWallet({ fetch: fake("active", [{ type: "num", value: "-0x1" }, addrCell(owner), addrCell(USDT_MASTER)]) }, owner), null);
  });
});

describe("executeUsdtTransfer", () => {
  const FROM = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
  const STATE: TonWalletState = { state: "active", balanceNano: "1000000000", seqno: 3, lastLt: "10", syncUtime: 1_000, destinationState: null };
  function harness(over: Partial<Record<string, (n: number) => unknown>> = {}) {
    let now = 1_000;
    const counts = new Map<string, number>();
    const replies: Record<string, (n: number) => unknown> = {
      state: () => STATE,
      jetton: (n) => ({ id: "usdt", jettonWallet: JW, units: n === 1 ? "40000000" : "27500000", deployed: true }),
      fee: () => ({ feeNano: "5000000" }),
      broadcast: () => ({ outcome: "accepted" }),
      confirm: () => ({ seqno: 4, windowComplete: true, txs: [{ lt: "11", hash: "b".repeat(64), inBodyHash: "c".repeat(64), outs: [{ destination: JW, valueNano: "100000000" }] }] }),
      ...over,
    };
    return {
      count: (a: string) => counts.get(a) ?? 0,
      deps: {
        api: async (body: Record<string, unknown>) => {
          const a = String(body.action); const n = (counts.get(a) ?? 0) + 1; counts.set(a, n);
          return replies[a]!(n);
        },
        sign: async () => ({ boc: "BOC", estimateBody: "UNSIGNED", bodyHash: "c".repeat(64), initCode: null, initData: null, from: FROM }),
        sleep: async (ms: number) => { now += ms / 1000; },
        nowSeconds: () => now,
        queryId: () => 7n,
        fetchPrices: async () => [{ solPerUnit: 0.1, atMs: now * 1000 }, { solPerUnit: 0.1, atMs: now * 1000 }] as const,
        nowMs: () => now * 1000,
      },
    };
  }
  it("confirms on landed outer + balance drop, one broadcast", async () => {
    const h = harness();
    const r = await executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, h.deps);
    assert.equal(r.status, "confirmed");
    assert.equal(h.count("broadcast"), 1);
  });
  it("ambiguous broadcast is polled to unknown, never resent", async () => {
    const h = harness({
      broadcast: () => ({ outcome: "unknown" }),
      confirm: () => ({ seqno: null, txs: [] }),
      usdt: () => ({ jettonWallet: JW, units: "40000000", deployed: true }),
    });
    const r = await executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, h.deps);
    assert.equal(r.status, "unknown");
    assert.equal(h.count("broadcast"), 1);
  });
  it("no fee estimate means no broadcast; a concurrent USDT send cannot confirm this one", async () => {
    const missing = harness({ fee: () => ({ feeNano: null }) });
    await assert.rejects(executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, missing.deps), /Couldn't check the TON network fee/);
    assert.equal(missing.count("broadcast"), 0);
    const concurrent = harness({
      confirm: () => ({ seqno: 4, windowComplete: true, txs: [
        { lt: "11", hash: "b".repeat(64), inBodyHash: "e".repeat(64), outs: [{ destination: JW, valueNano: "100000000" }] },
        { lt: "10", hash: "d".repeat(64), inBodyHash: null, outs: [] }] }),
    });
    assert.equal((await executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, concurrent.deps)).status, "failed");
  });
  it("insufficient USDT or gas throws before signing", async () => {
    const low = harness({ jetton: () => ({ id: "usdt", jettonWallet: JW, units: "1", deployed: true }) });
    await assert.rejects(executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, low.deps), /Not enough USDT/);
    const gas = harness({ state: () => ({ ...STATE, balanceNano: "100000000" }) });
    await assert.rejects(executeUsdtTransfer({ from: FROM, destination: DEST, amountUnits: 12_500_000n }, gas.deps), /0\.15 GRAM/);
    assert.equal(low.count("broadcast") + gas.count("broadcast"), 0);
  });
});

describe("Telegram-only gating", () => {
  it("TON Send lives only on TON Home and the lazy GRAM actions (full-screen TonSendScreen), both Telegram only", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const home = readFileSync(new URL("../../components/vela/home.tsx", import.meta.url), "utf8");
    assert.match(home, /telegram/i);
    const dir = new URL("../../components/vela/", import.meta.url);
    const users = readdirSync(dir).filter((f) => f.endsWith(".tsx") && readFileSync(new URL(f, dir), "utf8").includes("<TonSendScreen"));
    assert.deepEqual(users.sort(), ["ton-gram-actions.tsx", "ton-home.tsx"]);
  });
});
