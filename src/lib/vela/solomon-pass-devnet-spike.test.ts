// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { Buffer } from "buffer";
import test from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  DEVNET_RPC_URL,
  EXT_NON_TRANSFERABLE,
  MPL_CORE_PROGRAM_ID,
  NON_TRANSFERABLE_MINT_LEN,
  assertDevnetSpikeAllowed,
  badgeState,
  buildCoreBadgeInstruction,
  buildCoreCollectionInstruction,
  buildCoreTransferInstruction,
  buildToken2022BadgeInstructions,
  evaluateMintBudget,
  parseCoreAsset,
  parseToken2022Mint,
} from "@/lib/vela/solomon-pass-devnet-spike";

const payer = Keypair.generate().publicKey;
const holder = Keypair.generate().publicKey;
const recipient = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const collection = Keypair.generate().publicKey;
const asset = Keypair.generate().publicKey;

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

test("token-2022 badge: extension init before mint init, mint 1, revoke authority", () => {
  const { instructions, holderAta, recipientAta } = buildToken2022BadgeInstructions({
    payer,
    mint,
    holder,
    recipient,
    mintRentLamports: 2_039_280,
  });
  assert.equal(instructions.length, 7);
  // createAccount: space is the extension-sized mint length
  assert.equal(instructions[0].data.readBigUInt64LE(4), BigInt(2_039_280));
  assert.equal(instructions[0].data.readBigUInt64LE(12), BigInt(NON_TRANSFERABLE_MINT_LEN));
  // InitializeNonTransferableMint discriminator 32, mint writable
  assert.deepEqual([...instructions[1].data], [32]);
  assert.equal(instructions[1].keys[0].pubkey.toBase58(), mint.toBase58());
  // InitializeMint2: 0 decimals, mint authority payer, freeze authority none
  assert.equal(instructions[2].data[0], 20);
  assert.equal(instructions[2].data[1], 0);
  assert.equal(instructions[2].data[34], 0);
  // mintTo exactly 1 to holder ATA
  assert.equal(instructions[5].data[0], 7);
  assert.equal(instructions[5].data.readBigUInt64LE(1), 1n);
  assert.equal(instructions[5].keys[1].pubkey.toBase58(), holderAta.toBase58());
  // setAuthority MintTokens -> none, last
  assert.deepEqual([...instructions[6].data], [6, 0, 0]);
  assert.notEqual(holderAta.toBase58(), recipientAta.toBase58());
});

test("parseToken2022Mint: revoked authorities, supply 1, NonTransferable TLV", () => {
  const data = Buffer.alloc(NON_TRANSFERABLE_MINT_LEN);
  data.writeBigUInt64LE(1n, 36); // supply
  data[44] = 0; // decimals
  data[45] = 1; // initialized
  data[165] = 1; // AccountType::Mint
  data.writeUInt16LE(EXT_NON_TRANSFERABLE, 166);
  data.writeUInt16LE(0, 168);
  const parsed = parseToken2022Mint(data);
  assert.equal(parsed?.mintAuthority, null);
  assert.equal(parsed?.freezeAuthority, null);
  assert.equal(parsed?.supply, 1n);
  assert.deepEqual(parsed?.extensionTypes, [EXT_NON_TRANSFERABLE]);
  assert.equal(parseToken2022Mint(Buffer.alloc(10)), null);
  const wrongType = Buffer.from(data);
  wrongType[165] = 2; // token account, not a mint
  assert.equal(parseToken2022Mint(wrongType), null);
});

test("core badge: CreateV1 with PermanentFreezeDelegate frozen, authority None", () => {
  const ix = buildCoreBadgeInstruction({
    payer,
    collection,
    asset,
    holder,
    name: "Solomon Pass Tier 1",
    uri: "https://example.invalid/pass.json",
  });
  assert.equal(ix.programId.toBase58(), MPL_CORE_PROGRAM_ID.toBase58());
  assert.equal(ix.keys[0].pubkey.toBase58(), asset.toBase58());
  assert.equal(ix.keys[1].pubkey.toBase58(), collection.toBase58());
  assert.equal(ix.keys[4].pubkey.toBase58(), holder.toBase58());
  // trailing plugin bytes: Some(1) vec-len(1) plugin 5 frozen 1 authority Some(1) None(0)
  assert.deepEqual([...ix.data.subarray(-9)], [1, 1, 0, 0, 0, 5, 1, 1, 0]);
  const col = buildCoreCollectionInstruction({ payer, collection, name: "Solomon Pass", uri: "u" });
  assert.equal(col.data[0], 1);
  assert.equal(col.data[col.data.length - 1], 0); // plugins None
  const transfer = buildCoreTransferInstruction({
    asset,
    collection,
    payer: holder,
    authority: holder,
    newOwner: recipient,
  });
  assert.deepEqual([...transfer.data], [14, 0]);
});

test("parseCoreAsset: owner + collection update authority; malformed fails closed", () => {
  const name = Buffer.from("Solomon Pass Tier 1");
  const uri = Buffer.from("https://example.invalid/pass.json");
  const len = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const data = Buffer.concat([
    Buffer.from([1]),
    holder.toBuffer(),
    Buffer.from([2]), // update authority: Collection
    collection.toBuffer(),
    len(name.length),
    name,
    len(uri.length),
    uri,
  ]);
  const parsed = parseCoreAsset(data);
  assert.equal(parsed?.owner, holder.toBase58());
  assert.equal(parsed?.updateAuthorityKind, "collection");
  assert.equal(parsed?.updateAuthority, collection.toBase58());
  assert.equal(parsed?.name, "Solomon Pass Tier 1");
  assert.equal(parseCoreAsset(Buffer.from([5, 1, 2])), null);
  assert.equal(parseCoreAsset(data.subarray(0, 20)), null);
  assert.equal(new PublicKey(parsed!.owner).toBase58(), holder.toBase58());
});

test("badgeState: holder only when every fact is proved, unknown on any gap", () => {
  assert.equal(
    badgeState({ ownerMatches: true, anchorMatches: true, soulboundProved: true }),
    "holder",
  );
  assert.equal(
    badgeState({ ownerMatches: true, anchorMatches: false, soulboundProved: true }),
    "none",
  );
  assert.equal(
    badgeState({ ownerMatches: null, anchorMatches: true, soulboundProved: true }),
    "unknown",
  );
  assert.equal(
    badgeState({ ownerMatches: true, anchorMatches: true, soulboundProved: null }),
    "unknown",
  );
});

test("mint budget breaker: kill switch, caps, and bad numbers all refuse", () => {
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
  assert.equal(evaluateMintBudget({ ...base, spentLamportsToday: 247_000_000 }).allowed, false);
  assert.equal(evaluateMintBudget({ ...base, mintedToday: Number.NaN }).allowed, false);
  assert.equal(evaluateMintBudget({ ...base, spentLamportsToday: -1 }).allowed, false);
});
