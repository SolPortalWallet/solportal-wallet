// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  MAX_ITEMS_PER_TX,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  TX_MAX_BYTES,
  WSOL_MINT,
  classifyAccounts,
  burnSummary,
  defaultSelected,
  estimateTxBytes,
  planBatches,
  planIncineration,
  reclaimFee,
  type ScannedAccount,
} from "@/lib/vela/mainnet-incinerator";
import { buildBatchTx, checkBatchTx } from "@/lib/vela/mainnet-incinerator-client";

const rand = () => Keypair.generate().publicKey.toBase58();
function acct(p: Partial<ScannedAccount>): ScannedAccount {
  return { account: rand(), mint: rand(), programId: TOKEN_PROGRAM, amountRaw: "0", decimals: 6, uiAmount: 0, lamports: 2_039_280, state: "initialized", ...p };
}

test("classify: empty, dust, unpriced, NFT; keeps valuable, frozen and wSOL-with-balance out", () => {
  const empty = acct({});
  const dust = acct({ amountRaw: "500000", uiAmount: 0.5 });
  const valuable = acct({ amountRaw: "5000000", uiAmount: 5 });
  const unpriced = acct({ amountRaw: "100", uiAmount: 0.0001, programId: TOKEN_2022_PROGRAM });
  const nft = acct({ amountRaw: "1", decimals: 0, uiAmount: 1 });
  const frozen = acct({ amountRaw: "0", state: "frozen" });
  const wsolFull = acct({ mint: WSOL_MINT, amountRaw: "1000", decimals: 9, uiAmount: 0.000001 });
  const wsolEmpty = acct({ mint: WSOL_MINT });
  const info = { [dust.mint]: { symbol: "DUST", priceUsd: 1 }, [valuable.mint]: { symbol: "GOOD", priceUsd: 1 } };
  const items = classifyAccounts([empty, dust, valuable, unpriced, nft, frozen, wsolFull, wsolEmpty], info);
  const kinds = Object.fromEntries(items.map((i) => [i.account, i.kind]));
  assert.equal(kinds[empty.account], "empty");
  assert.equal(kinds[wsolEmpty.account], "empty");
  assert.equal(kinds[dust.account], "dust");
  assert.equal(kinds[unpriced.account], "unpriced");
  assert.equal(kinds[nft.account], "nft");
  assert.equal(kinds[valuable.account], undefined);
  assert.equal(kinds[frozen.account], undefined);
  assert.equal(kinds[wsolFull.account], undefined);
  const sel = defaultSelected(items);
  assert.ok(sel.has(empty.account), "empty accounts are preselected (nothing burned)");
  assert.ok(!sel.has(dust.account), "M3: priced dust is opt-in, never preselected");
  assert.ok([...sel].every((a) => items.find((i) => i.account === a)?.kind === "empty"), "only empty accounts are preselected");
  assert.ok(!sel.has(nft.account), "NFTs are never preselected");
  assert.ok(!sel.has(unpriced.account), "unpriced tokens are never preselected");
});

test("can't-close accounts are never offered or preselected", () => {
  const withheld = acct({ closeBlocked: "withheld-fees" });
  const authority = acct({ closeBlocked: "close-authority", amountRaw: "5", uiAmount: 0.000005 });
  const unknown = acct({ closeBlocked: "unknown" });
  const ok = acct({});
  const items = classifyAccounts([withheld, authority, unknown, ok], {});
  assert.deepEqual(items.map((i) => i.account), [ok.account]);
  assert.deepEqual([...defaultSelected(items)], [ok.account]);
});

test("fee: 5% of reclaimed lamports, rounded down, per transaction", () => {
  assert.equal(reclaimFee(2_039_280, 500), 101_964);
  assert.equal(reclaimFee(3, 500), 0);
  assert.equal(reclaimFee(0, 500), 0);
  assert.equal(reclaimFee(1_000_000, 0), 0);
  const items = classifyAccounts(Array.from({ length: 23 }, () => acct({})), {});
  const plan = planIncineration(items, 500);
  assert.equal(plan.reclaimLamports, 23 * 2_039_280);
  assert.equal(plan.feeLamports, plan.batches.reduce((s, b) => s + reclaimFee(b.reclaimLamports, 500), 0));
  assert.equal(plan.netLamports, plan.reclaimLamports - plan.feeLamports);
});

