import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { signMessage } from "../src/shared/sign.ts";

// RFC 8032 section 7.1 known-answer vectors (TEST 2 and TEST 3). Public test keys; never hold funds.
// Pins signMessage's output byte-for-byte so a @noble/curves upgrade can't silently change signatures.
const VECTORS = [
  {
    name: "RFC 8032 TEST 2",
    seed: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
    pub: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    msg: "72",
    sig: "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
  },
  {
    name: "RFC 8032 TEST 3",
    seed: "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
    pub: "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
    msg: "af82",
    sig: "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
  },
];

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const bytes = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

for (const v of VECTORS) {
  test(`signMessage matches the ${v.name} known-answer signature`, () => {
    const kp = Keypair.fromSeed(bytes(v.seed));
    assert.equal(hex(kp.publicKey.toBytes()), v.pub);
    assert.equal(hex(signMessage(bytes(v.msg), kp)), v.sig);
  });

  test(`@noble/curves/ed25519.js derives and verifies the ${v.name} vector`, () => {
    assert.equal(hex(ed25519.getPublicKey(bytes(v.seed))), v.pub);
    assert.ok(ed25519.verify(bytes(v.sig), bytes(v.msg), bytes(v.pub)));
    assert.ok(!ed25519.verify(bytes(v.sig), bytes("00"), bytes(v.pub)));
  });
}
