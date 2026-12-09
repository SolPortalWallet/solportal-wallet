// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { WALLET_REF_KEY, captureWalletRef, isWalletRefCode, readWalletRef, referralFeeShareEnabled, referralLink, referralShareOnX, walletRefCode } from "./wallet-ref.ts";
import { PARTNER_REF_KEY, capturePartnerRef, refFromLocation } from "./partner-ref.ts";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
}

afterEach(() => {
  delete process.env.VITE_REFERRAL_FEE_SHARE;
});

test("referral code is short, deterministic and derived from the public address", async () => {
  const a = Keypair.generate().publicKey.toBase58();
  const b = Keypair.generate().publicKey.toBase58();
  const ca = await walletRefCode(a);
  assert.ok(isWalletRefCode(ca), ca);
  assert.equal(ca.length, 13);
  assert.equal(await walletRefCode(a), ca);
  assert.notEqual(await walletRefCode(b), ca);
  assert.equal(referralLink(ca), `https://app.solportalwallet.com/?ref=${ca}`);
  await assert.rejects(walletRefCode("not-an-address"));
});

test("first open stores the code locally; later links don't overwrite it", () => {
  const store = memStore();
  assert.equal(captureWalletRef("?ref=sp-abcdefghij", store, 5), "sp-abcdefghij");
  assert.deepEqual(readWalletRef(store), { code: "sp-abcdefghij", at: 5 });
  assert.equal(captureWalletRef("?ref=sp-zzzzzzzzzz", store), "sp-abcdefghij");
  assert.equal(captureWalletRef("?ref=partner1", memStore()), null);
  assert.equal(captureWalletRef("", memStore()), null);
});

test("wallet codes never take the partner ref slot", () => {
  const store = memStore();
  assert.equal(refFromLocation({ search: "?ref=sp-abcdefghij", hash: "" }), null);
  assert.equal(capturePartnerRef({ search: "?ref=sp-abcdefghij", hash: "" }, store), null);
  assert.equal(store.map.has(PARTNER_REF_KEY), false);
  assert.equal(capturePartnerRef({ search: "?ref=partner1", hash: "" }, store), "partner1");
  assert.equal(store.map.has(WALLET_REF_KEY), false);
});

test("share text follows the copy rules", () => {
  const text = new URL(referralShareOnX("https://app.solportalwallet.com/?ref=sp-abcdefghij")).searchParams.get("text") ?? "";
  assert.ok(!/free sol|earn|only|first|audited|open source|ai-driven/i.test(text));
});

test("referral fee share is off by default", () => {
  assert.equal(referralFeeShareEnabled(), false);
  process.env.VITE_REFERRAL_FEE_SHARE = "true";
  assert.equal(referralFeeShareEnabled(), true);
});
