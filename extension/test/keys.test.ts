import { test } from "node:test";
import assert from "node:assert/strict";
import { HDKey } from "micro-ed25519-hdkey";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  isValidMnemonic,
  keypairFromBase58,
  keypairFromMnemonic,
  keypairFromStored,
  newMnemonic,
  secretKeyToBase58,
  SOLANA_PATH,
} from "../src/shared/keys.ts";
import { signMessage } from "../src/shared/sign.ts";
import { WORDLIST as DEMO_WORDLIST } from "../../src/lib/vela/crypto.ts";

// Public BIP39 test mnemonic (all-zero entropy). Never holds funds; never used for real keys.
const TEST_PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
// Address Phantom / Solflare / `solana-keygen pubkey prompt:// --derivation-path m/44'/501'/0'/0'` derive for it.
const TEST_ADDRESS = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";

test("SLIP-0010 ed25519 test vector 1 (spec) through the HD library", () => {
  const master = HDKey.fromMasterSeed("000102030405060708090a0b0c0d0e0f");
  assert.equal(Buffer.from(master.privateKey).toString("hex"), "2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7");
  assert.equal(
    Buffer.from(master.derive("m/0'").privateKey).toString("hex"),
    "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3",
  );
});

test("BIP39 known vector on m/44'/501'/0'/0' gives the expected Solana address", () => {
  assert.equal(SOLANA_PATH, "m/44'/501'/0'/0'");
  assert.equal(keypairFromMnemonic(TEST_PHRASE).publicKey.toBase58(), TEST_ADDRESS);
  // whitespace / case normalisation
  assert.equal(keypairFromMnemonic(`  ${TEST_PHRASE.toUpperCase().replace(/ /g, "   ")} `).publicKey.toBase58(), TEST_ADDRESS);
});

test("restore: phrase and exported private key give the same address", () => {
  const fromPhrase = keypairFromMnemonic(TEST_PHRASE);
  const exported = secretKeyToBase58(fromPhrase);
  const fromKey = keypairFromBase58(exported);
  assert.equal(fromKey.publicKey.toBase58(), TEST_ADDRESS);
  assert.deepEqual(Array.from(fromKey.secretKey), Array.from(fromPhrase.secretKey));
  assert.equal(keypairFromStored({ kind: "mnemonic", phrase: TEST_PHRASE }).publicKey.toBase58(), TEST_ADDRESS);
  assert.equal(keypairFromStored({ kind: "secretKey", secretKey: exported }).publicKey.toBase58(), TEST_ADDRESS);
});

test("import: 32-byte base58 seed also accepted; garbage rejected", () => {
  const kp = Keypair.generate();
  const seed = kp.secretKey.slice(0, 32);
  const { base58Encode } = { base58Encode: (b: Uint8Array) => new PublicKey(b).toBase58() };
  assert.equal(keypairFromBase58(base58Encode(seed)).publicKey.toBase58(), kp.publicKey.toBase58());
  assert.throws(() => keypairFromBase58("not-base58-0OIl"));
  assert.throws(() => keypairFromBase58("abc"));
});

test("new mnemonics are real 12-word BIP39 phrases, unique, and derive valid keys", () => {
  const a = newMnemonic();
  const b = newMnemonic();
  assert.equal(a.split(" ").length, 12);
  assert.notEqual(a, b);
  assert.ok(isValidMnemonic(a));
  assert.ok(PublicKey.isOnCurve(keypairFromMnemonic(a).publicKey.toBytes()));
});

test("the web app's DEMO wordlist phrases are rejected as recovery phrases", () => {
  const demo = DEMO_WORDLIST.slice(0, 12).join(" ");
  assert.equal(isValidMnemonic(demo), false);
  assert.throws(() => keypairFromMnemonic(demo));
  assert.equal(isValidMnemonic(TEST_PHRASE.replace(/about$/, "abandon")), false, "bad checksum");
});

test("signMessage produces a valid ed25519 signature for the wallet key", () => {
  const kp = keypairFromMnemonic(TEST_PHRASE);
  const msg = new TextEncoder().encode("Sign in to example.com on devnet");
  const sig = signMessage(msg, kp);
  assert.equal(sig.length, 64);
  assert.ok(ed25519.verify(sig, msg, kp.publicKey.toBytes()));
});
