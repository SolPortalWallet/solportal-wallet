// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import {
  DEVNET_RPC_URL,
  EXT_NON_TRANSFERABLE,
  NON_TRANSFERABLE_MINT_LEN,
  assertDevnetSpikeAllowed,
  badgeState,
  buildBronzeBadgeInstructions,
  buildBronzeTransferInstruction,
  evaluateMintBudget,
  parseToken2022Mint,
  transferProofValid,
} from "@/lib/vela/solomon-pass-bronze-mint";

const payer = Keypair.generate().publicKey;
const holder = Keypair.generate().publicKey;
const recipient = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

test("gate: only exact devnet RPC with opt-in, never production", () => {
  assert.doesNotThrow(() =>
    assertDevnetSpikeAllowed({ rpcUrl: DEVNET_RPC_URL, optIn: "1", nodeEnv: "development" }),
  );
  for (const bad of [
    { rpcUrl: "https://api.mainnet-beta.solana.com", optIn: "1", nodeEnv: "development" },
    { rpcUrl: DEVNET_RPC_URL, optIn: undefined, nodeEnv: "development" },
    { rpcUrl: DEVNET_RPC_URL, optIn: "yes", nodeEnv: "development" },
    { rpcUrl: DEVNET_RPC_URL, optIn: "1", nodeEnv: "production" },
    { rpcUrl: "https://api.devnet.solana.com.evil.example", optIn: "1", nodeEnv: "development" },
  ]) {
    assert.throws(() => assertDevnetSpikeAllowed(bad));
  }
});

test("bronze badge: extension init before mint init, mint 1, revoke authority", () => {
  const { instructions, recipientAta } = buildBronzeBadgeInstructions({
    payer,
    mint,
    holder,
    recipient,
    mintRentLamports: 767_350,
  });
  assert.equal(instructions.length, 7);
  assert.ok(recipientAta);
  // createAccount: rent + extension-sized mint length
  assert.equal(instructions[0].data.readBigUInt64LE(4), 767_350n);
  assert.equal(instructions[0].data.readBigUInt64LE(12), BigInt(NON_TRANSFERABLE_MINT_LEN));
  // InitializeNonTransferableMint discriminator 32 comes before InitializeMint2 (20)
  assert.deepEqual([...instructions[1].data], [32]);
  assert.equal(instructions[2].data[0], 20);
  assert.equal(instructions[2].data[1], 0); // 0 decimals
  assert.equal(instructions[2].data[34], 0); // freeze authority: none
  // MintTo exactly 1, then SetAuthority revoke mint authority (type 0, none)
  assert.equal(instructions[5].data[0], 7);
  assert.equal(instructions[5].data.readBigUInt64LE(1), 1n);
  assert.deepEqual([...instructions[6].data], [6, 0, 0]);
});

test("bronze badge without recipient (production shape) has 6 instructions", () => {
  const { instructions, recipientAta } = buildBronzeBadgeInstructions({
    payer,
    mint,
    holder,
    mintRentLamports: 767_350,
  });
  assert.equal(instructions.length, 6);
  assert.equal(recipientAta, null);
});

test("transfer instruction is TransferChecked 1, 0 decimals, holder signer", () => {
  const { holderAta, recipientAta } = buildBronzeBadgeInstructions({
    payer,
    mint,
    holder,
    recipient,
    mintRentLamports: 767_350,
  });
  assert.ok(recipientAta);
  const ix = buildBronzeTransferInstruction({ holderAta, mint, recipientAta, holder });
  assert.equal(ix.data[0], 12);
  assert.equal(ix.data.readBigUInt64LE(1), 1n);
  assert.equal(ix.data[9], 0);
  assert.equal(ix.keys[3].pubkey.toBase58(), holder.toBase58());
  assert.equal(ix.keys[3].isSigner, true);
});

test("parseToken2022Mint reads the proved devnet shape, fails closed on garbage", () => {
  const data = Buffer.alloc(NON_TRANSFERABLE_MINT_LEN);
  data.writeUInt32LE(0, 0); // mint authority: none (revoked)
  data.writeBigUInt64LE(1n, 36); // supply 1
  data[44] = 0; // decimals
  data[45] = 1; // initialized
  data.writeUInt32LE(0, 46); // freeze authority: none
  data[165] = 1; // AccountType::Mint
  data.writeUInt16LE(EXT_NON_TRANSFERABLE, 166);
  data.writeUInt16LE(0, 168);
  const parsed = parseToken2022Mint(data);
  assert.ok(parsed);
  assert.equal(parsed.mintAuthority, null);
  assert.equal(parsed.freezeAuthority, null);
  assert.equal(parsed.supply, 1n);
  assert.deepEqual(parsed.extensionTypes, [EXT_NON_TRANSFERABLE]);
  assert.equal(parseToken2022Mint(Buffer.alloc(10)), null);
  const badType = Buffer.from(data);
  badType[165] = 2;
  assert.equal(parseToken2022Mint(badType), null);
});

test("transfer proof: funded holder + Custom 37 only; unfunded holder never proves", () => {
  const err = { InstructionError: [0, { Custom: 37 }] };
  const logs = ["Program log: Transfer is disabled for this mint"];
  assert.equal(
    transferProofValid({ holderBalanceLamports: 10_000_000, error: err, logs }),
    true,
  );
  // PR #483 flaw regression: unfunded fee payer failing proves nothing.
  assert.equal(transferProofValid({ holderBalanceLamports: 0, error: err, logs }), false);
  assert.equal(
    transferProofValid({ holderBalanceLamports: 10_000_000, error: null, logs }),
    false,
  );
  assert.equal(
    transferProofValid({
      holderBalanceLamports: 10_000_000,
      error: { InstructionError: [0, { Custom: 1 }] },
      logs,
    }),
    false,
  );
  assert.equal(
    transferProofValid({ holderBalanceLamports: 10_000_000, error: err, logs: [] }),
    false,
  );
});

test("badgeState fails closed to unknown on any missing fact", () => {
  assert.equal(
    badgeState({ ownerMatches: true, anchorMatches: true, soulboundProved: true }),
    "holder",
  );
  assert.equal(
    badgeState({ ownerMatches: true, anchorMatches: true, soulboundProved: null }),
    "unknown",
  );
  assert.equal(
    badgeState({ ownerMatches: false, anchorMatches: true, soulboundProved: true }),
    "none",
  );
});

test("mint budget breaker: kill switch, daily cap, lamport cap, bad numbers", () => {
  const base = {
    killSwitch: false,
    mintedToday: 0,
    spentLamportsToday: 0,
    estimatedLamportsPerMint: 3_500_000,
    dailyMintCap: 50,
    dailyLamportCap: 250_000_000,
  };
  assert.equal(evaluateMintBudget(base).allowed, true);
  assert.equal(evaluateMintBudget({ ...base, killSwitch: true }).allowed, false);
  assert.equal(evaluateMintBudget({ ...base, mintedToday: 50 }).allowed, false);
  assert.equal(
    evaluateMintBudget({ ...base, spentLamportsToday: 249_000_000 }).allowed,
    false,
  );
  assert.equal(evaluateMintBudget({ ...base, mintedToday: Number.NaN }).allowed, false);
});
