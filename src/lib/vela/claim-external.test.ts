// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { buildFundTx, fundPlan } from "./claim-link.ts";
import { externalFunded, verifyExternalFundSigned, verifyFundedTxMessage, verifyExternalTransferSigned, verifyTransferMessage } from "./claim-external.ts";
import { openWithDeviceKey, sealWithDeviceKey } from "./claim-device-seal.ts";
import { addClaimLink, readClaimLinks, type ClaimLinkRecord } from "./claim-store.ts";

const BH = Keypair.generate().publicKey.toBase58();
function signedTx() {
  const from = Keypair.generate(); const claim = Keypair.generate();
  const plan = fundPlan({ network:"mainnet", token:"SOL", from: from.publicKey.toBase58(), claimAddress: claim.publicKey.toBase58(), amountRaw: 1000000n }, true);
  const tx = buildFundTx(plan, null, BH, 100, true); tx.sign(from);
  return { from, plan, wire: tx.serialize() };
}
test("exact external-signed funding tx verifies", () => {
  const { plan, wire } = signedTx();
  assert.ok(verifyExternalFundSigned(wire, plan, 200, BH, true));
});
test("wrong blockhash / tampered amount / unsigned refuse", () => {
  const { plan, wire } = signedTx();
  assert.throws(() => verifyExternalFundSigned(wire, plan, 200, Keypair.generate().publicKey.toBase58()), /blockhash/);
  assert.throws(() => verifyExternalFundSigned(wire, { ...plan, lamports: plan.lamports + 1 }, 200, BH, true));
  assert.throws(() => verifyExternalFundSigned(wire, { ...plan, feeRaw: plan.feeRaw - 1n }, 200, BH, true), /fee/);
  const unsigned = new Uint8Array(wire); unsigned.fill(0, 1, 65);
  assert.throws(() => verifyExternalFundSigned(unsigned, plan, 200, BH, true), /didn't sign/);
});
test("device seal round-trips, bound to claim address, wrong key fails", async () => {
  const key = await crypto.subtle.generateKey({ name:"AES-GCM", length:256 }, false, ["encrypt","decrypt"]);
  const other = await crypto.subtle.generateKey({ name:"AES-GCM", length:256 }, false, ["encrypt","decrypt"]);
  const blob = await sealWithDeviceKey("t1secret", "ClaimAddr", key);
  assert.equal(await openWithDeviceKey(blob, "ClaimAddr", key), "t1secret");
  await assert.rejects(openWithDeviceKey(blob, "OtherAddr", key));
  await assert.rejects(openWithDeviceKey(blob, "ClaimAddr", other));
});
test("mainnet device-sealed record stores; plain mainnet refused", () => {
  const m = new Map<string,string>(); const store = { getItem:(k:string)=>m.get(k)??null, setItem:(k:string,v:string)=>void m.set(k,v) };
  const addr = Keypair.generate().publicKey.toBase58();
  const rec: ClaimLinkRecord = { v:1, id:addr, network:"mainnet", token:"SOL", amount:"0.1", handle:null, note:null, createdAt:1700000000000, claimAddress:addr, ref:null, takenBack:false, funding:"pending", secret:{ kind:"device", blob:{ iv:"aXY=", ct:"Y3Q=" } } };
  addClaimLink(store, rec); assert.equal(readClaimLinks(store).length, 1);
  assert.throws(() => addClaimLink(store, { ...rec, id: Keypair.generate().publicKey.toBase58(), secret:{ kind:"plain", fragment:"x" } }));
});

test("signAndSend funded check requires SOL reserve for USDC too", () => {
  const from = Keypair.generate(); const claim = Keypair.generate();
  const plan = fundPlan({ network:"mainnet", token:"USDC", from: from.publicKey.toBase58(), claimAddress: claim.publicKey.toBase58(), amountRaw: 1000000n }, true);
  assert.equal(externalFunded({ lamports: plan.lamports - 1, usdcRaw: plan.amountRaw }, plan), false);
  assert.equal(externalFunded({ lamports: plan.lamports, usdcRaw: plan.amountRaw - 1n }, plan), false);
  assert.equal(externalFunded({ lamports: plan.lamports, usdcRaw: plan.amountRaw }, plan), true);
});

test("signAndSend acceptance: funded holdings but fee-omitted tx is not accepted", () => {
  const { from, plan } = signedTx();
  const good = buildFundTx(plan, null, BH, 100, true);
  assert.doesNotThrow(() => verifyFundedTxMessage(good.compileMessage(), plan, 200, true));
  const noFee = buildFundTx({ ...plan, feeRaw: 0n }, null, BH, 100, true);
  assert.throws(() => verifyFundedTxMessage(noFee.compileMessage(), plan, 200, true), /couldn.t be verified/);
  const wrongPayer = buildFundTx({ ...plan, from: Keypair.generate().publicKey.toBase58() }, null, BH, 100, true);
  assert.throws(() => verifyFundedTxMessage(wrongPayer.compileMessage(), plan, 200, true), /couldn't be verified/);
  void from;
});

test("direct-pay external transfer verifies exact; wrong to/amount/extra refuse", () => {
  const from = Keypair.generate(); const to = Keypair.generate();
  const want = { from: from.publicKey.toBase58(), to: to.publicKey.toBase58(), lamports: 250_000_000 };
  const tx = new Transaction({ feePayer: from.publicKey, blockhash: BH, lastValidBlockHeight: 100 })
    .add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to.publicKey, lamports: want.lamports }));
  tx.sign(from);
  assert.ok(verifyExternalTransferSigned(tx.serialize(), want, BH));
  assert.throws(() => verifyExternalTransferSigned(tx.serialize(), { ...want, to: Keypair.generate().publicKey.toBase58() }, BH), /changed the payment/);
  assert.throws(() => verifyExternalTransferSigned(tx.serialize(), { ...want, lamports: want.lamports + 1 }, BH), /changed the payment/);
  const two = new Transaction({ feePayer: from.publicKey, blockhash: BH, lastValidBlockHeight: 100 })
    .add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to.publicKey, lamports: want.lamports }))
    .add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to.publicKey, lamports: 1 }));
  two.sign(from);
  assert.throws(() => verifyExternalTransferSigned(two.serialize(), want, BH), /changed the payment/);
  assert.throws(() => verifyTransferMessage(tx.compileMessage(), want, Keypair.generate().publicKey.toBase58()), /changed the transaction/);
});
