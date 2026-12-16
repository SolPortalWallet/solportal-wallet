// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, checkPassword } from "@/lib/vela/mainnet-core";
import { createVaultRecord, parseImportAs } from "@/lib/vela/mainnet-vault";
import { PRIMARY_WALLET_ID } from "@/lib/vela/mainnet-wallets";
import {
  PASSWORD_UPGRADE_KEY,
  PASSWORD_UPGRADE_SNOOZE_KEY,
  clearPasswordUpgrade,
  notePasswordUnlock,
  passwordUpgradeDue,
  requestChangePassword,
  snoozePasswordUpgrade,
  takeChangePasswordRequest,
} from "@/lib/vela/password-upgrade";

function memStore() {
  const mem = new Map<string, string>();
  return {
    mem,
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
  };
}

test("notePasswordUnlock stores only a flag, never the password or its length", () => {
  const local = memStore();
  assert.equal(notePasswordUnlock(local, "first-pass"), true);
  assert.deepEqual([...local.mem.entries()], [[PASSWORD_UPGRADE_KEY, "1"]]);
  assert.equal(notePasswordUnlock(local, "summer-river-lamp-42"), false);
  assert.equal(local.mem.size, 0, "a strong password clears the flag");
});

test("the prompt is persistent: Later hides it for this session only", () => {
  const local = memStore();
  let session = memStore();
  notePasswordUnlock(local, "short-pw1");
  assert.equal(passwordUpgradeDue(local, session), true);
  snoozePasswordUpgrade(session);
  assert.equal(session.getItem(PASSWORD_UPGRADE_SNOOZE_KEY), "1");
  assert.equal(passwordUpgradeDue(local, session), false);
  session = memStore(); // a new browser session
  assert.equal(passwordUpgradeDue(local, session), true, "comes back next session");
  clearPasswordUpgrade(local, session);
  assert.equal(passwordUpgradeDue(local, session), false);
});

test("Change password hand-off is read once (the Mainnet page may mount after the tap)", () => {
  assert.equal(takeChangePasswordRequest(), false);
  requestChangePassword();
  assert.equal(takeChangePasswordRequest(), true);
  assert.equal(takeChangePasswordRequest(), false);
});

test("storage errors never throw (the prompt just doesn't show)", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.doesNotThrow(() => notePasswordUnlock(broken, "first-pass"));
  assert.equal(passwordUpgradeDue(broken, null), false);
  assert.doesNotThrow(() => clearPasswordUpgrade(broken, broken));
  assert.doesNotThrow(() => snoozePasswordUpgrade(broken));
});

test("checkPassword (create and change) now refuses easy-to-guess 12+ passwords", () => {
  assert.match(checkPassword("password1234", "password1234") ?? "", /easy to guess/);
  assert.match(checkPassword("aaaaaaaaaaaa", "aaaaaaaaaaaa") ?? "", /easy to guess/);
  assert.equal(checkPassword("summer-river-lamp-42", "summer-river-lamp-42"), null);
});

test("mainnet: a legacy short password unlocks, flags the upgrade, and a change clears it", async () => {
  const local = memStore();
  const session = memStore();
  (globalThis as { localStorage?: unknown }).localStorage = local;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = session;
  const m = await import("@/lib/vela/mainnet");
  m.setAcked();

  // A pre-round-2 vault with a 10-character password (throwaway key, never funded).
  const secret = parseImportAs(base58Encode(Keypair.generate().secretKey), "key");
  const { record } = await createVaultRecord(secret, "first-pass", 1000);
  local.setItem(MAINNET_VAULT_KEY, JSON.stringify(record));
  local.setItem("solportal.mainnet.active.v1", PRIMARY_WALLET_ID);

  const out = await m.unlockWithPassword("first-pass");
  assert.equal(out.kind, "unlocked", "non-blocking: the short password still unlocks");
  assert.equal(passwordUpgradeDue(local, session), true);

  snoozePasswordUpgrade(session);
  assert.equal(passwordUpgradeDue(local, session), false, "Later hides it");
  session.mem.clear();
  assert.equal(passwordUpgradeDue(local, session), true, "back in the next session");

  await m.changeAppPassword("first-pass", "summer-river-lamp-42");
  assert.equal(passwordUpgradeDue(local, session), false);
  assert.equal(local.getItem(PASSWORD_UPGRADE_KEY), null);

  m.lock();
  await m.unlockWithPassword("summer-river-lamp-42");
  assert.equal(passwordUpgradeDue(local, session), false, "a strong password never flags");
  m.lock();
});
