// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RECOVER_UNAVAILABLE_TEXT, WRONG_PASSWORD_ADD_TEXT, recoverDoneText, recoverStep1Text } from "@/components/vela/mainnet-recover-text";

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

const NOTE = "Password reset. All your wallets and Face ID stay as they were.";

test("done note names Save wallet on the import step", () => {
  assert.equal(recoverDoneText(NOTE, { passwordMode: "none", buttonLabel: "Save wallet" }), `${NOTE} Tap Save wallet to add this wallet.`);
});

test("done note names Create wallet on the new-phrase step", () => {
  const text = recoverDoneText(NOTE, { passwordMode: "none", buttonLabel: "Create wallet" });
  assert.equal(text, `${NOTE} Tap Create wallet to add this wallet.`);
  assert.doesNotMatch(text, /Save wallet/);
});

test("done note asks for the new password while SolPortal is still locked", () => {
  assert.equal(
    recoverDoneText(NOTE, { passwordMode: "existing", buttonLabel: "Save wallet" }),
    `${NOTE} Enter your new SolPortal password to add this wallet.`,
  );
});

test("done note shows only the reset message when the pending import is a duplicate", () => {
  for (const passwordMode of ["none", "existing"] as const) {
    const text = recoverDoneText(NOTE, { passwordMode, buttonLabel: "Save wallet", duplicate: true });
    assert.equal(text, NOTE);
    assert.doesNotMatch(text, /Tap|Enter your new/);
  }
});

test("no-wallet fallback says what happened and where to go", () => {
  assert.match(RECOVER_UNAVAILABLE_TEXT, /no wallet open/);
  assert.match(RECOVER_UNAVAILABLE_TEXT, /Go back/);
});
