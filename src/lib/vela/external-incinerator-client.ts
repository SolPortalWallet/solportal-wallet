// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Sends a reviewed Incinerator run with an outside wallet doing the signing. Mirrors
 * sendIncineration (mainnet-incinerator-client.ts): per batch, a fresh blockhash right before
 * signing, rebuilt with the reviewed compute budget, re-checked, then landed through /api/rpc
 * with rebroadcast + polling. Stops at the first failure.
 */
import { base58Encode } from "@/lib/vela/crypto";
import { awaitWalletSent, landSigned, mainnetConnection } from "@/lib/vela/mainnet";
import type { PreparedIncineration } from "@/lib/vela/mainnet-incinerator-client";
import { buildExternalBatch, verifyWalletSigned } from "@/lib/vela/external-incinerator";
import type { ExternalSigner } from "@/lib/vela/external-wallets";

export async function sendIncinerationExternal(
  owner: string,
  prepared: PreparedIncineration,
  feeWallet: string,
  signer: ExternalSigner,
  onProgress: (index: number, state: { sig?: string; done?: boolean; error?: string }) => void,
): Promise<string[]> {
  if (!signer.signTransaction && !signer.signAndSend)
    throw new Error("This wallet can't sign Solana transactions here. Nothing was sent.");
  const conn = mainnetConnection();
  const sigs: string[] = [];
  for (let i = 0; i < prepared.batches.length; i++) {
    const { plan, budget } = prepared.batches[i]!;
    try {
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
      const built = buildExternalBatch(
        owner,
        plan,
        feeWallet,
        blockhash,
        lastValidBlockHeight,
        budget,
      );
      let sig: string;
      if (signer.signTransaction) {
        const signed = await signer.signTransaction(built.wire);
        const tx = verifyWalletSigned(signed, built, owner);
        sig = await landSigned(tx.serialize(), lastValidBlockHeight, (s) =>
          onProgress(i, { sig: s }),
        );
      } else {
        const raw = await signer.signAndSend!(built.wire);
        sig = await awaitWalletSent(base58Encode(raw), lastValidBlockHeight, (s) =>
          onProgress(i, { sig: s }),
        );
      }
      sigs.push(sig);
      onProgress(i, { sig, done: true });
    } catch (e) {
      onProgress(i, { error: walletErrorText(e) });
      throw e;
    }
  }
  return sigs;
}

/** Readable line for wallet rejections and the usual wallet errors. */
export function walletErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/reject|denied|declin|cancel/i.test(msg))
    return "You declined in your wallet. Nothing was sent";
  return msg.replace(/\.$/, "");
}
