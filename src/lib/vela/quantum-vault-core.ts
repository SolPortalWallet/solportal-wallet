// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Post-quantum vault (devnet beta): the pure, testable core.
 *
 * EXPERIMENTAL, UNAUDITED, DEVNET ONLY.
 *
 * - A Falcon-512 keypair is derived from the Devnet wallet's 32-byte ed25519 *seed* with HKDF-SHA256
 *   and a domain-separated label, so there is nothing new to back up. We use the seed, never the
 *   expanded ed25519 scalar: a quantum attacker who solves the ed25519 discrete log learns the scalar,
 *   but the seed sits behind SHA-512 and stays out of reach, so the Falcon key does too.
 * - SOL sits in a program-owned PDA at ["qvault", sha256(falconPubkey)]. Withdrawals need a Falcon-512
 *   signature over a message that binds cluster, program, vault, recipient, amount and a nonce.
 * - Close uses the same message with action 2 and amount 0: the program sends every lamport (balance
 *   plus rent deposit) to the signed recipient and closes the vault PDA.
 * - Every entry point that talks to a cluster refuses anything but devnet (see assertDevnet*).
 *
 * The on-chain program lives in programs/quantum-vault. Message bytes and account layout here must
 * match it exactly; a Rust test verifies a signature produced by this file (tests/fixtures).
 */
import { Buffer } from "buffer";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

/* ---------------- devnet gate ---------------- */

export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dzF2bD";

export class QuantumVaultNetworkError extends Error {
  constructor(what: string) {
    super(`Post-quantum vault is devnet only. Refused: ${what}`);
    this.name = "QuantumVaultNetworkError";
  }
}

/** Throws unless the cluster name is exactly "devnet". Mainnet, testnet, localnet and typos all refuse. */
export function assertDevnetCluster(cluster: string): asserts cluster is "devnet" {
  if (cluster !== "devnet") throw new QuantumVaultNetworkError(`cluster "${cluster}"`);
}

/** Throws unless the RPC we are talking to reports devnet's genesis hash (catches a mis-pointed RPC). */
export function assertDevnetGenesis(genesisHash: string): void {
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new QuantumVaultNetworkError(genesisHash === MAINNET_GENESIS_HASH ? "mainnet-beta RPC" : `unknown RPC genesis ${genesisHash}`);
  }
}

export { quantumVaultEnabled, quantumVaultProgramId } from "@/lib/vela/quantum-vault-flag";

/* ---------------- key derivation ---------------- */

/** HKDF salt/info. Changing either changes every user's vault key: never edit, add a v2 instead. */
export const QV_HKDF_SALT = "SolPortal/quantum-vault/v1";
export const QV_HKDF_INFO = "falcon-512 keygen seed | devnet";
export const FALCON512_PUBKEY_LEN = 897;
export const FALCON512_SIG_MAX = 666;

const utf8 = (s: string) => new TextEncoder().encode(s);

/** 32-byte ed25519 seed -> 48-byte Falcon keygen seed. */
export function deriveFalconSeed(ed25519Seed: Uint8Array): Uint8Array {
  if (ed25519Seed.length !== 32) throw new Error("expected the 32-byte ed25519 seed");
  return hkdf(sha256, ed25519Seed, utf8(QV_HKDF_SALT), utf8(QV_HKDF_INFO), 48);
}

export type FalconKeys = { publicKey: Uint8Array; secretKey: Uint8Array };

/**
 * Deterministic Falcon-512 keypair from the wallet seed. NOTE: Falcon key generation is
 * implementation-specific (noble's own docs): the same seed can give a different key in another
 * library or version. @noble/post-quantum is pinned to an exact version and a golden-vector test
 * fails CI if derivation ever changes. The vault also stores its pubkey hash on-chain, and the
 * client refuses to sign when the derived key doesn't match the vault it is withdrawing from.
 */
export function deriveVaultKeys(ed25519Seed: Uint8Array): FalconKeys {
  const seed = deriveFalconSeed(ed25519Seed);
  try {
    return falcon512.keygen(seed);
  } finally {
    seed.fill(0);
  }
}

export function pubkeyHash(falconPublicKey: Uint8Array): Uint8Array {
  return sha256(falconPublicKey);
}

