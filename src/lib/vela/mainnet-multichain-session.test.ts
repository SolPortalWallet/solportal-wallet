// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { newMasterKey, sealSecret, sealedMultichainAddresses } from "@/lib/vela/mainnet-keyring";

const mem = new Map<string, string>();
const store = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
(globalThis as { localStorage?: unknown }).localStorage = store;
const m = await import("@/lib/vela/mainnet");

/** Standard public BIP39 test vector only. */
const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const WANT = { evm: "0x9858EfFD232B4033E47d90003D41EC34EcaEda94", btc: "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", btcChange: "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el", ton: "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY" };

test("sealed phrase wallet -> public addresses only; private-key wallet -> null", async () => {
  const mk = newMasterKey();
  assert.deepEqual(await sealedMultichainAddresses(mk, await sealSecret(mk, { kind: "mnemonic", phrase: ABANDON })), WANT);
  const kp = Keypair.generate(); // throwaway, never funded
  assert.equal(await sealedMultichainAddresses(mk, await sealSecret(mk, { kind: "secretKey", secretKey: base58Encode(kp.secretKey) })), null);
  await assert.rejects(sealedMultichainAddresses(newMasterKey(), await sealSecret(mk, { kind: "mnemonic", phrase: ABANDON })), /couldn't be opened/);
});

test("session: derived lazily after unlock, kept in memory only, gone on lock", async () => {
  assert.deepEqual(await m.getMultichainAddresses(), { kind: "locked" });
  m.setAcked();
  const before = new Map(mem);
  await m.createFirstWallet({ kind: "mnemonic", phrase: ABANDON }, "correct horse battery staple 42");
  const writes = [...mem.entries()].filter(([k, v]) => before.get(k) !== v);
  const r = await m.getMultichainAddresses();
  assert.deepEqual(r, { kind: "ok", addresses: WANT });
  for (const [k] of [...mem.entries()]) {
    const v = mem.get(k)!;
    for (const a of Object.values(WANT)) assert.ok(!v.includes(a), `${k} holds a derived address`);
    assert.ok(!v.includes("abandon"), `${k} holds the phrase in plain text`);
  }
  assert.ok(writes.length > 0);
  m.lock();
  assert.deepEqual(await m.getMultichainAddresses(), { kind: "locked" });
});
