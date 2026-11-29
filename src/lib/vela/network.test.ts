import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePreference, resolveNetwork } from "@/lib/vela/network";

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