export function vaultAddress(programId: PublicKey, falconPublicKey: Uint8Array): PublicKey {
  return PublicKey.findProgramAddressSync([utf8("qvault"), pubkeyHash(falconPublicKey)], programId)[0];
}

/* ---------------- signed message ---------------- */

export const QV_DOMAIN = "SOLPORTAL_QVAULT_V1";
export const QV_CLUSTER_DEVNET = 1;
export const QV_ACTION_WITHDRAW = 1;
export const QV_ACTION_CLOSE = 2;

function u64le(n: bigint): Uint8Array {
  if (n < 0n || n > 0xffff_ffff_ffff_ffffn) throw new Error("u64 out of range");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

/** Must match `withdraw_message` in programs/quantum-vault/src/lib.rs byte for byte. */
export function withdrawMessage(input: {
  action: number;
  programId: PublicKey;
  vault: PublicKey;
  recipient: PublicKey;
  lamports: bigint;
  nonce: bigint;
}): Uint8Array {
  const parts = [
    utf8(QV_DOMAIN),
    Uint8Array.of(QV_CLUSTER_DEVNET),
    Uint8Array.of(input.action),
    input.programId.toBytes(),
    input.vault.toBytes(),
    input.recipient.toBytes(),
    u64le(input.lamports),
    u64le(input.nonce),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * The bytes a Close signs: action 2, amount 0 (the program sweeps everything, so no amount is bound),
 * the vault's current nonce. Mirrors `withdraw(.., ACTION_CLOSE, 0, ..)` in the Rust program.
 */
export function closeMessage(input: { programId: PublicKey; vault: PublicKey; recipient: PublicKey; nonce: bigint }): Uint8Array {
  return withdrawMessage({ action: QV_ACTION_CLOSE, programId: input.programId, vault: input.vault, recipient: input.recipient, lamports: 0n, nonce: input.nonce });
}

/** Falcon-512 compressed signature (header 0x39, variable length <= 666). Randomised per call by design. */
export function signMessage(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  const sig = falcon512.sign(message, secretKey);
  if (sig.length > FALCON512_SIG_MAX || sig[0] !== 0x39) throw new Error("unexpected Falcon-512 signature format");
  return sig;
}

export function verifyMessage(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return falcon512.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

/* ---------------- vault account ---------------- */

export const VAULT_LEN = 1080;
const DISC = "QVAULTv1";

export type VaultState = { nonce: bigint; pubkeyHash: Uint8Array; bump: number };

export function parseVault(data: Uint8Array): VaultState | null {
  if (data.length !== VAULT_LEN) return null;
  if (new TextDecoder().decode(data.subarray(0, 8)) !== DISC) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { bump: data[9]!, nonce: view.getBigUint64(16, true), pubkeyHash: data.slice(24, 56) };
}

/* ---------------- instructions ---------------- */

export function openIx(programId: PublicKey, payer: PublicKey, falconPublicKey: Uint8Array): TransactionInstruction {
  if (falconPublicKey.length !== FALCON512_PUBKEY_LEN) throw new Error("bad Falcon-512 public key");
  const data = new Uint8Array(1 + FALCON512_PUBKEY_LEN);
  data[0] = 0;
  data.set(falconPublicKey, 1);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: vaultAddress(programId, falconPublicKey), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

function sigBlock(signature: Uint8Array): Uint8Array {
  const out = new Uint8Array(2 + signature.length);
  new DataView(out.buffer).setUint16(0, signature.length, true);
  out.set(signature, 2);
  return out;
}

export function withdrawIx(programId: PublicKey, vault: PublicKey, recipient: PublicKey, lamports: bigint, signature: Uint8Array): TransactionInstruction {
  const sb = sigBlock(signature);
  const data = new Uint8Array(1 + 8 + sb.length);
  data[0] = 1;
  data.set(u64le(lamports), 1);
  data.set(sb, 9);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}

/** Tag 2 Close: sig_len u16 LE + signature. Sends every lamport to `recipient` and closes the vault. */
export function closeIx(programId: PublicKey, vault: PublicKey, recipient: PublicKey, signature: Uint8Array): TransactionInstruction {
  const sb = sigBlock(signature);
  const data = new Uint8Array(1 + sb.length);
  data[0] = 2;
  data.set(sb, 1);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}
