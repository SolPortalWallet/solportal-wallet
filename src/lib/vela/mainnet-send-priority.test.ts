// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { buildTransferTx, checkTransferTx } from "@/lib/vela/mainnet";
import { buildBatchTx, checkBatchTx } from "@/lib/vela/mainnet-incinerator-client";
import { planIncineration, TOKEN_PROGRAM } from "@/lib/vela/mainnet-incinerator";
import { readComputeBudget } from "@/lib/vela/priority-fee";

const bh = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
const rand = () => Keypair.generate().publicKey.toBase58();

test("send: transfer carries the reviewed compute limit + unit price and passes the check", () => {
  const tx = buildTransferTx(rand(), rand(), 1_000_000, { units: 1_540, microLamports: 80_000 }, bh, 10);
  const cb = readComputeBudget(tx.instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));
  assert.deepEqual(cb, { unitLimit: 1_540, microLamports: 80_000, unknown: false });
  assert.doesNotThrow(() => checkTransferTx(tx));
});

test("send: the signing check allows exactly 1 SOL and refuses anything above (beta send cap)", () => {
  assert.doesNotThrow(() => checkTransferTx(buildTransferTx(rand(), rand(), 1_000_000_000, { units: 1_540, microLamports: 1_000 }, bh, 10)));
  assert.doesNotThrow(() => checkTransferTx(buildTransferTx(rand(), rand(), 600_000_000, { units: 1_540, microLamports: 1_000 }, bh, 10)));
  assert.throws(() => checkTransferTx(buildTransferTx(rand(), rand(), 1_000_000_001, { units: 1_540, microLamports: 1_000 }, bh, 10)), /Over the beta send limit \(1 SOL\)/);
});

test("send: over-cap priority, extra transfers or foreign programs are refused before signing", () => {
  assert.throws(() => checkTransferTx(buildTransferTx(rand(), rand(), 1_000, { units: 200_000, microLamports: 1_000_000 }, bh, 10)), /Priority fee too high/);
  const from = new PublicKey(rand());
  const two = new Transaction({ feePayer: from, blockhash: bh, lastValidBlockHeight: 1 }).add(
    SystemProgram.transfer({ fromPubkey: from, toPubkey: from, lamports: 1 }),
    SystemProgram.transfer({ fromPubkey: from, toPubkey: from, lamports: 1 }),
  );
  assert.throws(() => checkTransferTx(two), /Only plain SOL transfers/);
  const heap = buildTransferTx(from.toBase58(), rand(), 1, { units: 1_000, microLamports: 1 }, bh, 1).add(ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 }));
  assert.throws(() => checkTransferTx(heap), /Only plain SOL transfers/);
});

test("incinerator: batch uses the sized budget; an over-cap priority fails the pre-sign check", () => {
  const owner = new PublicKey(rand());
  const item = { account: rand(), mint: rand(), programId: TOKEN_PROGRAM, amountRaw: "0", decimals: 6, lamports: 2_039_280, symbol: "X", name: "X", icon: null, uiAmount: 0, kind: "empty" };
  const batch = planIncineration([item as never], 500).batches[0]!;
  const fee = rand();
  const ok = buildBatchTx(owner, batch, fee, bh, 1, { units: 8_000, microLamports: 100_000 });
  const cb = readComputeBudget(ok.instructions.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data })));
  assert.equal(cb.unitLimit, 8_000);
  assert.doesNotThrow(() => checkBatchTx(ok, owner, batch, fee));
  const pricey = buildBatchTx(owner, batch, fee, bh, 1, { units: 200_000, microLamports: 2_000_000 });
  assert.throws(() => checkBatchTx(pricey, owner, batch, fee), /Priority fee too high/);
});
