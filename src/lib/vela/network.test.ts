import { test } from "node:test";
import assert from "node:assert/strict";
import { isPlaygroundOnlyRoute, mainnetVaultPresent, migratePreference, needsPlaygroundWallet, parsePreference, resolveNetwork, showNetworkSwitch, showWalletApp, SANDBOX_UI_ENABLED } from "@/lib/vela/network";

test("web app is mainnet-only by default: a leftover sandbox preference is ignored", () => {
  assert.equal(SANDBOX_UI_ENABLED, false);
  assert.equal(showNetworkSwitch(), false);
  assert.equal(resolveNetwork({ vaultExists: false, preference: null }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: false, preference: "sandbox" }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "sandbox" }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: null }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "mainnet" }), "mainnet");
});

test("playground rules still work when the sandbox UI flag is on", () => {
  assert.equal(resolveNetwork({ vaultExists: false, preference: null, sandboxUiEnabled: true }), "sandbox");
  assert.equal(resolveNetwork({ vaultExists: false, preference: "mainnet", sandboxUiEnabled: true }), "sandbox");
  assert.equal(resolveNetwork({ vaultExists: true, preference: null, sandboxUiEnabled: true }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "mainnet", sandboxUiEnabled: true }), "mainnet");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "sandbox", sandboxUiEnabled: true }), "sandbox");
  assert.equal(showNetworkSwitch(true), true);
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

test("app gate with sandbox UI off: only a watched address or mainnet vault opens the tabs", () => {
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: false }), false);
  assert.equal(showWalletApp({ sandboxWallet: true, watching: false, mainnetVault: false }), false);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: true, mainnetVault: false }), true);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: true }), true);
});

test("app gate with sandbox UI on: a playground wallet also opens the tabs", () => {
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: false, sandboxUiEnabled: true }), false);
  assert.equal(showWalletApp({ sandboxWallet: true, watching: false, mainnetVault: false, sandboxUiEnabled: true }), true);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: true, mainnetVault: false, sandboxUiEnabled: true }), true);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: true, sandboxUiEnabled: true }), true);
});

test("vault presence: hint until the mainnet module is ready, then the live list", () => {
  assert.equal(mainnetVaultPresent({ ready: false, vault: false, hint: true }), true);
  assert.equal(mainnetVaultPresent({ ready: false, vault: false, hint: false }), false);
  assert.equal(mainnetVaultPresent({ ready: true, vault: false, hint: true }), false);
  assert.equal(mainnetVaultPresent({ ready: true, vault: true, hint: false }), true);
});

test("playground screens need a playground wallet only on the sandbox side", () => {
  assert.equal(needsPlaygroundWallet({ network: "sandbox", sandboxWallet: false, watching: false }), true);
  assert.equal(needsPlaygroundWallet({ network: "sandbox", sandboxWallet: true, watching: false }), false);
  assert.equal(needsPlaygroundWallet({ network: "sandbox", sandboxWallet: false, watching: true }), false);
  assert.equal(needsPlaygroundWallet({ network: "mainnet", sandboxWallet: false, watching: false }), false);
});

test("playground-only More pages; Buy only off mainnet", () => {
  for (const route of ["stake", "activity", "sites", "security", "rewards", "revenue"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "mainnet"), true, route);
  }
  for (const route of ["root", "mainnet", "incinerator", "watch", "pro", "support", "blueprint", "devnet"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "mainnet"), false, route);
  }
  assert.equal(isPlaygroundOnlyRoute("buy", "mainnet"), false);
  assert.equal(isPlaygroundOnlyRoute("buy", "sandbox"), true);
  assert.equal(isPlaygroundOnlyRoute("collectibles", "mainnet"), false);
  assert.equal(isPlaygroundOnlyRoute("collectibles", "sandbox"), true);
});
