// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buyMode, buyPartner, isMoonPayTestKey, isTransakStagingUrl } from "@/lib/vela/buy";

test("mainnet never opens a partner, whatever is configured", () => {
  assert.equal(buyMode("mainnet", "pk_test_abc", true), "coming-soon");
  assert.equal(buyMode("mainnet", "pk_live_abc"), "coming-soon");
  assert.equal(buyMode("mainnet", ""), "coming-soon");
});

test("devnet prefers Transak staging when the server has it", () => {
  assert.equal(buyMode("sandbox", "pk_test_abc", true), "transak-test");
  assert.equal(buyMode("sandbox", "", true), "transak-test");
  assert.equal(buyPartner("transak-test"), "Transak");
});

test("devnet falls back to MoonPay test mode only with a pk_test_ key", () => {
  assert.equal(buyMode("sandbox", "pk_test_abc"), "moonpay-test");
  assert.equal(buyMode("sandbox", " pk_test_abc "), "moonpay-test");
  assert.equal(buyMode("sandbox", "pk_live_abc"), "preview");
  assert.equal(buyMode("sandbox", ""), "preview");
  assert.equal(buyMode("sandbox", undefined), "preview");
  assert.equal(buyPartner("moonpay-test"), "MoonPay");
});

test("isMoonPayTestKey", () => {
  assert.equal(isMoonPayTestKey("pk_test_x"), true);
  assert.equal(isMoonPayTestKey("pk_live_x"), false);
  assert.equal(isMoonPayTestKey(null), false);
});

test("isTransakStagingUrl only accepts the staging widget", () => {
  assert.equal(isTransakStagingUrl("https://global-stg.transak.com?apiKey=a&sessionId=b"), true);
  assert.equal(isTransakStagingUrl("https://global.transak.com?apiKey=a"), false);
  assert.equal(isTransakStagingUrl("http://global-stg.transak.com"), false);
  assert.equal(isTransakStagingUrl("https://global-stg.transak.com.evil.io"), false);
  assert.equal(isTransakStagingUrl(null), false);
});
