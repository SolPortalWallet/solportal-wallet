// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appGate,
  homeScreen,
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

test("Telegram network: a Mainnet Wallet is always on Mainnet, a stored sandbox pick cannot move it", () => {
  for (const preference of [null, "mainnet", "sandbox"] as const) {
    assert.equal(resolveNetwork({ vaultExists: true, preference, telegram: true }), "mainnet", String(preference));
  }
  // The pages that have both versions follow: Stake and Security are the Mainnet ones in Telegram,
  // even on a device that also has a Playground wallet and last picked the sandbox on the web.
  const network = resolveNetwork({ vaultExists: true, preference: "sandbox", telegram: true });
  for (const route of ["stake", "security"]) {
    assert.equal(moreRouteView(route, { network, hasPlayground: true, vaultExists: true }), "mainnet", route);
    assert.equal(moreRouteView(route, { network, hasPlayground: false, vaultExists: true }), "mainnet", route);
  }
  // Outside Telegram the same pick still means Practice mode and the Playground pages.
  const web = resolveNetwork({ vaultExists: true, preference: "sandbox", telegram: false });
  assert.equal(web, "sandbox");
  for (const route of ["stake", "security"]) {
    assert.equal(moreRouteView(route, { network: web, hasPlayground: true, vaultExists: true }), "open", route);
  }
});

test("app gate in Telegram: only a Mainnet Wallet opens the app, anything else is Telegram setup", () => {
  // No wallet at all, a Playground wallet only, a watched address only, or both of those.
  for (const input of [
    { sandboxWallet: false, watching: false },
    { sandboxWallet: true, watching: false },
    { sandboxWallet: false, watching: true },
    { sandboxWallet: true, watching: true },
  ]) {
    assert.equal(appGate({ telegram: true, ...input, mainnetVault: false }), "telegram-setup", JSON.stringify(input));
    assert.equal(appGate({ telegram: true, ...input, mainnetVault: true }), "app", JSON.stringify(input));
  }
});

test("app gate on the web is unchanged: anything to show opens the tabs, nothing sees onboarding", () => {
  assert.equal(appGate({ telegram: false, sandboxWallet: false, watching: false, mainnetVault: false }), "onboarding");
  assert.equal(appGate({ telegram: false, sandboxWallet: true, watching: false, mainnetVault: false }), "app");
  assert.equal(appGate({ telegram: false, sandboxWallet: false, watching: true, mainnetVault: false }), "app");
  assert.equal(appGate({ telegram: false, sandboxWallet: false, watching: false, mainnetVault: true }), "app");
  assert.equal(appGate({ telegram: false, sandboxWallet: true, watching: true, mainnetVault: true }), "app");
});

const home = (input: Partial<Parameters<typeof homeScreen>[0]> = {}) =>
  homeScreen({ telegram: false, mainnetAddress: false, watching: false, network: "sandbox", ready: true, vaultHint: false, sandboxWallet: false, ...input });

test("Home in Telegram: TON for a Mainnet Wallet, blank without one, never Playground or watched", () => {
  // No wallet, a Playground wallet only, a watched address only, or both: setup owns the screen,
  // so Home itself shows nothing rather than a Solana Playground or watched portfolio.
  assert.equal(home({ telegram: true }), "blank");
  assert.equal(home({ telegram: true, sandboxWallet: true }), "blank");
  assert.equal(home({ telegram: true, watching: true }), "blank");
  assert.equal(home({ telegram: true, sandboxWallet: true, watching: true }), "blank");
  assert.equal(home({ telegram: true, ready: false, vaultHint: true }), "blank", "still reading the vault");
  assert.equal(home({ telegram: true, mainnetAddress: true, network: "mainnet" }), "ton");
  // A watched address or Playground wallet left over from the web cannot take Home back.
  assert.equal(home({ telegram: true, mainnetAddress: true, network: "mainnet", watching: true, sandboxWallet: true }), "ton");
});

test("Home on the web keeps its order: watched, Mainnet, blank while loading, Playground prompt, Playground", () => {
  assert.equal(home({ watching: true, mainnetAddress: true, network: "mainnet", sandboxWallet: true }), "watch", "watched wins");
  assert.equal(home({ watching: true, ready: false, vaultHint: true }), "watch");
  assert.equal(home({ mainnetAddress: true, network: "mainnet", sandboxWallet: true }), "mainnet");
  assert.equal(home({ mainnetAddress: true, network: "mainnet", ready: false, vaultHint: true }), "mainnet");
  // No flashing sandbox balances while the Mainnet Wallet is still being read.
  assert.equal(home({ ready: false, vaultHint: true, sandboxWallet: true }), "blank");
  assert.equal(home({ ready: false, vaultHint: true }), "blank", "blank before the Playground prompt");
  assert.equal(home({ mainnetAddress: true }), "playground-empty", "sandbox picked, no Playground wallet");
  assert.equal(home({}), "playground-empty");
  assert.equal(home({ sandboxWallet: true }), "sandbox");
  assert.equal(home({ mainnetAddress: true, sandboxWallet: true }), "sandbox", "Practice mode");
  assert.equal(home({ ready: false, sandboxWallet: true }), "sandbox", "no vault hint, nothing to wait for");
});
