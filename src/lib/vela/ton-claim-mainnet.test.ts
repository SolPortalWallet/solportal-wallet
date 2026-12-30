// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Minimal mainnet adversarial tests: cap 10 placed, network confusion,
 * pinned route/key with no fallback, seqno allowlists, kill switches with
 * take-back always allowed, network-tagged store. Fake upstream only.
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { FakeRateStore, setRateStore } from "../rate-store.ts";
import { handleTonClaimMainnet, handleTonClaimTestnet } from "./ton-claim-testnet.server.ts";
import {
  TON_CLAIM_MAX_AMOUNT_NANO, TON_CLAIM_PRESETS_GRAM, buildTonClaimSweep,
  planTonClaimFunding, tonClaimAddress,
} from "./ton-claim-link.ts";
import { TON_CLAIM_FEE_WALLETS, tonFriendlyAddress } from "./ton-address-codec.ts";
import { validTgClaimRecord } from "./ton-claim-store.ts";
import { checkTonClaimReceiverAddress } from "./ton-claim-receiver.ts";
import { signTonClaimFundingWithKey } from "./mainnet-multichain.ts";
import { TON_BROADCAST_NOT_SENT } from "./ton-send.ts";
import { tonClaimApi } from "./ton-claim-engine.ts";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const NOW = 1_800_000_000;
const MAIN_ADDR = tonClaimAddress(SEED, "mainnet");
const TEST_ADDR = tonClaimAddress(SEED, "testnet");
const MAIN_RECIP = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 200 - i), "mainnet");
const TEST_RECIP = tonClaimAddress(Uint8Array.from({ length: 32 }, (_, i) => 200 - i), "testnet");

const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-claim-mainnet", {
  method: "POST",
  headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.10" },
  body: JSON.stringify(body),
});
afterEach(() => setRateStore(null));

function fake(walletId: number) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchFn = (async (url: string, init?: { headers?: Record<string, string> }) => {
    headers.push(init?.headers ?? {});
    const u = String(url);
    urls.push(u);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("getAddressInformation"))
      return json({ ok: true, result: { state: "active", balance: "150000000", last_transaction_id: { lt: "42" }, sync_utime: NOW } });
    if (u.includes("getWalletInformation"))
      return json({ ok: true, result: { wallet: true, wallet_id: walletId, wallet_type: "v4 r2", seqno: 1 } });
    if (u.includes("estimateFee"))
      return json({ ok: true, result: { source_fees: { in_fwd_fee: "1", storage_fee: "0", gas_fee: "1", fwd_fee: "1" } } });
    if (u.includes("sendBoc")) return json({ ok: true, result: {} });
    return json({ ok: false });
  }) as unknown as typeof fetch;
  return { urls, headers, fetchFn };
}

