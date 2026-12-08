// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  planIncineration,
  type BurnItem,
} from "@/lib/vela/mainnet-incinerator";
import {
  LIGHTHOUSE_PROGRAM,
  buildExternalBatch,
  verifyWalletSigned,
  type ExternalBatch,
} from "@/lib/vela/external-incinerator";
import { isIosBrowser, isMobileBrowser, walletBrowseLinks } from "@/lib/vela/wallet-browse";
import { isUsableWallet, sortWallets } from "@/lib/vela/external-wallets";
import { walletErrorText } from "@/lib/vela/external-incinerator-client";

/** A public key SolPortal holds no secret for (random bytes, not a Keypair). */
const pubkey = () => new PublicKey(crypto.getRandomValues(new Uint8Array(32))).toBase58();
const FEE_WALLET = pubkey();
const BLOCKHASH = pubkey();

function item(p: Partial<BurnItem> = {}): BurnItem {
  return {
    account: pubkey(),
    mint: pubkey(),
    programId: TOKEN_PROGRAM,
    amountRaw: "0",
    decimals: 6,
    uiAmount: 0,
    lamports: 2_039_280,
    state: "initialized",
    kind: "empty",
    valueUsd: 0,
    symbol: "X",
    name: "X",
    icon: null,
    ...p,
  };
}

/** Stands in for the user's outside wallet: its own ed25519 key, which SolPortal never holds. */
function fakeWallet() {
  const secret = ed25519.utils.randomSecretKey();
  const address = new PublicKey(ed25519.getPublicKey(secret)).toBase58();
  const sign = (tx: VersionedTransaction) => {
    tx.addSignature(new PublicKey(address), ed25519.sign(tx.message.serialize(), secret));
    return tx.serialize();
  };
  return { address, sign };
}

function batchFor(owner: string, items: BurnItem[]) {
  const plan = planIncineration(items, 500).batches[0]!;
  return {
    plan,
    built: buildExternalBatch(owner, plan, FEE_WALLET, BLOCKHASH, 1_000, {
      units: 40_000,
      microLamports: 10_000,
    }),
  };
}

/** Re-compiles the built batch with changed instructions, as a wallet that edits the message would. */
function edited(
  built: ExternalBatch,
  owner: string,
  edit: (ixs: TransactionInstruction[]) => TransactionInstruction[],
): VersionedTransaction {
  const tx = new Transaction({
    feePayer: new PublicKey(owner),
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 1_000,
  });
  tx.add(...edit([...built.legacy.instructions]));
  return new VersionedTransaction(tx.compileMessage());
}

test("builds an unsigned batch for an external public key: closes to the owner, 5% fee to the fee wallet", () => {
  const owner = pubkey();
  const empty = item();
  const dust = item({
    amountRaw: "500",
    uiAmount: 0.0005,
    kind: "dust",
    valueUsd: 0.01,
    programId: TOKEN_2022_PROGRAM,
  });
  const { plan, built } = batchFor(owner, [empty, dust]);
  assert.equal(plan.reclaimLamports, 2 * 2_039_280);
  assert.equal(plan.feeLamports, Math.floor((2 * 2_039_280 * 500) / 10_000));

  const msg = built.tx.message;
  assert.equal(msg.staticAccountKeys[0]!.toBase58(), owner, "connected wallet pays the fee");
  assert.equal(msg.header.numRequiredSignatures, 1, "only the connected wallet signs");
  assert.ok(
    built.tx.signatures[0]!.every((b) => b === 0),
    "nothing is signed by SolPortal",
  );
  assert.ok(built.wire.length <= 1232);

  const ixs = built.legacy.instructions;
  const closes = ixs.filter(
    (ix) =>
      ix.data[0] === 9 &&
      (ix.programId.toBase58() === TOKEN_PROGRAM || ix.programId.toBase58() === TOKEN_2022_PROGRAM),
  );
  assert.equal(closes.length, 2);
  for (const c of closes)
    assert.equal(c.keys[1]!.pubkey.toBase58(), owner, "rent goes back to the connected wallet");
  const burns = ixs.filter((ix) => ix.data[0] === 15);
  assert.equal(burns.length, 1, "only the picked dust is burned");
  const fee = ixs
    .filter((ix) => ix.programId.equals(SystemProgram.programId))
    .map((ix) => SystemInstruction.decodeTransfer(ix));
  assert.equal(fee.length, 1);
  assert.equal(fee[0]!.fromPubkey.toBase58(), owner);
  assert.equal(fee[0]!.toPubkey.toBase58(), FEE_WALLET);
  assert.equal(Number(fee[0]!.lamports), plan.feeLamports);

  // The wire bytes round-trip to the same message.
  assert.deepEqual(
    VersionedTransaction.deserialize(built.wire).message.serialize(),
    msg.serialize(),
  );
});

