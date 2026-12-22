// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { demoLinkPlan, isDemoLink, withoutDemoParam } from "@/lib/vela/demo-link";
import { practiceModeOn, resolveNetwork, showNetworkPill } from "@/lib/vela/network";

test("demo link: only the exact single demo=1 counts", () => {
  assert.equal(isDemoLink("?demo=1"), true);
  assert.equal(isDemoLink("?demo=1&network=mainnet"), true, "other params do not widen or block it");
  for (const search of [
    "",
    "?",
    "?demo=",
    "?demo=0",
    "?demo=true",
    "?demo=yes",
    "?demo=01",
    "?demo=1 ",
    "?demo= 1",
    "?demo=+1",
    "?DEMO=1",
    "?Demo=1",
    "?demo=1&demo=1",
    "?demo=1&demo=0",
    "?demo=0&demo=1",
    "?network=sandbox",
    "?practice=1",
    "?demo=1x",
    "?xdemo=1",
  ]) {
    assert.equal(isDemoLink(search), false, search);
  }
});

test("demo link: consumed once — stripping demo keeps every other param and the return path sticks", () => {
  assert.equal(withoutDemoParam("?demo=1"), "");
  assert.equal(withoutDemoParam("?demo=1&ref=abc"), "?ref=abc");
  assert.equal(withoutDemoParam("?ref=abc&demo=1&x=2"), "?ref=abc&x=2");
  assert.equal(withoutDemoParam("?ref=abc"), "?ref=abc");
  assert.equal(withoutDemoParam(""), "");
  // After consumption a reload no longer re-enters Practice, so pill/settings return to Mainnet holds.
  assert.equal(isDemoLink(withoutDemoParam("?demo=1")), false);
});

test("demo link plan: waits for hydration, never fires in Telegram, clears only the watch pick", () => {
  const base = { search: "?demo=1", telegram: false, hydrated: true, watching: false };
  assert.deepEqual(demoLinkPlan(base), { kind: "enter", clearWatch: false });
  assert.deepEqual(demoLinkPlan({ ...base, watching: true }), { kind: "enter", clearWatch: true });
  assert.deepEqual(demoLinkPlan({ ...base, hydrated: false }), { kind: "wait" }, "rehydrate must not restore a watched address over the demo");
  assert.deepEqual(demoLinkPlan({ ...base, telegram: true }), { kind: "ignore" }, "Telegram has no Practice mode");
  assert.deepEqual(demoLinkPlan({ ...base, search: "?demo=0" }), { kind: "ignore" });
  assert.deepEqual(demoLinkPlan({ ...base, search: "" }), { kind: "ignore" });
});

test("demo entry lands in existing Practice mode and the Mainnet pill is the way back", () => {
  // The link only writes the existing sandbox preference; these are the rules that preference feeds.
  const network = resolveNetwork({ vaultExists: true, preference: "sandbox" });
  assert.equal(network, "sandbox", "existing Mainnet Wallet device opens Practice, vault untouched");
  assert.equal(practiceModeOn({ vaultExists: true, network }), true);
  assert.equal(showNetworkPill({ vaultExists: true, network }), true, "pill offers Mainnet return on Home");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "mainnet" }), "mainnet", "pill return resolves back");
  assert.equal(resolveNetwork({ vaultExists: false, preference: "sandbox" }), "sandbox", "stranger is sandbox-only");
  assert.equal(resolveNetwork({ vaultExists: true, preference: "sandbox", telegram: true }), "mainnet", "Telegram never enters Practice");
});

test("wiring: app consumes the link once, onboarding opens the Practice step, nothing signer-shaped is touched", () => {
  const app = readFileSync(new URL("../../components/vela/app.tsx", import.meta.url), "utf8");
  const onboarding = readFileSync(new URL("../../components/vela/onboarding.tsx", import.meta.url), "utf8");
  assert.match(app, /demoLinkPlan\(/);
  assert.match(app, /writePreference\("sandbox"\)/);
  assert.match(app, /withoutDemoParam\(window\.location\.search\)/);
  assert.match(app, /<Onboarding demo=\{demoIntent\} \/>/);
  assert.doesNotMatch(app, /writePreference\("mainnet"\)/, "demo entry never rewrites the device back to mainnet");
  assert.match(onboarding, /demo && step === "intro"/);
  assert.match(onboarding, /setStep\("playground"\)/);
});
