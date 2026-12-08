// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const memory = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => (memory.has(key) ? memory.get(key)! : null),
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
};
Object.defineProperty(globalThis, "localStorage", { value: localStorageStub, configurable: true });

const seal = await import("./sandbox-phrase-seal.ts");
const { useVela, restoreSealedPhrases } = await import("./store.ts");

const PHRASE = "amber anchor apple arch armor atlas atom august basin beach birch blade".split(" ");
const OTHER = "cedar chalk cipher cliff cloud cobalt coral crane creek crown delta dune".split(" ");
const STORE_KEY = "vela-sandbox-v1";

/** Node has no IndexedDB: tests hand the module a real non-extractable WebCrypto key. */
async function useTestKey(): Promise<CryptoKey> {
  const key = await seal.newPhraseKey();
  seal.setPhraseKeyProvider(async () => key);
  return key;
}

/** Simulates a page reload: forget the in-memory wallet, then load what storage holds. */
async function reload(): Promise<void> {
  await seal.flushPhraseWrites();
  const saved = memory.get(STORE_KEY);
  useVela.setState({ wallet: null, accounts: [] }); // this also saves; put the real save back
  await seal.flushPhraseWrites();
  if (saved !== undefined) memory.set(STORE_KEY, saved);
  await useVela.persist.rehydrate();
}

function raw(): string {
  return memory.get(STORE_KEY) ?? "";
}

afterEach(async () => {
  await seal.flushPhraseWrites();
  useVela.getState().resetWallet();
  useVela.setState({ toast: null, sheet: null });
  await seal.flushPhraseWrites();
  memory.clear();
  seal.setPhraseKeyProvider(null);
});

describe("sealPhrase / openPhrase", () => {
  it("round-trips, and the device key is not extractable", async () => {
    const key = await seal.newPhraseKey();
    assert.equal(key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey("raw", key));
    const blob = await seal.sealPhrase(PHRASE, "Addr1", key);
    assert.equal(blob.v, 1);
    assert.ok(!JSON.stringify(blob).includes("amber"));
    assert.deepEqual(await seal.openPhrase(blob, "Addr1", key), PHRASE);
  });

  it("refuses another wallet's address, another key, a tampered blob or junk", async () => {
    const key = await seal.newPhraseKey();
    const blob = await seal.sealPhrase(PHRASE, "Addr1", key);
    assert.equal(await seal.openPhrase(blob, "Addr2", key), null, "bound to the address");
    assert.equal(
      await seal.openPhrase(blob, "Addr1", await seal.newPhraseKey()),
      null,
      "bound to this browser's key",
    );
    const ct = atob(blob.ct);
    const flipped = btoa(String.fromCharCode(ct.charCodeAt(0) ^ 1) + ct.slice(1));
    assert.equal(
      await seal.openPhrase({ ...blob, ct: flipped }, "Addr1", key),
      null,
      "AES-GCM tag check",
    );
    assert.equal(await seal.openPhrase({ v: 2, iv: "", ct: "" }, "Addr1", key), null);
    assert.equal(await seal.openPhrase(null, "Addr1", key), null);
  });

  it("uses a fresh IV per seal", async () => {
    const key = await seal.newPhraseKey();
    const a = await seal.sealPhrase(PHRASE, "Addr1", key);
    const b = await seal.sealPhrase(PHRASE, "Addr1", key);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.ct, b.ct);
  });
});

