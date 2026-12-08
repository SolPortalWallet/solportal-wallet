// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isMainnetRoute,
  isPlaygroundOnlyRoute,
  mainnetVaultPresent,
  migratePreference,
  moreRouteView,
  needsPlaygroundWallet,
  parsePreference,
  playgroundGate,
  practiceModeOn,
  resolveNetwork,
  showNetworkPill,
  showPracticeLink,
  showWalletApp,
} from "@/lib/vela/network";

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

test("app gate: any of playground wallet, watched address or mainnet vault opens the tabs", () => {
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: false }), false);
  assert.equal(showWalletApp({ sandboxWallet: true, watching: false, mainnetVault: false }), true);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: true, mainnetVault: false }), true);
  assert.equal(showWalletApp({ sandboxWallet: false, watching: false, mainnetVault: true }), true);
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

test("on mainnet only Daily rewards and Revenue stay Playground-only", () => {
  for (const route of ["rewards", "revenue"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "mainnet"), true, route);
  }
  for (const route of ["stake", "activity", "sites", "security", "buy", "collectibles", "root", "mainnet", "incinerator", "watch", "pro", "support", "blueprint", "devnet"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "mainnet"), false, route);
  }
});

test("on the Playground side every sandbox page still needs a Playground wallet", () => {
  for (const route of ["stake", "activity", "sites", "security", "rewards", "revenue", "buy", "collectibles"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "sandbox"), true, route);
  }
  for (const route of ["root", "mainnet", "incinerator", "watch", "support", "blueprint", "devnet"]) {
    assert.equal(isPlaygroundOnlyRoute(route, "sandbox"), false, route);
  }
});

test("Stake, Activity, Sites and Security have Mainnet versions", () => {
  for (const route of ["stake", "activity", "sites", "security"]) {
    assert.equal(isMainnetRoute(route, "mainnet"), true, route);
    assert.equal(isMainnetRoute(route, "sandbox"), false, route);
  }
  for (const route of ["rewards", "revenue", "buy", "collectibles", "root"]) {
    assert.equal(isMainnetRoute(route, "mainnet"), false, route);
  }
});

test("playground gate: create a wallet, offer Practice mode, or open", () => {
  // Mainnet-only device.
  assert.equal(playgroundGate("stake", { network: "mainnet", hasPlayground: false }), "open");
  assert.equal(playgroundGate("rewards", { network: "mainnet", hasPlayground: false }), "create-playground");
  // Device with both wallets on Mainnet: sandbox-only pages point to Practice mode, the sandbox wallet is untouched.
  assert.equal(playgroundGate("revenue", { network: "mainnet", hasPlayground: true }), "practice-mode");
  assert.equal(playgroundGate("activity", { network: "mainnet", hasPlayground: true }), "open");
  // Practice mode / Playground-only device: unchanged.
  assert.equal(playgroundGate("rewards", { network: "sandbox", hasPlayground: true }), "open");
  assert.equal(playgroundGate("stake", { network: "sandbox", hasPlayground: true }), "open");
  assert.equal(playgroundGate("stake", { network: "sandbox", hasPlayground: false }), "create-playground");
  assert.equal(playgroundGate("root", { network: "sandbox", hasPlayground: false }), "open");
});

test("practice mode: the network pill hides on Mainnet and shows only in Practice mode", () => {
  assert.equal(practiceModeOn({ vaultExists: true, network: "mainnet" }), false);
  assert.equal(practiceModeOn({ vaultExists: true, network: "sandbox" }), true);
  assert.equal(practiceModeOn({ vaultExists: false, network: "sandbox" }), false);
  assert.equal(showNetworkPill({ vaultExists: true, network: "mainnet" }), false);
  assert.equal(showNetworkPill({ vaultExists: true, network: "sandbox" }), true);
  // No Mainnet Wallet: the whole app is the Playground, no pill (as before).
  assert.equal(showNetworkPill({ vaultExists: false, network: "sandbox" }), false);
});

test("More routing: a Mainnet-only device always gets the Mainnet Recovery & security page", () => {
  // The reported bug: a stale "sandbox" pick (Practice link, cancelled "Create a Playground wallet")
  // on a device with no Playground wallet showed the "Playground only" prompt for Security.
  for (const network of ["mainnet", "sandbox"] as const) {
    for (const route of ["security", "stake", "activity", "sites"]) {
      assert.equal(moreRouteView(route, { network, hasPlayground: false, vaultExists: true }), "mainnet", `${route} on ${network}`);
    }
  }
  // The old gate alone still answers "create-playground" for that state; MoreView no longer uses it alone.
  assert.equal(playgroundGate("security", { network: "sandbox", hasPlayground: false }), "create-playground");
});

test("More routing: Practice mode with a Playground wallet still opens the Playground pages", () => {
  assert.equal(moreRouteView("security", { network: "sandbox", hasPlayground: true, vaultExists: true }), "open");
  assert.equal(moreRouteView("security", { network: "mainnet", hasPlayground: true, vaultExists: true }), "mainnet");
  assert.equal(moreRouteView("rewards", { network: "mainnet", hasPlayground: true, vaultExists: true }), "practice-mode");
  assert.equal(moreRouteView("rewards", { network: "mainnet", hasPlayground: false, vaultExists: true }), "create-playground");
  // No Mainnet Wallet: Playground-only device, unchanged.
  assert.equal(moreRouteView("security", { network: "sandbox", hasPlayground: true, vaultExists: false }), "open");
  assert.equal(moreRouteView("security", { network: "sandbox", hasPlayground: false, vaultExists: false }), "create-playground");
  assert.equal(moreRouteView("root", { network: "mainnet", hasPlayground: false, vaultExists: true }), "open");
});

test("Practice link only shows when there is a Playground wallet to land on", () => {
  assert.equal(showPracticeLink({ hasPlayground: false }), false);
  assert.equal(showPracticeLink({ hasPlayground: true }), true);
});