test("no fee transfer when fees are off (0 bps)", () => {
  const owner = pubkey();
  const plan = planIncineration([item()], 0).batches[0]!;
  const built = buildExternalBatch(owner, plan, FEE_WALLET, BLOCKHASH, 1_000);
  assert.equal(
    built.legacy.instructions.filter((ix) => ix.programId.equals(SystemProgram.programId)).length,
    0,
  );
});

test("signed by the wallet, unchanged: accepted", () => {
  const w = fakeWallet();
  const { built } = batchFor(w.address, [item(), item()]);
  const signed = w.sign(VersionedTransaction.deserialize(built.wire));
  const tx = verifyWalletSigned(signed, built, w.address);
  assert.deepEqual(tx.message.serialize(), built.tx.message.serialize());
});

test("wallet added a Lighthouse assertion and its own priority fee: accepted", () => {
  const w = fakeWallet();
  const { built } = batchFor(w.address, [item()]);
  const tx = edited(built, w.address, (ixs) => [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
    ...ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId)),
    new TransactionInstruction({
      programId: new PublicKey(LIGHTHOUSE_PROGRAM),
      keys: [{ pubkey: new PublicKey(w.address), isSigner: false, isWritable: false }],
      data: Buffer.from([1, 2, 3]),
    }),
  ]);
  assert.doesNotThrow(() => verifyWalletSigned(w.sign(tx), built, w.address));
});

test("wallet added a SOL transfer: refused", () => {
  const w = fakeWallet();
  const { built } = batchFor(w.address, [item()]);
  const tx = edited(built, w.address, (ixs) => [
    ...ixs,
    SystemProgram.transfer({
      fromPubkey: new PublicKey(w.address),
      toPubkey: new PublicKey(pubkey()),
      lamports: 1_000_000,
    }),
  ]);
  assert.throws(() => verifyWalletSigned(w.sign(tx), built, w.address), /unexpected instruction/);
});

test("wallet dropped the fee transfer or a close: refused", () => {
  const w = fakeWallet();
  const { built } = batchFor(w.address, [item(), item()]);
  const noFee = edited(built, w.address, (ixs) =>
    ixs.filter((ix) => !ix.programId.equals(SystemProgram.programId)),
  );
  assert.throws(() => verifyWalletSigned(w.sign(noFee), built, w.address), /removed part/);
  const oneClose = edited(built, w.address, (ixs) => {
    const i = ixs.findIndex((ix) => ix.programId.toBase58() === TOKEN_PROGRAM);
    return ixs.filter((_, j) => j !== i);
  });
  assert.throws(() => verifyWalletSigned(w.sign(oneClose), built, w.address), /removed part/);
});

test("wallet raised the priority fee past the cap: refused", () => {
  const w = fakeWallet();
  const { built } = batchFor(w.address, [item()]);
  const tx = edited(built, w.address, (ixs) => [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }),
    ...ixs.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId)),
  ]);
  assert.throws(() => verifyWalletSigned(w.sign(tx), built, w.address), /Priority fee too high/);
});

