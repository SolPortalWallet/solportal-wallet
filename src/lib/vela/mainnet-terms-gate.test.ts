// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Terms bump: the shared unlock and the key session both fail closed, on every internal door. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAINNET_TERMS_KEY } from "@/lib/vela/mainnet-core";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
(globalThis as { window?: unknown }).window = { location: { hostname: "app.solportalwallet.com" }, setInterval: () => 0 };
(globalThis as { document?: unknown }).document = { addEventListener: () => {}, visibilityState: "visible" };
const m = await import("@/lib/vela/mainnet");
const secret = { kind: "mnemonic", phrase: "abandon ".repeat(11) + "about" } as const;
const PASSWORD = "correct horse battery staple 42";
const TERMS = /accept the current Terms of Service first/;

test("old, missing and corrupt acks refuse password, passkey, Telegram, recovery, reveal and signing", async () => {
  await assert.rejects(m.createFirstWallet(secret, PASSWORD), TERMS, "missing ack cannot create");
  m.setAcked();
  await m.createFirstWallet(secret, PASSWORD);
  m.lock();
  for (const ack of [JSON.stringify({ terms: "2026-12-01" }), null, "{corrupt", JSON.stringify({ terms: true }), JSON.stringify({ terms: 20261216 })]) {
    if (ack === null) mem.delete(MAINNET_TERMS_KEY);
    else mem.set(MAINNET_TERMS_KEY, ack);
    assert.equal(m.hasAcked(), false);
    await assert.rejects(m.unlockWithPassword(PASSWORD), TERMS);
    assert.equal(m.getSession(), null);
  }
  let authCalls = 0;
  const auth = {
    rpId: () => "solportal.test",
    create: async () => { authCalls++; throw new Error("must not prompt"); },
    get: async () => { authCalls++; throw new Error("must not prompt"); },
  };
  await assert.rejects(m.unlockWithFaceIdNow(auth), TERMS);
  await assert.rejects(m.recoverWithFaceIdNow(secret, "phrase", PASSWORD, auth), TERMS);
  assert.equal(authCalls, 0, "no passkey prompt before Terms");
  await assert.rejects(m.unlockWithTelegramFaceIdNow(), TERMS);
  await assert.rejects(m.migrateActiveWallet(PASSWORD), TERMS);
  await assert.rejects(m.addMainnetWallet("Other", secret, PASSWORD), TERMS);
  await assert.rejects(m.changeAppPassword(PASSWORD, "another strong password 42"), TERMS);
  await assert.rejects(m.recoverWithSecret(secret, "phrase", PASSWORD, ""), TERMS);
  await assert.rejects(m.revealActiveSecret(PASSWORD), TERMS);

  m.setAcked();
  assert.equal((await m.unlockWithPassword(PASSWORD)).kind, "unlocked", "accepted current unlocks once, no loop");
  assert.ok(m.getSession());
  mem.set(MAINNET_TERMS_KEY, JSON.stringify({ terms: "2026-12-01" }));
  assert.equal(m.getSession(), null, "an already-unlocked session locks when the ack is stale");
  assert.equal(m.securityState().appUnlocked, false);
  assert.throws(() => m.signVersionedOnly({} as Parameters<typeof m.signVersionedOnly>[0], () => {}), /Wallet locked/);
  await assert.rejects(m.signTonTransfer({} as Parameters<typeof m.signTonTransfer>[0]), /Unlock your wallet first/);
  m.setAcked();
  assert.equal((await m.unlockWithPassword(PASSWORD)).kind, "unlocked");
  m.lock();
});

test("every web unlock surface uses the gated shared unlock; decline and devnet stay free", () => {
  const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  const ui = read("src/components/vela/mainnet-ui.tsx");
  assert.ok(ui.indexOf("if (!info.acked)") < ui.indexOf("const stage:"), "gate before password, Face ID, Telegram setup and recovery");
  assert.match(ui, /18 or older \(SolPortal is 18\+ only, with no parent-or-guardian exception\)/);
  assert.match(ui, /Mainnet stays locked/);
  assert.match(ui, /Read-only tools and practice still work/);
  assert.match(ui, /Review Terms/);
  for (const p of [
    "src/components/vela/mainnet-page.tsx", "src/components/vela/swap-view.tsx", "src/components/vela/mainnet-bridge.tsx",
    "src/components/vela/mainnet-incinerator.tsx", "src/components/vela/mainnet-more.tsx", "src/components/vela/claim-links-page.tsx",
    "src/components/vela/ton-home.tsx", "src/components/vela/ton-send-screen.tsx", "src/components/vela/ton-connect-host.tsx",
  ]) assert.match(read(p), /<MainnetUnlock/, p);
  assert.match(read("src/components/vela/claim-links-page.tsx"), /needsUnlock = mainnetOn && network === "mainnet"/, "devnet claim links are not trapped");
  const core = read("src/lib/vela/mainnet.ts");
  for (const fn of ["unlockWithPassword", "unlockWithFaceIdNow", "unlockWithTelegramFaceIdNow", "migrateActiveWallet", "createFirstWallet", "addMainnetWallet", "changeAppPassword", "recoverWithSecret", "revealActiveSecret"]) {
    const at = core.indexOf(`function ${fn}`);
    assert.ok(at >= 0 && core.slice(at, at + 500).includes("assertCurrentTerms()"), fn);
  }
});
