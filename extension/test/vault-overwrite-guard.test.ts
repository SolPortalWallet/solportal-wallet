// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Extension overwrite guard (2026-12-16): the real background worker, driven through its
 * own onMessage listener with an in-memory chrome.storage. ui:create / ui:import refuse
 * while a vault exists or storage cannot be read as empty; reset is password-free but
 * needs the exact typed confirmation. Throwaway wallets generated per run, no network.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { newMnemonic, secretKeyToBase58 } from "../src/shared/keys.ts";
import { RESET_CONFIRMATION, resetConfirmed, vaultOverwriteRefusal, vaultSlotState } from "../src/shared/vault-guard.ts";

type Store = Map<string, unknown>;
const localStore: Store = new Map();
const sessionStore: Store = new Map();

function storageArea(store: Store) {
  return {
    get: async (keys: string | string[] | null) => {
      if (keys === null) return Object.fromEntries(store);
      const out: Record<string, unknown> = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) if (store.has(key)) out[key] = store.get(key);
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) store.set(key, value);
    },
    remove: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    },
    clear: async () => store.clear(),
    setAccessLevel: async () => undefined,
  };
}

type Listener = (raw: unknown, sender: { url: string }, sendResponse: (r: unknown) => void) => boolean;
let onMessage: Listener | null = null;
const noopEvent = { addListener: () => undefined };
Object.defineProperty(globalThis, "chrome", {
  value: {
    storage: { local: storageArea(localStore), session: storageArea(sessionStore) },
    alarms: { create: () => undefined, onAlarm: noopEvent },
    runtime: {
      getURL: (p: string) => `chrome-extension://solportal-test/${p}`,
      onInstalled: noopEvent,
      onStartup: noopEvent,
      onMessage: { addListener: (fn: Listener) => (onMessage = fn) },
    },
    windows: { onRemoved: noopEvent, remove: async () => undefined },
    tabs: { onRemoved: noopEvent },
  },
  configurable: true,
});
await import("../src/background/index.ts");
assert.ok(onMessage, "background registered its message listener");

type Reply = { ok: boolean; result?: Record<string, unknown>; error?: string };
function ui(msg: Record<string, unknown>): Promise<Reply> {
  return new Promise((resolve) => {
    const kept = onMessage!(msg, { url: "chrome-extension://solportal-test/popup.html" }, (r) => resolve(r as Reply));
    assert.equal(kept, true, `listener kept the channel for ${String(msg.type)}`);
  });
}

const PW = "correct horse battery staple 7!";
const snapshot = () => structuredClone(Object.fromEntries(localStore));

