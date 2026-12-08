// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
// SVM simulation of the deployed program: Open+deposit, Withdraw, replay rejected, wrong key rejected, Close.
// Run: cargo build-sbf (in programs/quantum-vault), npm i --no-save litesvm@1.6.3, then
//   QV_SO=programs/quantum-vault/target/deploy/solportal_quantum_vault.so QV_PID=<program id> \
//   node --experimental-strip-types --import ./scripts/ts-alias.mjs --test programs/quantum-vault/tests/svm-sim.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { getTransactionDecoder, address, lamports as L } from "@solana/kit";
import { buildMoveTx, buildWithdrawTx, buildCloseTx, keysForDevnetWallet } from "@/lib/vela/quantum-vault";
import { vaultAddress, parseVault } from "@/lib/vela/quantum-vault-core";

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

test("Open+deposit -> Withdraw -> replay rejected -> Close, on SVM", () => {
  const svm = new LiteSVM();
  svm.addProgramFromFile(address(programId.toBase58()), SO);
  const wallet = Keypair.generate();
  svm.airdrop(address(wallet.publicKey.toBase58()), L(BigInt(10 * LAMPORTS_PER_SOL)));
  const keys = keysForDevnetWallet(wallet);
  const vault = vaultAddress(programId, keys.publicKey);

  let r = send(svm, buildMoveTx({ programId, payer: wallet.publicKey, keys, lamports: 2n * BigInt(LAMPORTS_PER_SOL), open: true, ...bh }), wallet);
  if (r instanceof FailedTransactionMetadata) assert.fail("open: " + r.err() + "\n" + r.meta().logs().join("\n"));
  console.log("open CU", r.computeUnitsConsumed());
  const acct = svm.getAccount(address(vault.toBase58())) as any;
  assert.ok(acct.programAddress === programId.toBase58());
  const st = parseVault(Uint8Array.from(acct.data))!;
  assert.equal(st.nonce, 0n);

  const before = svm.getBalance(address(wallet.publicKey.toBase58()))!;
  const wtx = buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: BigInt(LAMPORTS_PER_SOL / 2), nonce: 0n, ...bh });
  r = send(svm, wtx, wallet);
  if (r instanceof FailedTransactionMetadata) assert.fail("withdraw: " + r.err() + "\n" + r.meta().logs().join("\n"));
  console.log("withdraw CU", r.computeUnitsConsumed());
  assert.ok(svm.getBalance(address(wallet.publicKey.toBase58()))! > before);
  assert.equal(parseVault(Uint8Array.from((svm.getAccount(address(vault.toBase58())) as any).data))!.nonce, 1n);

  // replay with old nonce must fail
  r = send(svm, buildWithdrawTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, lamports: BigInt(LAMPORTS_PER_SOL / 2), nonce: 0n, ...bh }), wallet);
  assert.ok(r instanceof FailedTransactionMetadata, "replay should fail");

  // attacker key can't withdraw
  const thief = Keypair.generate();
  svm.airdrop(address(thief.publicKey.toBase58()), L(BigInt(LAMPORTS_PER_SOL)));
  const tkeys = keysForDevnetWallet(thief);
  const tx = buildWithdrawTx({ programId, feePayer: thief.publicKey, recipient: thief.publicKey, keys: tkeys, lamports: 1000n, nonce: 1n, ...bh });
  // point it at the victim's vault
  tx.instructions[1].keys[0].pubkey = vault;
  r = send(svm, tx, thief);
  assert.ok(r instanceof FailedTransactionMetadata, "wrong key should fail");

  const b2 = svm.getBalance(address(wallet.publicKey.toBase58()))!;
  r = send(svm, buildCloseTx({ programId, feePayer: wallet.publicKey, recipient: wallet.publicKey, keys, nonce: 1n, ...bh }), wallet);
  if (r instanceof FailedTransactionMetadata) assert.fail("close: " + r.err() + "\n" + r.meta().logs().join("\n"));
  console.log("close CU", r.computeUnitsConsumed());
  const gone = (svm.getAccount(address(vault.toBase58())) as any);
  assert.ok(!gone.exists || gone.lamports === 0n);
  assert.ok(svm.getBalance(address(wallet.publicKey.toBase58()))! > b2 + 1_400_000_000n);
});
