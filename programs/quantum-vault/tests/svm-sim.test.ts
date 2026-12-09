// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// SVM simulation of the program: Open+deposit, Withdraw, replay rejected, wrong key rejected, Close,
// and audit H5: replay after Close + reopen rejected, expired signature rejected, close amount bound.
// Run: cargo build-sbf (in programs/quantum-vault), npm i --no-save litesvm@1.6.3, then
//   QV_SO=programs/quantum-vault/target/deploy/solportal_quantum_vault.so QV_PID=<program id> \
//   node --experimental-strip-types --import ./scripts/ts-alias.mjs --test programs/quantum-vault/tests/svm-sim.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { getTransactionDecoder, address, lamports as L } from "@solana/kit";
import { buildMoveTx, buildWithdrawTx, buildCloseTx, keysForDevnetWallet } from "@/lib/vela/quantum-vault";
import { QV_CLOSE_ALL, QV_MAX_EXPIRY_SLOTS, expirySlotFrom, generationAddress, vaultAddress, parseVault } from "@/lib/vela/quantum-vault-core";

const SO = process.env.QV_SO!;
const programId = new PublicKey(process.env.QV_PID!);

function send(svm: LiteSVM, tx: Transaction, signer: Keypair) {
  tx.recentBlockhash = svm.latestBlockhash();
  tx.sign(signer);
  const r = svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as any);
  svm.expireBlockhash();
  return r;
}
const bh = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 };
const ok = (r: unknown, what: string) => {
  if (r instanceof FailedTransactionMetadata) assert.fail(what + ": " + r.err() + "\n" + r.meta().logs().join("\n"));
  return r as any;
};

function setup() {
  const svm = new LiteSVM();
  svm.addProgramFromFile(address(programId.toBase58()), SO);
  const wallet = Keypair.generate();
  svm.airdrop(address(wallet.publicKey.toBase58()), L(BigInt(10 * LAMPORTS_PER_SOL)));
  const keys = keysForDevnetWallet(wallet);
  const vault = vaultAddress(programId, keys.publicKey);
  const slot = () => BigInt(svm.getClock().slot);
  const state = () => parseVault(Uint8Array.from((svm.getAccount(address(vault.toBase58())) as any).data))!;
  const balance = (pk: PublicKey) => svm.getBalance(address(pk.toBase58()))!;
  return { svm, wallet, keys, vault, slot, state, balance };
}

test("Open+deposit -> Withdraw -> replay rejected -> Close, on SVM", () => {
  const { svm, wallet, keys, vault, slot, state, balance } = setup();
  let r = ok(send(svm, buildMoveTx({ programId, payer: wallet.publicKey, keys, lamports: 2n * BigInt(LAMPORTS_PER_SOL), open: true, ...bh }), wallet), "open");
  console.log("open CU", r.computeUnitsConsumed());
  const acct = svm.getAccount(address(vault.toBase58())) as any;
  assert.ok(acct.programAddress === programId.toBase58());
  assert.equal(state().nonce, 0n);
  assert.equal(state().generation, 1n);
  assert.ok((svm.getAccount(address(generationAddress(programId, keys.publicKey).toBase58())) as any).exists !== false);

  const before = balance(wallet.publicKey);
  const w = { programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: BigInt(LAMPORTS_PER_SOL / 2), nonce: 0n, generation: 1n, expirySlot: expirySlotFrom(slot()), ...bh };
  r = ok(send(svm, buildWithdrawTx(w), wallet), "withdraw");
  console.log("withdraw CU", r.computeUnitsConsumed());
  assert.ok(balance(wallet.publicKey) > before);
  assert.equal(state().nonce, 1n);

  // replay with old nonce must fail
  assert.ok(send(svm, buildWithdrawTx(w), wallet) instanceof FailedTransactionMetadata, "replay should fail");

  // attacker key can't withdraw
  const thief = Keypair.generate();
  svm.airdrop(address(thief.publicKey.toBase58()), L(BigInt(LAMPORTS_PER_SOL)));
  const tkeys = keysForDevnetWallet(thief);
  const tx = buildWithdrawTx({ programId, feePayer: thief.publicKey, recipient: thief.publicKey, keys: tkeys, lamports: 1000n, nonce: 1n, generation: 1n, expirySlot: expirySlotFrom(slot()), ...bh });
  tx.instructions[1].keys[0].pubkey = vault; // point it at the victim's vault
  assert.ok(send(svm, tx, thief) instanceof FailedTransactionMetadata, "wrong key should fail");

  const b2 = balance(wallet.publicKey);
  const vaultLamports = BigInt((svm.getAccount(address(vault.toBase58())) as any).lamports);
  // A close signed for a different amount than the vault holds is refused.
  assert.ok(
    send(svm, buildCloseTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: vaultLamports - 1n, nonce: 1n, generation: 1n, expirySlot: expirySlotFrom(slot()), ...bh }), wallet) instanceof FailedTransactionMetadata,
    "close amount mismatch should fail",
  );
  r = ok(send(svm, buildCloseTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: vaultLamports, nonce: 1n, generation: 1n, expirySlot: expirySlotFrom(slot()), ...bh }), wallet), "close");
  console.log("close CU", r.computeUnitsConsumed());
  const gone = svm.getAccount(address(vault.toBase58())) as any;
  assert.ok(!gone || !gone.exists || gone.lamports === 0n);
  assert.ok(balance(wallet.publicKey) > b2 + 1_400_000_000n);
});

