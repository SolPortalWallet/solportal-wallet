import { test } from "node:test";
import assert from "node:assert/strict";
import { buyMode, isMoonPayTestKey, BUY_PARTNER } from "@/lib/vela/buy";

test("Buy partner is MoonPay only", () => {
  assert.equal(BUY_PARTNER, "MoonPay");
});

test("mainnet never opens MoonPay, whatever the key", () => {
  assert.equal(buyMode("mainnet", "pk_test_abc"), "coming-soon");
  assert.equal(buyMode("mainnet", "pk_live_abc"), "coming-soon");
  assert.equal(buyMode("mainnet", ""), "coming-soon");
});

test("devnet uses MoonPay test mode only with a pk_test_ key", () => {
  assert.equal(buyMode("sandbox", "pk_test_abc"), "moonpay-test");
  assert.equal(buyMode("sandbox", " pk_test_abc "), "moonpay-test");
  assert.equal(buyMode("sandbox", "pk_live_abc"), "preview");
  assert.equal(buyMode("sandbox", ""), "preview");
  assert.equal(buyMode("sandbox", undefined), "preview");
});

test("isMoonPayTestKey", () => {
  assert.equal(isMoonPayTestKey("pk_test_x"), true);
  assert.equal(isMoonPayTestKey("pk_live_x"), false);
  assert.equal(isMoonPayTestKey(null), false);
});
