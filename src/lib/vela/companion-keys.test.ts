// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attachCompanion, companionAddresses, companionFor, hasCompanion, openCompanionPhrase, removeCompanion, COMPANION_KEY } from "./companion-keys.ts";
import { newMasterKey } from "./mainnet-keyring.ts";
import type { KeyValueStore } from "./mainnet-wallets.ts";

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ADDR = "11111111111111111111111111111111";
function store(): KeyValueStore & { map: Map<string,string> } {
  const map = new Map<string,string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k,v) => { map.set(k,v); }, removeItem: (k) => { map.delete(k); } };
}

test("companion: backup gate, seal/open, addresses, no overwrite", async () => {
  const s = store(); const mk = newMasterKey();
  await assert.rejects(() => attachCompanion(mk, s, ADDR, PHRASE, false), /Back up/);
  assert.equal(hasCompanion(s, ADDR), false);
  const a = await attachCompanion(mk, s, ADDR, PHRASE, true);
  assert.match(a.evm, /^0x[0-9a-fA-F]{40}$/); assert.match(a.btc, /^bc1q/); assert.match(a.ton, /^UQ/);
  assert.equal(await openCompanionPhrase(mk, s, ADDR), PHRASE);
  assert.deepEqual(await companionAddresses(mk, s, ADDR), a);
  await assert.rejects(() => attachCompanion(mk, s, ADDR, PHRASE, true), /already has/);
  assert.ok(!s.map.get(COMPANION_KEY)!.includes("abandon"), "phrase never stored plain");
});

test("companion: AAD swap and wrong master key fail closed; orphan re-attach works", async () => {
  const s = store(); const mk = newMasterKey();
  await attachCompanion(mk, s, ADDR, PHRASE, true);
  await assert.rejects(() => openCompanionPhrase(newMasterKey(), s, ADDR), /couldn't be opened/);
  // AAD: entry copied to another address must not open
  const list = JSON.parse(s.map.get(COMPANION_KEY)!); list[0].address = "22222222222222222222222222222222";
  s.map.set(COMPANION_KEY, JSON.stringify(list));
  await assert.rejects(() => openCompanionPhrase(mk, s, list[0].address), /couldn't be opened/);
  // orphaned by recovery (new MK): re-attach backed-up phrase replaces it
  const mk2 = newMasterKey();
  const a = await attachCompanion(mk2, s, list[0].address, PHRASE, true);
  assert.match(a.evm, /^0x/);
});

test("companion: invalid phrase refused, unknown entries preserved, remove works", async () => {
  const s = store(); const mk = newMasterKey();
  s.map.set(COMPANION_KEY, JSON.stringify([{ v: 99, address: "future" }, "junk"]));
  await assert.rejects(() => attachCompanion(mk, s, ADDR, "not a phrase", true));
  await attachCompanion(mk, s, ADDR, PHRASE, true);
  const list = JSON.parse(s.map.get(COMPANION_KEY)!);
  assert.equal(list.length, 3);
  removeCompanion(s, ADDR);
  assert.equal(companionFor(s, ADDR), null);
  assert.equal(JSON.parse(s.map.get(COMPANION_KEY)!).length, 2);
});
