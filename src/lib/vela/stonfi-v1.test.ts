// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** STON.fi v1 unwired core: live 2026-12-14 math vectors, caps, exact
 *  unsigned messages, fake Toncenter read, outcomes. No network/funds.
 *  The test pin is a fixture only — the production table stays empty. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { STONFI_FEE_ADDRESS, tradableJetton } from "./mainnet-core.ts";
import { derivePinnedJettonWallet } from "./ton-usdt-wallet.ts";
import {
  STONFI_V1_OPS, STONFI_V1_PINS, STONFI_V1_ROUTER, buildStonfiV1Message,
  checkStonfiV1SwapPayload, classifyStonfiV1Outcome, quoteStonfiV1,
  stonfiV1Math, stonfiV1Pin, stonfiV1SwapPayload, type StonfiV1Pin, type StonfiV1PoolData,
} from "./stonfi-v1.ts";
import { parseStonfiV1PoolData, readStonfiV1Pool } from "./stonfi-v1.server.ts";

const UTYA = tradableJetton("utya")!;
const PTON_WALLET = ton.Address.parseRaw("0:1150b518b2626ad51899f98887f8824b70065456455f7fe2813f012699a4061f").toString();
const CODE = ton.beginCell().storeUint(7, 32).endCell();
const PIN: StonfiV1Pin = {
  id: "fixture", symbol: "UTYA", master: UTYA.master, decimals: 9,
  pool: "EQCO9NDT4Il25_4ZpHIOgMAUbRJvpsI9pLzqhD8X7eTVB7X_",
  routerJettonWallet: derivePinnedJettonWallet(ton, UTYA, ton.Address.parse(STONFI_V1_ROUTER)).toString(),
  routerPtonWallet: PTON_WALLET,
  poolCodeHash: CODE.hash().toString("hex"), routerCodeHash: CODE.hash().toString("hex"),
  jettonCapUnits: 1_000_000_000_000n,
  walletCodeHex: UTYA.walletCodeHex, walletCodeHash: UTYA.walletCodeHash, walletLayout: UTYA.walletLayout,
};
const POOL: StonfiV1PoolData = {
  reserve0: 6623783117687229n, reserve1: 156638895996655n,
  token0Wallet: PIN.routerJettonWallet, token1Wallet: PTON_WALLET,
  lpFeeBps: 70, protocolFeeBps: 30, refFeeBps: 30,
  protocolFeeAddress: STONFI_V1_ROUTER, collected0: 0n, collected1: 0n,
  poolCodeHash: PIN.poolCodeHash, routerCodeHash: PIN.routerCodeHash, readAtMs: 1_000_000,
};
const OWN = ton.Address.parse("UQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAZAm");

describe("stonfi v1 math (live vectors 2026-12-14, fees 70/30/30)", () => {
  it("REDO/CHERRY/UTYA 1 GRAM buys and sells exact, referral included", () => {
    const f = { lpFeeBps: 70, protocolFeeBps: 30, refFeeBps: 30 };
    assert.deepEqual(stonfiV1Math({ amountIn: 1_000_000_000n, reserveIn: 121802115873829n, reserveOut: 3092307942098523n, ...f }),
      { baseOut: 25210044430n, protocolFee: 75630134n, referralFee: 75630134n, amountOut: 25058784162n });
    assert.deepEqual(stonfiV1Math({ amountIn: 1_000_000_000n, reserveIn: 88745923086583n, reserveOut: 4905382674979774720n, ...f }),
      { baseOut: 54886921270623n, protocolFee: 164660763812n, referralFee: 164660763812n, amountOut: 54557599742999n });
    assert.deepEqual(stonfiV1Math({ amountIn: 1_000_000_000n, reserveIn: 156638895996655n, reserveOut: 6623783117687229n, ...f }),
      { baseOut: 41990687544n, protocolFee: 125972063n, referralFee: 125972063n, amountOut: 41738743418n });
    assert.equal(stonfiV1Math({ amountIn: 1_000_000_000_000n, reserveIn: 3092307942098523n, reserveOut: 121802115873829n, ...f })!.amountOut, 38865860873n);
    assert.equal(stonfiV1Math({ amountIn: 1_000_000_000_000n, reserveIn: 6623783117687229n, reserveOut: 156638895996655n, ...f })!.amountOut, 23338021757n);
    // Synthetic ceil fixture from the report.
    assert.deepEqual(stonfiV1Math({ amountIn: 1000n, reserveIn: 100000n, reserveOut: 200000n, lpFeeBps: 20, protocolFeeBps: 10, refFeeBps: 10 }),
      { baseOut: 1976n, protocolFee: 2n, referralFee: 2n, amountOut: 1972n });
  });
  it("absurd fees, zero and drain refuse; ref fee is per-pool, never 0.1% hardcoded", () => {
    const base = { amountIn: 1000n, reserveIn: 100000n, reserveOut: 200000n, lpFeeBps: 70, protocolFeeBps: 30, refFeeBps: 30 };
    assert.equal(stonfiV1Math({ ...base, lpFeeBps: 201 }), null);
    assert.equal(stonfiV1Math({ ...base, protocolFeeBps: 101 }), null);
    assert.equal(stonfiV1Math({ ...base, refFeeBps: 101 }), null);
    assert.equal(stonfiV1Math({ ...base, amountIn: 0n }), null);
    assert.equal(stonfiV1Math({ ...base, reserveIn: 0n }), null);
    assert.notEqual(stonfiV1Math(base)!.referralFee, stonfiV1Math({ ...base, refFeeBps: 10 })!.referralFee);
  });
});

