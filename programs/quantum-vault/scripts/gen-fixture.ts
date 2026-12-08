// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Writes programs/quantum-vault/tests/fixtures/ts-client.json: a Falcon-512 key derived exactly as the
 * app does, plus a signed withdraw message. The Rust test verifies it with the on-chain verifier.
 * Run: npm run qvault:fixture
 */
import { writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { QV_ACTION_WITHDRAW, deriveVaultKeys, pubkeyHash, signMessage, vaultAddress, withdrawMessage } from "@/lib/vela/quantum-vault-core";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const seed = new Uint8Array(32).map((_, i) => i + 1); // test-only seed, never a real wallet
const keys = deriveVaultKeys(seed);
const programId = new PublicKey("11111111111111111111111111111112"); // placeholder id; any 32 bytes work for the test
const recipient = new PublicKey(new Uint8Array(32).fill(7));
const vault = vaultAddress(programId, keys.publicKey);
const lamports = 123_456_789n;
const nonce = 3n;
const message = withdrawMessage({ action: QV_ACTION_WITHDRAW, programId, vault, recipient, lamports, nonce });
const signature = signMessage(keys.secretKey, message);
const out = {
  note: "Test vector only. Seed is 0x01..0x20; never a real wallet.",
  publicKey: hex(keys.publicKey),
  pubkeyHash: hex(pubkeyHash(keys.publicKey)),
  programId: hex(programId.toBytes()),
  recipient: hex(recipient.toBytes()),
  vault: hex(vault.toBytes()),
  lamports: Number(lamports),
  nonce: Number(nonce),
  message: hex(message),
  signature: hex(signature),
};
writeFileSync(new URL("../tests/fixtures/ts-client.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("pubkeyHash", out.pubkeyHash, "sigLen", signature.length);