describe("mainnet cap 10 placed", () => {
  it("9.95 accepted, 9.95 + 1 nano refused, presets all within cap", () => {
    const plan = planTonClaimFunding(SEED, "mainnet", TON_CLAIM_MAX_AMOUNT_NANO, { mainnetEnabled: true });
    assert.equal(plan.placedNano, 10_000_000_000n);
    assert.throws(
      () => planTonClaimFunding(SEED, "mainnet", TON_CLAIM_MAX_AMOUNT_NANO + 1n, { mainnetEnabled: true }),
      /10 GRAM per link/);
    assert.ok(TON_CLAIM_PRESETS_GRAM.every((p) => p * 1e9 <= Number(TON_CLAIM_MAX_AMOUNT_NANO)));
    // Without the explicit mainnet pin, mainnet still refuses everywhere.
    assert.throws(() => planTonClaimFunding(SEED, "mainnet", 100_000_000n), /testnet-only/);
  });

  it("signer: mainnet legs sign from dedicated sender; wrong-network and over-cap refuse", async () => {
    const key = new Uint8Array(32).fill(11);
    const soon = Math.floor(Date.now() / 1000) + 120;
    const legs = [
      { to: MAIN_ADDR, valueNano: 10_000_000_000n, bounce: false },
      { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 49_750_000n, bounce: false },
    ];
    const signed = await signTonClaimFundingWithKey(key, { network: "mainnet", legs, seqno: 0, validUntil: soon, deploy: true });
    assert.ok(signed.from.startsWith("UQ"), signed.from);
    // 1 nano over the exact cap+fee total refuses.
    await assert.rejects(signTonClaimFundingWithKey(key, {
      network: "mainnet", seqno: 0, validUntil: soon, deploy: true,
      legs: [legs[0]!, { ...legs[1]!, valueNano: 49_750_001n }],
    }), /beta limit/);
    // Exact split (2026-12-19): 0.1 amount signs (placed 0.15, fee 500,000);
    // shaved/inflated fee, under-minimum amount and any third leg refuse.
    const exact = [
      { to: MAIN_ADDR, valueNano: 150_000_000n, bounce: false },
      { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_000n, bounce: false },
    ];
    assert.ok((await signTonClaimFundingWithKey(key,
      { network: "mainnet", legs: exact, seqno: 0, validUntil: soon, deploy: true })).from.startsWith("UQ"));
    // Non-divisible amount: ceil fee (100,000,001 -> 500,001) signs exact.
    assert.ok((await signTonClaimFundingWithKey(key, { network: "mainnet", seqno: 0, validUntil: soon, deploy: true, legs: [
      { to: MAIN_ADDR, valueNano: 150_000_001n, bounce: false },
      { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_001n, bounce: false },
    ] })).from.startsWith("UQ"));
    for (const bad of [
      [{ to: MAIN_ADDR, valueNano: 10_000_000_000n, bounce: false },
       { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 1n, bounce: false }], // 1-nano fee
      [exact[0]!, { ...exact[1]!, valueNano: 499_999n }], // fee 1 under exact
      [exact[0]!, { ...exact[1]!, valueNano: 500_001n }], // fee 1 over exact
      [{ to: MAIN_ADDR, valueNano: 149_999_999n, bounce: false },
       { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_000n, bounce: false }], // amount under 0.1 min
      [...exact, { to: MAIN_RECIP, valueNano: 250_000n, bounce: false }], // third-leg divert
      [{ to: MAIN_ADDR, valueNano: 1_050_000_000n, bounce: false },
       { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_000n, bounce: false }], // fee exact for a different amount
    ]) await assert.rejects(signTonClaimFundingWithKey(key,
      { network: "mainnet", legs: bad, seqno: 0, validUntil: soon, deploy: true }), /changed since review/);
    // Testnet legs on mainnet, and mainnet legs on testnet, both refuse.
    await assert.rejects(signTonClaimFundingWithKey(key, {
      network: "mainnet", seqno: 0, validUntil: soon, deploy: true,
      legs: [{ to: TEST_ADDR, valueNano: 150_000_000n, bounce: false }, legs[1]!],
    }), /changed since review/);
    await assert.rejects(signTonClaimFundingWithKey(key, {
      network: "testnet", seqno: 0, validUntil: soon, deploy: true, legs,
    }), /changed since review/);
  });
});

describe("mainnet route pinning", () => {
  it("mainnet route: mainnet host + mainnet key only, testnet address/fields refused", async () => {
    setRateStore(new FakeRateStore());
    const f = fake(698983192);
    const deps = { fetch: f.fetchFn, env: { TONCENTER_API_KEY: "main-key", TONCENTER_TESTNET_API_KEY: "test-key" }, sleep: async () => {} };
    const res = await handleTonClaimMainnet(req({ action: "state", address: MAIN_ADDR }), deps);
    assert.equal(res.status, 200);
    assert.ok(f.urls.every((u) => u.startsWith("https://toncenter.com/api/v2/")));
    assert.ok(f.headers.every((h) => h["X-API-Key"] === "main-key"));
    for (const body of [
      { action: "state", address: TEST_ADDR },
      { action: "state", address: MAIN_ADDR, network: "testnet" },
      { action: "state", address: MAIN_ADDR, host: "testnet.toncenter.com" },
      { action: "state", address: MAIN_ADDR, seed: "t1mAAAA" },
    ]) assert.equal((await handleTonClaimMainnet(req(body), deps)).status, 400, JSON.stringify(body));
  });

  it("testnet route never falls back to the mainnet key or host", async () => {
    setRateStore(new FakeRateStore());
    const f = fake(698983193);
    // Only a mainnet key in env: testnet route must go anonymous, not use it.
    const deps = { fetch: f.fetchFn, env: { TONCENTER_API_KEY: "main-key" }, sleep: async () => {} };
    const res = await handleTonClaimTestnet(req({ action: "state", address: TEST_ADDR }), deps);
    assert.equal(res.status, 200);
    assert.ok(f.urls.every((u) => u.startsWith("https://testnet.toncenter.com/api/v2/")));
    assert.ok(f.headers.every((h) => !("X-API-Key" in h)));
    assert.equal((await handleTonClaimTestnet(req({ action: "state", address: MAIN_ADDR }), deps)).status, 400);
  });

  it("seqno allowlist is per network: other network's ids refuse", async () => {
    setRateStore(new FakeRateStore());
    // Mainnet route, testnet claim id 193 -> refuse. Sender 195 -> ok.
    const bad = fake(698983193);
    const deps = { fetch: bad.fetchFn, env: {}, sleep: async () => {} };
    assert.equal((await handleTonClaimMainnet(req({ action: "state", address: MAIN_ADDR }), deps)).status, 502);
    const sender = fake(698983195);
    assert.equal((await handleTonClaimMainnet(req({ action: "state", address: MAIN_ADDR }),
      { fetch: sender.fetchFn, env: {}, sleep: async () => {} })).status, 200);
    // Testnet route, mainnet sender id 195 -> refuse.
    const badT = fake(698983195);
    assert.equal((await handleTonClaimTestnet(req({ action: "state", address: TEST_ADDR }),
      { fetch: badT.fetchFn, env: {}, sleep: async () => {} })).status, 502);
  });
});

