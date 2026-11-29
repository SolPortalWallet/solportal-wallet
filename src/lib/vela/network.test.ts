import { test } from "node:test";
import assert from "node:assert/strict";
import { migratePreference, parsePreference, resolveNetwork } from "@/lib/vela/network";

test("no mainnet wallet: always sandbox, whatever the preference", () => {
  assert.equal(resolveNetwork({ vaultExists: false, preference: null }), "sandbox");
  assert.equal(resolveNetwork({ vaultExists: false, preference: "mainnet" }), "sandbox");
});

test("mainnet wallet present: mainnet by default, sandbox only when picked", () => {
  assert.equal(resolveNetwork({ vaultExists: true, preference: null }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "mainnet" }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "sandbox" }), "sandbox");
});

test("preference parsing ignores junk", () => {
  assert.equal(parsePreference("mainnet"), "mainnet");
  assert.equal(parsePreference("sandbox"), "sandbox");
  assert.equal(parsePreference("devnet"), null);
  assert.equal(parsePreference(null), null);
});

test("one-time reset drops a stale sandbox pick, keeps everything else", () => {
  assert.deepEqual(migratePreference({ preference: "sandbox", resetDone: false }), { preference: null, clear: true });
  assert.deepEqual(migratePreference({ preference: "mainnet", resetDone: false }), { preference: "mainnet", clear: false });
  assert.deepEqual(migratePreference({ preference: null, resetDone: false }), { preference: null, clear: false });
  // After the reset ran once, a new sandbox pick sticks.
  assert.deepEqual(migratePreference({ preference: "sandbox", resetDone: true }), { preference: "sandbox", clear: false });
});
