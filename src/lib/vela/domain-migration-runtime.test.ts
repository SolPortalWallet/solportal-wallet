// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Runtime: on the old address, new wallet/passkey creation refuses; the existing wallet still opens. */
import { test } from "node:test";
import assert from "node:assert/strict";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
const location = { hostname: "solportal-wallet.vercel.app" };
(globalThis as { window?: unknown }).window = { location, setInterval: () => 0 };
(globalThis as { document?: unknown }).document = { addEventListener: () => {}, visibilityState: "visible" };

const m = await import("@/lib/vela/mainnet");
const secret = { kind: "mnemonic", phrase: "abandon ".repeat(11) + "about" } as const;
const PASSWORD = "correct horse battery staple 42";

test("old address: a first wallet refuses and writes nothing", async () => {
  await assert.rejects(m.createFirstWallet(secret, PASSWORD), /old address/);
  assert.equal(mem.size, 0, "a refused creation writes no wallet or keyring");
});

test("old address: an existing wallet unlocks, but adding one and new Face ID refuse", async () => {
  location.hostname = "app.solportalwallet.com";
  m.setAcked();
  const wallet = await m.createFirstWallet(secret, PASSWORD);
  m.lock();
  location.hostname = "solportal-wallet.vercel.app";
  const opened = await m.unlockWithPassword(PASSWORD);
  assert.ok(opened, "the existing wallet still opens on the old address");
  assert.equal(m.readActiveWallet()?.address, wallet.address);
  const before = new Map(mem);
  await assert.rejects(m.addMainnetWallet("New", secret), /old address/);
  await assert.rejects(m.turnOnFaceId(), /old address/);
  assert.deepEqual(mem, before, "refused creation changed no storage");
});
