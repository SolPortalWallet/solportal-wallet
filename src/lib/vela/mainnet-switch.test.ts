import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import { MAINNET_VAULT_KEY, createVaultRecord, parseImportAs } from "@/lib/vela/mainnet-core";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};

const m = await import("@/lib/vela/mainnet");

async function vault(pw: string) {
  const kp = Keypair.generate(); // throwaway
  const { record, keypair } = await createVaultRecord(parseImportAs(base58Encode(kp.secretKey), "key"), pw, 1000);
  return { record, keypair };
}

test("session: add unlocks the new wallet, switch locks the key out of memory, remove keeps the others", async () => {
  const first = await vault("first-pass");
  m.writeVault(first.record);
  const v1Raw = mem.get(MAINNET_VAULT_KEY);
  m.setSession(first.keypair);
  assert.equal(m.readVault()?.address, first.record.address);

  const fee = await vault("fee-pass-1");
  const w = m.addMainnetWallet("Fee wallet", fee.record, fee.keypair);
  assert.equal(m.readVault()?.address, fee.record.address);
  assert.equal(m.getSession()?.publicKey.toBase58(), fee.record.address);
  // The first wallet's secret bytes were wiped when it was locked.
  assert.ok(first.keypair.secretKey.every((b) => b === 0));

  let events = 0;
  const off = m.onSessionChange(() => events++);
  m.switchWallet("primary");
  off();
  assert.equal(m.getSession(), null, "switching locks");
  assert.ok(events >= 1);
  assert.equal(m.readVault()?.address, first.record.address);
  assert.equal(m.readActiveWallet()?.name, "Mainnet Wallet");
  assert.deepEqual(m.readWallets().map((x) => x.name), ["Mainnet Wallet", "Fee wallet"]);

  m.removeWalletFromDevice(w.id);
  assert.equal(mem.get(MAINNET_VAULT_KEY), v1Raw);
  assert.equal(m.readWallets().length, 1);
  assert.throws(() => m.addMainnetWallet("Bad", fee.record, Keypair.generate()), /don't match/);
});