describe("vault slot classification (pure)", () => {
  it("empty only when nothing was written; damaged, partial and unknown shapes fail closed", () => {
    assert.equal(vaultSlotState({}), "none");
    assert.equal(vaultOverwriteRefusal({}), null);
    for (const stored of [
      { vault: null },
      { vault: "" },
      { vault: 0 },
      { vault: {} },
      { vault: "junk" },
      { vault: [] },
      { vault: { v: 2, kdf: "PBKDF2-SHA256", iterations: 600_000, salt: "AAAAAAAAAAAAAAAAAAAAAA==", iv: "AAAAAAAAAAAAAAAA", ct: "AAAA" } },
      { vault: { v: 1, kdf: "PBKDF2-SHA256", iterations: 0, salt: "AAAAAAAAAAAAAAAAAAAAAA==", iv: "AAAAAAAAAAAAAAAA", ct: "AAAA" } },
      { vault: { v: 1, kdf: "PBKDF2-SHA256", iterations: 600_000, salt: "not base64!", iv: "AAAAAAAAAAAAAAAA", ct: "AAAA" } },
      { address: Keypair.generate().publicKey.toBase58() },
    ]) {
      assert.equal(vaultSlotState(stored), "unknown", JSON.stringify(stored));
      assert.match(vaultOverwriteRefusal(stored) ?? "", /won't overwrite/);
    }
  });

  it("reset confirmation is exact: no case folding, no trimming, no truthy stand-ins", () => {
    assert.equal(resetConfirmed(RESET_CONFIRMATION), true);
    for (const bad of ["remove", "Remove", " REMOVE", "REMOVE ", "REMOVE!", "", undefined, null, true, 1]) {
      assert.equal(resetConfirmed(bad), false, String(bad));
    }
  });
});

describe("background: create/import never overwrite, reset is typed and password-free", () => {
  it("no vault: create works; then create, phrase import and key import all refuse, storage untouched", async () => {
    localStore.clear();
    sessionStore.clear();
    const created = await ui({ type: "ui:create", phrase: newMnemonic(), password: PW });
    assert.equal(created.ok, true, created.error);
    const address = created.result?.address;
    assert.equal(typeof address, "string");
    const before = snapshot();

    for (const msg of [
      { type: "ui:create", phrase: newMnemonic(), password: PW },
      { type: "ui:import", phrase: newMnemonic(), password: PW },
      { type: "ui:import", privateKey: secretKeyToBase58(Keypair.generate()), password: PW },
    ]) {
      const reply = await ui(msg);
      assert.equal(reply.ok, false, msg.type);
      assert.match(reply.error ?? "", /already exists/);
      assert.deepEqual(snapshot(), before, "refused overwrite changed nothing");
    }
    const state = await ui({ type: "ui:state" });
    assert.deepEqual([state.result?.hasVault, state.result?.address], [true, address]);
  });

  it("wrong or missing reset confirmation changes nothing; exact REMOVE clears without a password", async () => {
    const before = snapshot();
    for (const confirmation of [undefined, "", "remove", " REMOVE", "REMOVE "]) {
      const reply = await ui({ type: "ui:reset", confirmation });
      assert.equal(reply.ok, false, String(confirmation));
      assert.deepEqual(snapshot(), before);
    }
    const done = await ui({ type: "ui:reset", confirmation: RESET_CONFIRMATION });
    assert.equal(done.ok, true, done.error);
    assert.deepEqual(snapshot(), {});
    assert.equal(sessionStore.size, 0, "session key wiped too");
  });

  it("no vault: phrase import and (after reset) key import still work", async () => {
    const imported = await ui({ type: "ui:import", phrase: newMnemonic(), password: PW });
    assert.equal(imported.ok, true, imported.error);
    await ui({ type: "ui:reset", confirmation: RESET_CONFIRMATION });
    const kp = Keypair.generate();
    const byKey = await ui({ type: "ui:import", privateKey: secretKeyToBase58(kp), password: PW });
    assert.deepEqual([byKey.ok, byKey.result?.address], [true, kp.publicKey.toBase58()]);
    await ui({ type: "ui:reset", confirmation: RESET_CONFIRMATION });
  });

  it("corrupt/unknown storage: create and import refuse, state still offers reset, reset recovers", async () => {
    for (const stored of [
      { vault: { v: 1, kdf: "PBKDF2-SHA256", iterations: 600_000, salt: "damaged!", iv: "AAAAAAAAAAAAAAAA", ct: "AAAA" }, address: Keypair.generate().publicKey.toBase58() },
      { vault: null },
      { address: Keypair.generate().publicKey.toBase58() },
    ]) {
      localStore.clear();
      sessionStore.clear();
      for (const [k, v] of Object.entries(stored)) localStore.set(k, v);
      const before = snapshot();
      for (const msg of [
        { type: "ui:create", phrase: newMnemonic(), password: PW },
        { type: "ui:import", phrase: newMnemonic(), password: PW },
      ]) {
        const reply = await ui(msg);
        assert.equal(reply.ok, false);
        assert.match(reply.error ?? "", /won't overwrite/);
        assert.deepEqual(snapshot(), before, "corrupt state was not overwritten");
      }
      const state = await ui({ type: "ui:state" });
      assert.equal(state.result?.hasVault, true, "popup shows reset, not a refused onboarding");
      const done = await ui({ type: "ui:reset", confirmation: RESET_CONFIRMATION });
      assert.equal(done.ok, true, "typed reset is the way out");
      assert.deepEqual(snapshot(), {});
    }
  });

  it("race: create and import started together — exactly one wallet survives, the other refuses", async () => {
    localStore.clear();
    sessionStore.clear();
    const [a, b] = await Promise.all([
      ui({ type: "ui:create", phrase: newMnemonic(), password: PW }),
      ui({ type: "ui:import", phrase: newMnemonic(), password: PW }),
    ]);
    const winners = [a, b].filter((r) => r.ok);
    assert.equal(winners.length, 1, JSON.stringify([a.ok, b.ok]));
    assert.match([a, b].find((r) => !r.ok)?.error ?? "", /already exists/);
    assert.equal(localStore.get("address"), winners[0]!.result?.address, "stored wallet is the winner's");
    await ui({ type: "ui:reset", confirmation: RESET_CONFIRMATION });
  });

  it("popup wiring (source guard): address shown, typed exact confirmation, cancel clears, no confirm()", () => {
    const popup = readFileSync(new URL("../src/ui/popup.tsx", import.meta.url), "utf8");
    assert.match(popup, /The wallet being removed:/);
    assert.match(popup, /<p className="mono">\{address\}<\/p>/, "full address, break-all mono");
    assert.match(popup, /disabled=\{resetBusy \|\| !resetConfirmed\(confirmation\)\}/);
    assert.match(popup, /setRemoving\(false\); setConfirmation\(""\)/, "cancel changes nothing and forgets the typing");
    assert.match(popup, /No password is needed/);
    assert.doesNotMatch(popup, /\bconfirm\(/);
    assert.match(popup, /api\(\{ type: "ui:reset", confirmation \}\)/);
  });
});