test("unsigned, wrongly signed, or a different fee payer: refused", () => {
  const w = fakeWallet();
  const other = fakeWallet();
  const { built } = batchFor(w.address, [item()]);
  assert.throws(() => verifyWalletSigned(built.wire, built, w.address), /didn't sign/);
  // Signature from another key over this message.
  const forged = VersionedTransaction.deserialize(built.wire);
  forged.signatures[0] = VersionedTransaction.deserialize(
    other.sign(edited(built, other.address, (x) => x)),
  ).signatures[0]!;
  assert.throws(() => verifyWalletSigned(forged.serialize(), built, w.address), /didn't sign/);
  // A batch built for someone else, signed by them.
  const theirs = batchFor(other.address, [item()]);
  assert.throws(
    () =>
      verifyWalletSigned(
        other.sign(VersionedTransaction.deserialize(theirs.built.wire)),
        built,
        w.address,
      ),
    /who pays/,
  );
  assert.throws(
    () => verifyWalletSigned(new Uint8Array([1, 2, 3]), built, w.address),
    /isn't a transaction/,
  );
});

test("browse deep links match Phantom and Solflare docs", () => {
  const links = walletBrowseLinks(
    "https://app.solportalwallet.com/burn",
    "https://app.solportalwallet.com",
  );
  assert.equal(
    links.phantom,
    "https://phantom.com/ul/browse/https%3A%2F%2Fapp.solportalwallet.com%2Fburn?ref=https%3A%2F%2Fapp.solportalwallet.com",
  );
  assert.equal(
    links.solflare,
    "https://solflare.com/ul/v1/browse/https%3A%2F%2Fapp.solportalwallet.com%2Fburn?ref=https%3A%2F%2Fapp.solportalwallet.com",
  );
});

test("iPhone / mobile detection", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";
  assert.equal(isIosBrowser(iphone), true);
  assert.equal(isIosBrowser(mac, 0), false);
  assert.equal(isIosBrowser(mac, 5), true, "iPadOS desktop mode");
  assert.equal(isMobileBrowser("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile"), true);
  assert.equal(isMobileBrowser(mac), false);
});

test("wallet list: mainnet signers only, SolPortal itself skipped, Phantom/Solflare/Backpack first", () => {
  const f = (...names: string[]) => Object.fromEntries(names.map((n) => [n, {}]));
  assert.equal(
    isUsableWallet({
      name: "Phantom",
      chains: ["solana:mainnet"],
      features: f("standard:connect", "solana:signTransaction"),
    }),
    true,
  );
  assert.equal(
    isUsableWallet({
      name: "SendOnly",
      chains: ["solana:mainnet"],
      features: f("standard:connect", "solana:signAndSendTransaction"),
    }),
    true,
  );
  assert.equal(
    isUsableWallet({
      name: "SolPortal",
      chains: ["solana:mainnet"],
      features: f("standard:connect", "solana:signTransaction"),
    }),
    false,
  );
  assert.equal(
    isUsableWallet({
      name: "DevnetOnly",
      chains: ["solana:devnet"],
      features: f("standard:connect", "solana:signTransaction"),
    }),
    false,
  );
  assert.equal(
    isUsableWallet({ name: "EvmWallet", chains: ["eip155:1"], features: f("standard:connect") }),
    false,
  );
  assert.equal(
    isUsableWallet({
      name: "NoSign",
      chains: ["solana:mainnet"],
      features: f("standard:connect", "solana:signMessage"),
    }),
    false,
  );
  assert.deepEqual(
    sortWallets([
      { name: "Zeta" },
      { name: "Backpack" },
      { name: "Solflare" },
      { name: "Glow" },
      { name: "Phantom" },
    ]).map((w) => w.name),
    ["Phantom", "Solflare", "Backpack", "Glow", "Zeta"],
  );
});

test("wallet rejection reads plainly", () => {
  assert.equal(
    walletErrorText(new Error("User rejected the request.")),
    "You declined in your wallet. Nothing was sent",
  );
  assert.equal(walletErrorText(new Error("Blockhash not found.")), "Blockhash not found");
});
