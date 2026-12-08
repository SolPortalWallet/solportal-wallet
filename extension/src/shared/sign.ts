// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { Keypair } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { decodeTx } from "./summary.ts";
import { assertSafeMessage } from "./tx-risk.ts";

/** Sign a wire-format legacy or v0 transaction; refuses if this key is not a required signer. */
export function signTx(bytes: Uint8Array, kp: Keypair): Uint8Array {
  const tx = decodeTx(bytes);
  const signerIndex = tx.message.staticAccountKeys.findIndex((k) => k.equals(kp.publicKey));
  if (signerIndex < 0 || signerIndex >= tx.message.header.numRequiredSignatures) {
    throw new Error("Transaction does not require this wallet's signature");
  }
  tx.sign([kp]);
  return tx.serialize();
}

/**
 * Sign an off-chain message. Refuses bytes that parse as a Solana transaction or message: an
 * ed25519 signature over those bytes would be a valid transaction signature (wallet drain).
 */
export function signMessage(message: Uint8Array, kp: Keypair): Uint8Array {
  assertSafeMessage(message);
  return ed25519.sign(message, kp.secretKey.slice(0, 32));
}