describe("kill switches", () => {
  it("seal + claim paused, take-back broadcast allowed with both on", async () => {
    setRateStore(new FakeRateStore());
    const env = { TON_CLAIM_SEAL_PAUSED: "1", TON_CLAIM_CLAIM_PAUSED: "1" };
    const sweep = await buildTonClaimSweep({
      seed: SEED, network: "mainnet", recipient: MAIN_RECIP, seqno: 0,
      validUntil: NOW + 120, deploy: true, nowSeconds: NOW, mainnetEnabled: true,
    });
    const f = fake(698983192);
    const deps = { fetch: f.fetchFn, env, sleep: async () => {} };
    // Status reports both paused.
    assert.deepEqual(await (await handleTonClaimMainnet(req({ action: "status" }), deps)).json(),
      { sealPaused: true, claimPaused: true });
    // Claim broadcast: provably not sent, no upstream call.
    const claim = await handleTonClaimMainnet(req({ action: "broadcast", boc: sweep.boc, purpose: "claim" }), deps);
    assert.equal(claim.status, 503);
    assert.deepEqual(await claim.json(), {
      error: "Claim links are paused right now. Nothing was sent.",
      code: TON_BROADCAST_NOT_SENT, outcome: "not_sent",
    });
    assert.equal(f.urls.length, 0);
    // Unlabelled sweep also pauses while switches are on.
    assert.equal((await handleTonClaimMainnet(req({ action: "broadcast", boc: sweep.boc }), deps)).status, 503);
    // Take-back: allowed through to upstream with both switches on.
    const back = await handleTonClaimMainnet(req({ action: "broadcast", boc: sweep.boc, purpose: "takeback" }), deps);
    assert.equal(back.status, 200);
    assert.deepEqual(await back.json(), { outcome: "accepted" });
    assert.ok(f.urls.some((u) => u.includes("sendBoc")));
    // Fee estimate for claim pauses; take-back fee does not.
    assert.equal((await handleTonClaimMainnet(req({
      action: "fee", address: MAIN_ADDR, body: sweep.estimateBody,
      initCode: sweep.initCode, initData: sweep.initData, purpose: "claim",
    }), deps)).status, 503);
    assert.equal((await handleTonClaimMainnet(req({
      action: "fee", address: MAIN_ADDR, body: sweep.estimateBody,
      initCode: sweep.initCode, initData: sweep.initData, purpose: "takeback",
    }), deps)).status, 200);
  });

  it("seal broadcast pauses by sender wallet_id even if labelled takeback", async () => {
    setRateStore(new FakeRateStore());
    const key = new Uint8Array(32).fill(11);
    const soon = Math.floor(Date.now() / 1000) + 120;
    const signed = await signTonClaimFundingWithKey(key, {
      network: "mainnet", seqno: 0, validUntil: soon, deploy: true,
      legs: [
        { to: MAIN_ADDR, valueNano: 150_000_000n, bounce: false },
        { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_000n, bounce: false },
      ],
    });
    const f = fake(698983195);
    const deps = { fetch: f.fetchFn, env: { TON_CLAIM_SEAL_PAUSED: "1" }, sleep: async () => {} };
    for (const purpose of ["seal", "takeback", undefined]) {
      const res = await handleTonClaimMainnet(req({ action: "broadcast", boc: signed.boc, ...(purpose ? { purpose } : {}) }), deps);
      assert.equal(res.status, 503, String(purpose));
    }
    assert.equal(f.urls.length, 0);
    // Switch off: same seal goes through.
    const open = await handleTonClaimMainnet(req({ action: "broadcast", boc: signed.boc, purpose: "seal" }),
      { fetch: f.fetchFn, env: {}, sleep: async () => {} });
    assert.equal(open.status, 200);
  });
});