describe("sandbox store persistence (audit L4)", () => {
  it("never writes the phrase to localStorage in plain text", async () => {
    await useTestKey();
    await useVela.getState().createWallet("seed", PHRASE, "Main");
    await seal.flushPhraseWrites();
    const saved = raw();
    assert.ok(saved.length > 0, "the wallet was saved");
    for (const word of new Set(PHRASE))
      assert.ok(!saved.includes(`"${word}"`), `${word} not stored in plain text`);
    const state = JSON.parse(saved).state;
    assert.equal(state.wallet.phrase, null);
    assert.ok(seal.isSealedPhrase(state.wallet.phraseSealed));
    assert.ok(
      seal.isSealedPhrase(state.accounts[0].wallet.phraseSealed),
      "the My-wallets copy is sealed too",
    );
    assert.deepEqual(
      useVela.getState().wallet?.phrase,
      PHRASE,
      "the running app keeps the words in memory",
    );
  });

  it("restores the phrase after a reload, keeping the sandbox UX", async () => {
    await useTestKey();
    await useVela.getState().createWallet("seed", PHRASE, "Main");
    await seal.flushPhraseWrites();
    const address = useVela.getState().wallet?.address;

    await reload();
    assert.equal(useVela.getState().wallet?.address, address, "hydration stays synchronous");
    await restoreSealedPhrases();
    assert.deepEqual(useVela.getState().wallet?.phrase, PHRASE);
    assert.deepEqual(useVela.getState().accounts[0]?.wallet?.phrase, PHRASE);

    // Later saves reuse the cached blob (no plain text, no re-encryption churn).
    const before = JSON.parse(raw()).state.wallet.phraseSealed;
    useVela.getState().setToast("hello");
    useVela.getState().claimDaily();
    await seal.flushPhraseWrites();
    assert.deepEqual(JSON.parse(raw()).state.wallet.phraseSealed, before);
    assert.ok(!raw().includes('"amber"'));
  });

  it("migrates an older save with a plain phrase on the next write", async () => {
    await useTestKey();
    await useVela.getState().createWallet("seed", PHRASE, "Main");
    await seal.flushPhraseWrites();
    const legacy = JSON.parse(raw());
    legacy.state.wallet.phrase = PHRASE;
    delete legacy.state.wallet.phraseSealed;
    legacy.state.accounts[0].wallet.phrase = PHRASE;
    delete legacy.state.accounts[0].wallet.phraseSealed;
    memory.set(STORE_KEY, JSON.stringify(legacy));
    assert.ok(raw().includes('"amber"'), "pre-L4 format");

    await reload();
    assert.deepEqual(useVela.getState().wallet?.phrase, PHRASE, "old saves still load");
    useVela.getState().claimDaily();
    useVela.setState({ recents: [] });
    await seal.flushPhraseWrites();
    assert.ok(!raw().includes('"amber"'), "re-saved sealed");
  });

  it("the newest state wins when writes overlap a seal", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const key = await seal.newPhraseKey();
    seal.setPhraseKeyProvider(async () => {
      await gate;
      return key;
    });
    await useVela.getState().createWallet("seed", PHRASE, "First");
    await useVela.getState().createWallet("seed", OTHER, "Second");
    release();
    await seal.flushPhraseWrites();
    const state = JSON.parse(raw()).state;
    assert.equal(state.wallet.address, useVela.getState().wallet?.address);
    assert.equal(state.accounts.length, 2);
    assert.ok(!raw().includes('"amber"') && !raw().includes('"cedar"'));
  });

  it("falls back to the old behaviour when no device key is available", async () => {
    seal.setPhraseKeyProvider(async () => null);
    await useVela.getState().createWallet("seed", PHRASE, "Main");
    await seal.flushPhraseWrites();
    assert.deepEqual(
      JSON.parse(raw()).state.wallet.phrase,
      PHRASE,
      "the sandbox keeps working without IndexedDB",
    );
  });

  it("a phrase sealed under a lost key stays sealed instead of breaking the wallet", async () => {
    await useTestKey();
    await useVela.getState().createWallet("seed", PHRASE, "Main");
    await seal.flushPhraseWrites();
    await useTestKey(); // e.g. site data partly cleared: a different key now
    await reload();
    await restoreSealedPhrases();
    const wallet = useVela.getState().wallet;
    assert.ok(wallet?.address, "the wallet still loads");
    assert.equal(wallet?.phrase, null);
    assert.ok(seal.isSealedPhrase(wallet?.phraseSealed), "kept for a later retry");
  });
});
