// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** DeDust trade signer: SDK byte vectors plus refusals. No network, no funds.
 * Fixtures are @dedust/sdk 0.8.7 output captured 2026-12-12 for a dummy sender,
 * query 12345, deadline 2000000000 — byte-identical or this fails. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ton from "@ton/core";
import { dedustSwapBody, signDedustTradeWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { DEDUST_NATIVE_VAULT, DEDUST_POOL, DEDUST_USDT_VAULT, dedustJetton } from "./mainnet-core.ts";
const USDT = dedustJetton("usdt")!;
import { deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";

const DUMMY = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";

describe("DeDust payloads, byte-identical to @dedust/sdk 0.8.7", () => {
  it("native vault swap: 1 GRAM, limit 772552", () => {
    const { body } = dedustSwapBody(ton, ton.Address.parse(DUMMY), USDT, {
      direction: "TON_TO_JETTON", amountIn: 1_000_000_000n, minimumOut: 772_552n, queryId: 12345n, deadline: 2_000_000_000,
    });
    assert.equal(body.hash().toString("hex"), "454da6ae47e9e357067e877cdc6add3f774841dec5ee5161f007fee6bc6eb943");
    assert.equal(body.toBoc().toString("base64"), "te6cckEBAgEAYQABa+oGGF0AAAAAAAAwOUO5rKAIAHy/+VG7+ebYbZP+jeYqxVVqNzIpCLWthNl7zJOrFKsQMLychAEAS3c1lACAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAhwg8qoQ==");
  });
  it("jetton forward and full TEP-74: 10 USDT, limit 12.5 GRAM, 0.25 GRAM forwarded", () => {
    const { body, forward } = dedustSwapBody(ton, ton.Address.parse(DUMMY), USDT, {
      direction: "JETTON_TO_TON", amountIn: 10_000_000n, minimumOut: 12_500_000_000n, queryId: 12345n, deadline: 2_000_000_000,
    });
    assert.equal(forward!.hash().toString("hex"), "cf545d6d0aee50f90e76871c0d062dd305e0ae52c437d09a9d52489856e6ee67");
    assert.equal(body.hash().toString("hex"), "136e9b5a4e6f6539dbd5641f90a46a460e1f9b09e50c4bd53746a6a24e8acdeb");
    assert.equal(body.toBoc().toString("base64"), "te6cckEBAwEAsQABrg+KfqUAAAAAAAAwOTmJaAgAMVUcXdqi6PtcBngPNycQeyg5Wx7Kiz5d05ro6W1x2rsAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBIHc1lAQEBV+Og1IKAB8v/lRu/nm2G2T/o3mKsVVajcyKQi1rYTZe8yTqxSrEFAukO3QBAAgBLdzWUAIAAICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICHPcRHD");
  });
});

describe("DeDust trade signer", () => {
  const key = new Uint8Array(32).fill(1);
  const NOW = 2_000_000_000 - 240;
  const base = {
    jettonId: "usdt" as const, direction: "TON_TO_JETTON" as const, amountIn: 1_000_000_000n, estimatedOut: 776_435n, slippageBps: 50,
    queryId: 42n, seqno: 3, validUntil: NOW + 120, deadline: NOW + 240, deploy: false,
  };
  const realNow = Date.now;
  before(() => { Date.now = () => NOW * 1000; });
  after(() => { Date.now = realNow; });

  const innerOf = (boc: string) => {
    const ext = ton.loadMessage(ton.Cell.fromBase64(boc).beginParse());
    const body = ext.body.beginParse();
    body.loadBuffer(64); body.loadUint(32); body.loadUint(32); body.loadUint(32); body.loadUint(8);
    assert.equal(body.loadUint(8), 3); // send mode
    return ton.loadMessageRelaxed(body.loadRef().beginParse());
  };

  it("native: pinned vault, amount + 0.25 GRAM, bounce, own recipient, signer-recomputed minimum", async () => {
    const s = await signDedustTradeWithKey(key, base);
    assert.equal(s.destination, DEDUST_NATIVE_VAULT);
    assert.equal(s.valueNano, "1250000000");
    assert.equal(s.minimumOut, "772552"); // floor(776435 * 9950/10000), not caller-given
    const inner = innerOf(s.boc);
    assert.equal(inner.info.type, "internal");
    if (inner.info.type !== "internal") return;
    assert.equal(inner.info.dest.toString(), DEDUST_NATIVE_VAULT);
    assert.equal(inner.info.value.coins, 1_250_000_000n);
    assert.equal(inner.info.bounce, true);
    const b = inner.body.beginParse();
    assert.equal(b.loadUint(32), 0xea06185d);
    assert.equal(b.loadUintBig(64), 42n);
    assert.equal(b.loadCoins(), 1_000_000_000n);
    assert.equal(b.loadAddress().toString(), DEDUST_POOL);
    assert.equal(b.loadUint(1), 0); // given_in
    assert.equal(b.loadCoins(), 772_552n);
    assert.equal(b.loadBit(), false); // no next hop
    const params = b.loadRef().beginParse();
    assert.equal(params.loadUint(32), NOW + 240);
    assert.equal(params.loadAddress().toString({ bounceable: false }), s.from); // recipient is always this wallet
    assert.equal(params.loadUint(2), 0); // addr_none: no referral
    assert.equal(params.remainingBits, 2); // no fulfill/reject payload
    assert.ok(ton.Cell.fromBase64(s.estimateBody).beginParse().loadBuffer(64).every((x) => x === 0));
  });

  it("jetton: own locally derived USDT wallet, 0.3 GRAM attach, pinned USDT vault in the TEP-74 body", async () => {
    const own = (await tonConnectAccountWithKey(key)).friendly;
    const s = await signDedustTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: 10_000_000n, estimatedOut: 12_852_931_825n });
    assert.equal(s.destination, deriveUsdtJettonWallet(ton, ton.Address.parse(own)).toString());
    assert.equal(s.valueNano, "300000000");
    const inner = innerOf(s.boc);
    if (inner.info.type !== "internal") return assert.fail("internal");
    assert.equal(inner.info.bounce, true);
    const b = inner.body.beginParse();
    assert.equal(b.loadUint(32), 0x0f8a7ea5);
    b.loadUintBig(64);
    assert.equal(b.loadCoins(), 10_000_000n);
    assert.equal(b.loadAddress().toString(), DEDUST_USDT_VAULT);
    assert.equal(b.loadAddress().toString({ bounceable: false }), own); // excesses home
    assert.equal(b.loadBit(), false); // no custom payload
    assert.equal(b.loadCoins(), 250_000_000n); // forwarded
    assert.equal(b.loadBit(), true);
    const fwd = b.loadRef().beginParse();
    assert.equal(fwd.loadUint(32), 0xe3a0d482);
    assert.equal(fwd.loadAddress().toString(), DEDUST_POOL);
  });

  it("deploy: first trade carries the wallet StateInit, same pinned inner message", async () => {
    const s = await signDedustTradeWithKey(key, { ...base, seqno: 0, deploy: true });
    assert.ok(s.initCode && s.initData);
    const ext = ton.loadMessage(ton.Cell.fromBase64(s.boc).beginParse());
    assert.ok(ext.init?.code && ext.init?.data);
    assert.equal(ext.init.code.toBoc().toString("base64"), s.initCode);
    const inner = innerOf(s.boc);
    if (inner.info.type !== "internal") return assert.fail("internal");
    assert.equal(inner.info.dest.toString(), DEDUST_NATIVE_VAULT);
    assert.equal(inner.info.value.coins, 1_250_000_000n);
  });

  it("caps exact in the signer, +1 refused both directions; gas stays inside send caps", async () => {
    assert.ok((await signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_000n })).boc);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, amountIn: 25_000_000_001n }), /25 GRAM/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: 25_000_000n, estimatedOut: 30_000_000_000n }), /estimated receive/); // B-M2: unit cap alone no longer passes
    await assert.rejects(signDedustTradeWithKey(key, { ...base, direction: "JETTON_TO_TON", amountIn: 25_000_001n, estimatedOut: 30_000_000_000n }), /25 USDT/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, amountIn: 0n }), /above zero/);
  });

  it("refuses bad direction, slippage over 1%, zero/huge estimate, dead or far deadline, bad query", async () => {
    await assert.rejects(signDedustTradeWithKey(key, { ...base, direction: "USDT_TO_SOL" as never }), /Only GRAM with/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, slippageBps: 101 }), /slippage/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, slippageBps: 50.5 }), /slippage/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, estimatedOut: 0n }), /Bad quote/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, estimatedOut: 2n ** 64n }), /Bad quote/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, deadline: NOW - 1 }), /deadline/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, deadline: NOW + 301 }), /deadline/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, deadline: NOW + 60 }), /deadline/); // before wallet expiry
    await assert.rejects(signDedustTradeWithKey(key, { ...base, queryId: 2n ** 64n }), /query/);
    await assert.rejects(signDedustTradeWithKey(key, { ...base, validUntil: NOW + 86_400 }), /Bad message expiry/);
  });
});