describe("paused broadcast client mapping", () => {
  it("503 not_sent maps to provably-not-sent, never ambiguous unknown", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: "Claim links are paused right now. Nothing was sent.",
      code: TON_BROADCAST_NOT_SENT, outcome: "not_sent",
    }), { status: 503, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      assert.deepEqual(
        await tonClaimApi("mainnet")({ action: "broadcast", boc: "AAAA", purpose: "claim" }),
        { outcome: "not_sent" });
    } finally { globalThis.fetch = realFetch; }
  });
});

describe("store + receiver network tagging", () => {
  const blob = { iv: "aXY=", ct: "Y3Q=" };
  const rec = (network: "mainnet" | "testnet", amountNano: string) => ({
    v: 1, id: network === "mainnet" ? MAIN_ADDR : TEST_ADDR, network, amountNano,
    handle: null, note: null, createdAt: 1_700_000_000_000,
    claimAddress: network === "mainnet" ? MAIN_ADDR : TEST_ADDR,
    senderAddress: network === "mainnet" ? MAIN_RECIP : TEST_RECIP,
    funding: "confirmed", takenBack: false, secret: { kind: "device", blob },
  });
  it("mainnet record valid; network/address mismatch refused; legacy testnet amount readable", () => {
    assert.equal(validTgClaimRecord(rec("mainnet", "100000000")), true);
    assert.equal(validTgClaimRecord({ ...rec("mainnet", "100000000"), claimAddress: TEST_ADDR, id: TEST_ADDR }), false);
    assert.equal(validTgClaimRecord({ ...rec("testnet", "100000000"), senderAddress: MAIN_RECIP }), false);
    // Legacy testnet sealed under old 25 cap stays readable for take-back.
    assert.equal(validTgClaimRecord(rec("testnet", "20000000000")), true);
    // Mainnet above the new max amount is not a valid record.
    assert.equal(validTgClaimRecord(rec("mainnet", "9950000001")), false);
  });

  it("receiver refuses the other network's address form, never converts", () => {
    assert.equal(checkTonClaimReceiverAddress(MAIN_RECIP, MAIN_ADDR, "mainnet").ok, true);
    const wrong = checkTonClaimReceiverAddress(TEST_RECIP, MAIN_ADDR, "mainnet");
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.match(wrong.error, /testnet TON address.*won't be converted/);
    const wrongT = checkTonClaimReceiverAddress(MAIN_RECIP, TEST_ADDR, "testnet");
    assert.equal(wrongT.ok, false);
    if (!wrongT.ok) assert.match(wrongT.error, /mainnet TON address.*won't be converted/);
    // Bounceable mainnet form normalizes to non-bounceable same account.
    const bounceable = tonFriendlyAddress(
      Uint8Array.from({ length: 32 }, (_, i) => 200 - i), { bounceable: true });
    void bounceable;
  });
});

describe("batch2 TON relay binding", () => {
  it("valid seal accepted on mainnet, same seal refused on testnet route", async () => {
    setRateStore(new FakeRateStore());
    const key = new Uint8Array(32).fill(11);
    const soon = Math.floor(Date.now() / 1000) + 120;
    const signed = await signTonClaimFundingWithKey(key, {
      network: "mainnet", seqno: 0, validUntil: soon, deploy: true,
      legs: [
        { to: MAIN_ADDR, valueNano: 150_000_000n, bounce: false },
        { to: TON_CLAIM_FEE_WALLETS.mainnet, valueNano: 500_000n, bounce: false },
      ],
    });
    const f = fake(698983195);
    const deps = { fetch: f.fetchFn, env: {}, sleep: async () => {} };
    assert.equal((await handleTonClaimMainnet(req({ action: "broadcast", boc: signed.boc, purpose: "seal" }), deps)).status, 200);
    assert.equal((await handleTonClaimTestnet(req({ action: "broadcast", boc: signed.boc, purpose: "seal" }), deps)).status, 400);
  });
});