describe("stonfi v1 quote gates", () => {
  const q = (over: Partial<Parameters<typeof quoteStonfiV1>[0]> = {}) => quoteStonfiV1({
    pin: PIN, pool: POOL, direction: "TON_TO_JETTON", amountIn: 1_000_000_000n,
    slippageBps: 50, nowMs: 1_000_000, ...over,
  });
  it("empty production table; fixture quote exact with every fee plain", () => {
    assert.equal(STONFI_V1_PINS.length, 0);
    assert.equal(stonfiV1Pin("utya"), null);
    const r = q()!;
    assert.equal(r.amountOut, "41738743418");
    assert.equal(r.minimumOut, "41530049700");
    assert.deepEqual([r.lpFeeBps, r.protocolFeeBps, r.refFeeBps], [70, 30, 30]);
    assert.ok(BigInt(r.minimumOut) < BigInt(r.amountOut));
    // Either wallet order prices the same.
    assert.equal(q({ pool: { ...POOL, reserve0: POOL.reserve1, reserve1: POOL.reserve0, token0Wallet: PTON_WALLET, token1Wallet: PIN.routerJettonWallet } })!.amountOut, r.amountOut);
  });
  it("hash, wallet, stale, cap, reserve and equality-minimum refusals", () => {
    assert.equal(q({ pool: { ...POOL, poolCodeHash: "00" } }), null);
    assert.equal(q({ pool: { ...POOL, routerCodeHash: "00" } }), null);
    assert.equal(q({ pool: { ...POOL, token0Wallet: STONFI_V1_ROUTER } }), null);
    assert.equal(q({ nowMs: 1_031_000 }), null);
    assert.equal(q({ amountIn: 25_000_000_001n }), null);
    assert.equal(q({ direction: "JETTON_TO_TON", amountIn: PIN.jettonCapUnits + 1n }), null);
    assert.equal(q({ slippageBps: 0 }), null); // min == net refunds on-chain
    assert.equal(q({ pool: { ...POOL, reserve1: 50_000_000_000n } }), null); // >1% of reserve
    assert.equal(q({ pool: { ...POOL, refFeeBps: 500 } }), null);
  });
});