test("H5: signatures from before Close + reopen are rejected; expired signatures are rejected", () => {
  const { svm, wallet, keys, vault, slot, state, balance } = setup();
  ok(send(svm, buildMoveTx({ programId, payer: wallet.publicKey, keys, lamports: 2n * BigInt(LAMPORTS_PER_SOL), open: true, ...bh }), wallet), "open 1");
  svm.warpToSlot(100n);
  const exp1 = slot() + QV_MAX_EXPIRY_SLOTS; // longest allowed, so the old signatures are still unexpired after reopen
  const half = BigInt(LAMPORTS_PER_SOL / 2);
  const oldWithdraw = buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: half, nonce: 0n, generation: 1n, expirySlot: exp1, ...bh });
  ok(send(svm, oldWithdraw, wallet), "withdraw gen 1");
  const vaultLamports = BigInt((svm.getAccount(address(vault.toBase58())) as any).lamports);
  ok(send(svm, buildCloseTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: QV_CLOSE_ALL, nonce: 1n, generation: 1n, expirySlot: exp1, ...bh }), wallet), "close gen 1");
  assert.ok(vaultLamports > 0n);

  // Reopen: same PDA, nonce 0 again, but generation 2.
  ok(send(svm, buildMoveTx({ programId, payer: wallet.publicKey, keys, lamports: 2n * BigInt(LAMPORTS_PER_SOL), open: true, ...bh }), wallet), "open 2");
  assert.equal(state().nonce, 0n);
  assert.equal(state().generation, 2n);

  // Re-sign the exact generation-1 withdraw (same nonce 0, amount, recipient, expiry): refused.
  const before = balance(wallet.publicKey);
  assert.ok(send(svm, buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: half, nonce: 0n, generation: 1n, expirySlot: exp1, ...bh }), wallet) instanceof FailedTransactionMetadata, "gen-1 replay after reopen must fail");
  assert.equal(state().nonce, 0n);

  // Expired: signed for slot now+10, landed at now+11.
  const exp = slot() + 10n;
  svm.warpToSlot(exp + 1n);
  assert.ok(send(svm, buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: half, nonce: 0n, generation: 2n, expirySlot: exp, ...bh }), wallet) instanceof FailedTransactionMetadata, "expired must fail");
  // Too far ahead.
  assert.ok(send(svm, buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: half, nonce: 0n, generation: 2n, expirySlot: slot() + QV_MAX_EXPIRY_SLOTS + 1n, ...bh }), wallet) instanceof FailedTransactionMetadata, "far expiry must fail");
  assert.ok(balance(wallet.publicKey) <= before);

  // Normal generation-2 withdraw passes.
  ok(send(svm, buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: half, nonce: 0n, generation: 2n, expirySlot: expirySlotFrom(slot()), ...bh }), wallet), "withdraw gen 2");
  assert.equal(state().nonce, 1n);
});
