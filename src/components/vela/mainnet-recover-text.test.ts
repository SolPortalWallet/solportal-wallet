// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WRONG_PASSWORD_ADD_TEXT, recoverStep1Text } from "@/components/vela/mainnet-recover-text";

const ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

test("wrong password on Add mainnet wallet points at Forgot password", () => {
  assert.equal(WRONG_PASSWORD_ADD_TEXT, "Wrong SolPortal password. Forgot it? Tap Forgot password.");
});

test("step 1 names the current wallet with nickname and short address", () => {
  const text = recoverStep1Text("Main", ADDR);
  assert.match(text, /current wallet, Main \(7xKX…gAsU\)/);
  assert.match(text, /never sent anywhere/);
  assert.doesNotMatch(text, /adding/);
  assert.ok(!text.includes(ADDR), "full address is not shown, only the short one");
});

test("from Add mainnet wallet, step 1 says it is not the wallet being added", () => {
  const text = recoverStep1Text("Savings", ADDR, "add");
  assert.match(text, /current wallet, Savings \(7xKX…gAsU\)/);
  assert.match(text, /Not the wallet you're adding\./);
});
