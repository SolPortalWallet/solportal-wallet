import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { DEVNET_CHAIN, ERR, INPAGE_TAG, isDappParams, isInpageRequest, isKnownChain, MAINNET_CHAIN } from "../src/shared/protocol.ts";
import { decodeTx, parseTokenAccount } from "../src/shared/summary.ts";
import { signTx } from "../src/shared/sign.ts";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k"; // any 32-byte base58 value works as a blockhash offline

test("known chains are mainnet and devnet; others are unknown", () => {
  assert.equal(isKnownChain(DEVNET_CHAIN), true);
  assert.equal(isKnownChain(MAINNET_CHAIN), true);
  assert.equal(isKnownChain(undefined), true);
  assert.equal(isKnownChain("solana:testnet"), false);
  assert.equal(isKnownChain("eip155:1"), false);
  assert.equal(ERR.UNSUPPORTED_CHAIN.code, 4901);
  assert.equal(ERR.USER_REJECTED.code, 4001);
});

test("request validation rejects junk", () => {
  assert.ok(isDappParams({ method: "standard:connect" }));
  assert.ok(isDappParams({ method: "solana:signTransaction", transactions: ["AA=="] }));
  assert.equal(isDappParams({ method: "eth_sendTransaction" }), false);
  assert.equal(isDappParams({ method: "solana:signTransaction", transactions: [] }), false);
  assert.equal(isDappParams({ method: "solana:signMessage", message: 5 }), false);
  assert.equal(isDappParams({ method: "standard:connect", chain: 1 }), false);
  assert.ok(isInpageRequest({ tag: INPAGE_TAG, id: "1", params: { method: "standard:disconnect" } }));
  assert.equal(isInpageRequest({ tag: "other", id: "1", params: { method: "standard:disconnect" } }), false);
});

test("legacy transactions decode and sign", () => {
  const kp = Keypair.generate();
  const to = Keypair.generate().publicKey;
  const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BH }).add(
    SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: 1000 }),
  );
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const decoded = decodeTx(bytes);
  assert.equal(decoded.version, "legacy");
  const signed = Transaction.from(signTx(bytes, kp));
  assert.ok(signed.verifySignatures());
});

test("v0 transactions with an address lookup table decode, resolve and sign", () => {
  const kp = Keypair.generate();
  const lookupKeys = [Keypair.generate().publicKey, Keypair.generate().publicKey];
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: lookupKeys },
  });
  const msg = new TransactionMessage({
    payerKey: kp.publicKey,
    recentBlockhash: BH,
    instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: lookupKeys[1]!, lamports: 5000 })],
  }).compileToV0Message([table]);
  const bytes = new VersionedTransaction(msg).serialize();
  const decoded = decodeTx(bytes);
  assert.equal(decoded.version, 0);
  assert.equal(decoded.message.addressTableLookups.length, 1);
  const keys = decoded.message.getAccountKeys({ addressLookupTableAccounts: [table] });
  assert.ok(keys.accountKeysFromLookups?.writable.some((k) => k.equals(lookupKeys[1]!)));
  const signed = VersionedTransaction.deserialize(signTx(bytes, kp));
  assert.notDeepEqual(Array.from(signed.signatures[0]!), new Array(64).fill(0));
});

test("signTx refuses a transaction this wallet is not asked to sign", () => {
  const payer = Keypair.generate();
  const other = Keypair.generate();
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: BH }).add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: other.publicKey, lamports: 1 }),
  );
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  assert.throws(() => signTx(bytes, other), /does not require/);
});

test("SPL token account layout parsing", () => {
  const mint = Keypair.generate().publicKey;
  const owner = Keypair.generate().publicKey;
  const data = new Uint8Array(165);
  data.set(mint.toBytes(), 0);
  data.set(owner.toBytes(), 32);
  new DataView(data.buffer).setBigUint64(64, 123456789n, true);
  const parsed = parseTokenAccount(data);
  assert.deepEqual(parsed, { mint: mint.toBase58(), owner: owner.toBase58(), amount: 123456789n });
  assert.equal(parseTokenAccount(new Uint8Array(10)), null);
  void PublicKey;
});
