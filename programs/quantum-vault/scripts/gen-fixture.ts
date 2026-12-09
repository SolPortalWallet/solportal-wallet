// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Writes programs/quantum-vault/tests/fixtures/ts-client.json: a Falcon-512 key derived exactly as the
 * app does, plus signed messages. The Rust tests verify them with the on-chain verifier:
 * - the top-level message/signature (one withdraw) proves TS and Rust sign the same bytes;
 * - `cases` drive the H5 replay tests: signatures from generation 1 must not verify after a
 *   Close + reopen (generation 2), expired ones must be refused, normal withdraw/close must pass.
 * Run: npm run qvault:fixture
 */
import { writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  QV_ACTION_CLOSE,
  QV_ACTION_WITHDRAW,
  QV_CLOSE_ALL,
  deriveVaultKeys,
  pubkeyHash,
  signMessage,
  vaultAddress,
  withdrawMessage,
} from "@/lib/vela/quantum-vault-core";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const seed = new Uint8Array(32).map((_, i) => i + 1); // test-only seed, never a real wallet
const keys = deriveVaultKeys(seed);
const programId = new PublicKey("11111111111111111111111111111112"); // placeholder id; any 32 bytes work for the test
const recipient = new PublicKey(new Uint8Array(32).fill(7));
const vault = vaultAddress(programId, keys.publicKey);
const lamports = 123_456_789n;
const nonce = 3n;
const generation = 1n;
const expirySlot = 1_000n;
const message = withdrawMessage({ action: QV_ACTION_WITHDRAW, programId, vault, recipient, lamports, nonce, generation, expirySlot });
const signature = signMessage(keys.secretKey, message);

type Case = { name: string; action: number; lamports: bigint; nonce: bigint; generation: bigint; expirySlot: bigint };
const cases: Case[] = [
  // Life 1 of the vault (generation 1).
  { name: "g1_withdraw_n0", action: QV_ACTION_WITHDRAW, lamports: 500_000_000n, nonce: 0n, generation: 1n, expirySlot: 1_000n },
  { name: "g1_close_exact_n1", action: QV_ACTION_CLOSE, lamports: 1_508_407_680n, nonce: 1n, generation: 1n, expirySlot: 1_000n },
  // Life 2 (after Close + reopen): nonce is back to 0, generation is 2.
  { name: "g2_withdraw_n0", action: QV_ACTION_WITHDRAW, lamports: 500_000_000n, nonce: 0n, generation: 2n, expirySlot: 2_000n },
  { name: "g2_close_all_n1", action: QV_ACTION_CLOSE, lamports: QV_CLOSE_ALL, nonce: 1n, generation: 2n, expirySlot: 2_000n },
];

const out = {
  note: "Test vector only. Seed is 0x01..0x20; never a real wallet.",
  publicKey: hex(keys.publicKey),
  pubkeyHash: hex(pubkeyHash(keys.publicKey)),
  programId: hex(programId.toBytes()),
  recipient: hex(recipient.toBytes()),
  vault: hex(vault.toBytes()),
  lamports: Number(lamports),
  nonce: Number(nonce),
  generation: Number(generation),
  expirySlot: Number(expirySlot),
  message: hex(message),
  signature: hex(signature),
  cases: cases.map((c) => ({
    name: c.name,
    action: c.action,
    // u64 as a decimal string (CLOSE_ALL doesn't fit a JSON number).
    lamports: c.lamports.toString(),
    nonce: Number(c.nonce),
    generation: Number(c.generation),
    expirySlot: Number(c.expirySlot),
    signature: hex(signMessage(keys.secretKey, withdrawMessage({ action: c.action, programId, vault, recipient, lamports: c.lamports, nonce: c.nonce, generation: c.generation, expirySlot: c.expirySlot }))),
  })),
};
writeFileSync(new URL("../tests/fixtures/ts-client.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("pubkeyHash", out.pubkeyHash, "sigLen", signature.length, "cases", cases.length);
