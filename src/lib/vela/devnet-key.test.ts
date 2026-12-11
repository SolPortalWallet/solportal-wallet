// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKeypair, discardKeypair, loadKeypair, resetKeypair } from "./devnet.ts";

/**
 * Manus audit 2026-12-11 H-01: the devnet key is memory-only. Nothing secret
 * reaches localStorage, the old plaintext record is deleted unread, and a
 * copied storage snapshot cannot bring a wallet back.
 */
const backing = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => void backing.set(k, v),
  removeItem: (k: string) => void backing.delete(k),
};

const LEGACY = "solportal-devnet-key-v1";

test("creating a devnet wallet writes no secret bytes or 64-number array to storage", () => {
  backing.clear();
  const kp = createKeypair();
  const secret = Array.from(kp.secretKey);
  assert.equal(
    loadKeypair()?.publicKey.toBase58(),
    kp.publicKey.toBase58(),
    "same wallet for this page load",
  );
  for (const value of backing.values()) {
    assert.ok(!value.includes(JSON.stringify(secret)), "no secret byte array in storage");
    assert.ok(!/\[(\d{1,3},){63}\d{1,3}\]/.test(value), "no 64-number JSON array in storage");
    assert.ok(
      !value.includes(Buffer.from(kp.secretKey).toString("base64")),
      "no base64 secret in storage",
    );
  }
  assert.equal(backing.has(LEGACY), false);
  discardKeypair();
});

test("a copied storage record is useless: after discard there is no wallet to load", () => {
  backing.clear();
  createKeypair();
  const copied = new Map(backing);
  discardKeypair();
  backing.clear();
  for (const [k, v] of copied) backing.set(k, v);
  assert.equal(loadKeypair(), null, "storage alone never restores a devnet key");
});

test("an old plaintext record is deleted unread on load and on create, never restored", () => {
  const plain = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));
  backing.set(LEGACY, plain);
  assert.equal(loadKeypair(), null, "legacy plaintext key is not loaded");
  assert.equal(backing.has(LEGACY), false, "and no plain copy is left behind");
  backing.set(LEGACY, plain);
  createKeypair();
  assert.equal(backing.has(LEGACY), false);
  resetKeypair();
  assert.equal(loadKeypair(), null);
});