describe("stonfi v1 unsigned messages", () => {
  const nowSec = 1_800_000_000;
  const build = (direction: "TON_TO_JETTON" | "JETTON_TO_TON", over = {}) => buildStonfiV1Message(ton, {
    pin: PIN, direction, amountIn: 1_000_000_000n, minimumOut: 41530049700n,
    estimatedOut: 41738743418n, queryId: 42n, own: OWN, validUntil: nowSec + 120, nowSec, ...over,
  });
  it("buy: pTON wallet, amount+0.185, TEP-74 body decoded field by field", () => {
    const m = build("TON_TO_JETTON");
    assert.equal(m.to.toString(), PTON_WALLET);
    assert.equal(m.value, 1_185_000_000n);
    const s = m.body.beginParse();
    assert.equal(s.loadUint(32), 0x0f8a7ea5);
    assert.equal(s.loadUintBig(64), 42n);
    assert.equal(s.loadCoins(), 1_000_000_000n);
    assert.equal(s.loadAddress()?.toString(), STONFI_V1_ROUTER);
    assert.equal(s.loadMaybeAddress(), null); // SDK PtonV1 response addr_none
    assert.equal(s.loadBit(), false);
    assert.equal(s.loadCoins(), 185_000_000n);
    assert.equal(s.loadBit(), true);
    assert.ok(checkStonfiV1SwapPayload(ton, s.loadRef(), { askWallet: PIN.routerJettonWallet, minimumOut: 41530049700n, user: OWN.toString() }));
    assert.equal(s.remainingBits, 0); assert.equal(s.remainingRefs, 0);
  });
  it("sell: locally derived own wallet, 0.17/0.125, excesses to user", () => {
    // Real UTYA sell vector above: cap units in, 23.338021757 GRAM net.
    const m = build("JETTON_TO_TON", { amountIn: PIN.jettonCapUnits, estimatedOut: 23338021757n, minimumOut: 23221331648n });
    assert.equal(m.to.toString(), derivePinnedJettonWallet(ton, PIN, OWN).toString());
    assert.equal(m.value, 170_000_000n);
    const s = m.body.beginParse();
    s.loadUint(32); s.loadUintBig(64); s.loadCoins();
    assert.equal(s.loadAddress()?.toString(), STONFI_V1_ROUTER);
    assert.equal(s.loadAddress()?.toString(), OWN.toString());
    assert.equal(s.loadBit(), false);
    assert.equal(s.loadCoins(), 125_000_000n);
    s.loadBit();
    assert.ok(checkStonfiV1SwapPayload(ton, s.loadRef(), { askWallet: PTON_WALLET, minimumOut: 23221331648n, user: OWN.toString() }));
  });
  it("caps, expiry, equality minimum and payload tampering refuse", () => {
    assert.throws(() => build("TON_TO_JETTON", { amountIn: 25_000_000_001n }));
    assert.throws(() => build("JETTON_TO_TON", { amountIn: PIN.jettonCapUnits + 1n }));
    // Signing path, not quote-only: within the coin cap but over 25 GRAM
    // net refuses on estimated or minimum; exactly 25 GRAM net builds.
    assert.throws(() => build("JETTON_TO_TON", { estimatedOut: 25_000_000_001n, minimumOut: 24_000_000_000n }), /25 GRAM/);
    assert.throws(() => build("JETTON_TO_TON", { estimatedOut: 41738743418n, minimumOut: 25_000_000_001n }), /25 GRAM/);
    assert.ok(build("JETTON_TO_TON", { estimatedOut: 25_000_000_000n, minimumOut: 24_875_000_000n }).body);
    assert.throws(() => build("TON_TO_JETTON", { validUntil: nowSec + 301 }));
    assert.throws(() => build("TON_TO_JETTON", { minimumOut: 41738743418n }));
    const good = stonfiV1SwapPayload(ton, { askWallet: ton.Address.parse(PTON_WALLET), minimumOut: 5n, user: OWN });
    const extra = ton.beginCell().storeSlice(good.beginParse()).storeUint(1, 1).endCell();
    assert.equal(checkStonfiV1SwapPayload(ton, extra, { askWallet: PTON_WALLET, minimumOut: 5n, user: OWN.toString() }), false);
    assert.equal(checkStonfiV1SwapPayload(ton, good, { askWallet: STONFI_V1_ROUTER, minimumOut: 5n, user: OWN.toString() }), false);
    assert.ok(ton.Address.parse(STONFI_FEE_ADDRESS).workChain === 0);
  });
});

describe("stonfi v1 fresh read and outcomes", () => {
  const num = (n: bigint) => ({ type: "num", value: `0x${n.toString(16)}` });
  const addr = (a: string) => ({ type: "cell", value: ton.beginCell().storeAddress(ton.Address.parse(a)).endCell().toBoc().toString("base64") });
  const stack = [num(POOL.reserve0), num(POOL.reserve1), addr(PIN.routerJettonWallet), addr(PTON_WALLET),
    num(70n), num(30n), num(30n), addr(STONFI_V1_ROUTER), num(0n), num(0n)];
  it("exact stack parses; shifted/truncated refuse", () => {
    const h = { poolCodeHash: PIN.poolCodeHash, routerCodeHash: PIN.routerCodeHash };
    assert.equal(parseStonfiV1PoolData(ton, stack, h, 5)!.refFeeBps, 30);
    assert.equal(parseStonfiV1PoolData(ton, stack.slice(0, 9), h, 5), null);
    assert.equal(parseStonfiV1PoolData(ton, [...stack, num(1n)], h, 5), null);
  });
  it("fake Toncenter: hashes gate, 429 hard stop", async () => {
    const okFetch = (async (url: string) => Response.json(String(url).includes("runGetMethod")
      ? { exit_code: 0, stack }
      : { ok: true, result: { state: "active", code: CODE.toBoc().toString("base64") } })) as typeof fetch;
    const r = await readStonfiV1Pool({ fetch: okFetch, now: 9, env: {} }, PIN);
    assert.equal((r as typeof POOL).reserve0, POOL.reserve0);
    let calls = 0;
    const busy = (async () => { calls++; return new Response("{}", { status: 429 }); }) as typeof fetch;
    assert.equal(await readStonfiV1Pool({ fetch: busy, env: {} }, PIN), "rate-limited");
    assert.equal(calls, 1);
  });
  it("success/refund/bounce/unknown distinct; referral never upgrades unknown", () => {
    assert.deepEqual(classifyStonfiV1Outcome({ opsSeen: [STONFI_V1_OPS.swapOk, STONFI_V1_OPS.swapOkRef] }), { outcome: "success", referralSeen: true });
    assert.equal(classifyStonfiV1Outcome({ opsSeen: [STONFI_V1_OPS.refundReserveErr] }).outcome, "refund");
    assert.equal(classifyStonfiV1Outcome({ bounced: true }).outcome, "bounce");
    assert.deepEqual(classifyStonfiV1Outcome({ opsSeen: [STONFI_V1_OPS.swapOkRef] }), { outcome: "unknown", referralSeen: true });
    assert.equal(classifyStonfiV1Outcome({}).outcome, "unknown");
  });
});