test("batching never exceeds the item cap or the byte model, and keeps every item once", () => {
  const items = Array.from({ length: 37 }, (_, i) => acct({ amountRaw: i % 2 ? "123" : "0" }));
  const batches = planBatches(items);
  assert.equal(batches.flat().length, 37);
  assert.equal(new Set(batches.flat().map((i) => i.account)).size, 37);
  for (const b of batches) {
    assert.ok(b.length <= MAX_ITEMS_PER_TX);
    assert.ok(estimateTxBytes(b) <= TX_MAX_BYTES - 16);
  }
  assert.deepEqual(planBatches([]), []);
});

test("worst case real transactions (all burns, mixed programs, distinct mints) fit in 1232 bytes", () => {
  const owner = Keypair.generate().publicKey;
  const feeWallet = rand();
  const items = classifyAccounts(
    Array.from({ length: 30 }, (_, i) => acct({ amountRaw: "999999999", uiAmount: 0.001, programId: i % 2 ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM })),
    {},
  );
  const plan = planIncineration(items, 500);
  for (const batch of plan.batches) {
    const tx = buildBatchTx(owner, batch, feeWallet, "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N", 100);
    const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
    assert.ok(size <= TX_MAX_BYTES, `batch of ${batch.items.length} is ${size} bytes`);
    assert.doesNotThrow(() => checkBatchTx(tx, owner, batch, feeWallet));
  }
});

test("pre-sign check rejects a changed fee, a foreign account or rent to someone else", () => {
  const owner = Keypair.generate().publicKey;
  const feeWallet = rand();
  const items = classifyAccounts([acct({}), acct({ amountRaw: "5", uiAmount: 0.000005 })], {});
  const batch = planIncineration(items, 500).batches[0]!;
  const bh = "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N";
  assert.throws(() => checkBatchTx(buildBatchTx(owner, { ...batch, feeLamports: batch.feeLamports + 1 }, feeWallet, bh, 1), owner, batch, feeWallet));
  assert.throws(() => checkBatchTx(buildBatchTx(owner, batch, rand(), bh, 1), owner, batch, feeWallet));
  const other = buildBatchTx(owner, { ...batch, items: [{ ...batch.items[0]!, account: rand() }] }, feeWallet, bh, 1);
  assert.throws(() => checkBatchTx(other, owner, batch, feeWallet));
  const elsewhere = buildBatchTx(new PublicKey(rand()), batch, feeWallet, bh, 1);
  assert.throws(() => checkBatchTx(elsewhere, owner, batch, feeWallet));
});

test("M3: burnSummary reports the value a selection burns", () => {
  const base = { mint: "M", programId: TOKEN_PROGRAM, decimals: 6, lamports: 2_039_280, state: "initialized", symbol: "X", name: "X", icon: null };
  const items = [
    { ...base, account: "a", amountRaw: "0", uiAmount: 0, kind: "empty" as const, valueUsd: 0 },
    { ...base, account: "b", amountRaw: "500000", uiAmount: 0.5, kind: "dust" as const, valueUsd: 0.4 },
    { ...base, account: "c", amountRaw: "100", uiAmount: 0.0001, kind: "dust" as const, valueUsd: 0.25 },
    { ...base, account: "d", amountRaw: "7", uiAmount: 7, kind: "unpriced" as const, valueUsd: null },
    { ...base, account: "e", amountRaw: "1", uiAmount: 1, decimals: 0, kind: "nft" as const, valueUsd: null },
  ];
  const s = burnSummary(items);
  assert.equal(s.burns, 4);
  assert.ok(Math.abs(s.valueUsd - 0.65) < 1e-9);
  assert.equal(s.unpriced, 1);
  assert.equal(s.nfts, 1);
  assert.deepEqual(burnSummary(items.slice(0, 1)), { burns: 0, valueUsd: 0, unpriced: 0, nfts: 0 });
});
