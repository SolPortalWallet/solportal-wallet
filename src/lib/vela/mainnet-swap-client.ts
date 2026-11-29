/**
 * Client side of Mainnet Swap (beta): ask /api/swap-build for the unsigned transaction, check it,
 * simulate it through /api/rpc and work out everything the confirm screen shows. Signing happens
 * only in sendPreparedSwap, after the swipe.
 */
import { Buffer } from "buffer";
import { VersionedTransaction } from "@solana/web3.js";
import { summarizeTx, type TxSummary } from "../../../extension/src/shared/summary.ts";
import { LAMPORTS } from "@/lib/vela/mainnet-core";
import { mainnetConnection, signAndSendVersioned } from "@/lib/vela/mainnet";
import { platformFeeRaw, swapCapCheck, TOKEN_ACCOUNT_RENT, type SwapBuildResponse, type SwapCapResult } from "@/lib/vela/mainnet-swap";
import { PublicKey } from "@solana/web3.js";

export type PreparedSwap = {
  build: SwapBuildResponse;
  tx: VersionedTransaction;
  summary: TxSummary;
  cap: SwapCapResult;
  feeRaw: bigint;
  networkFeeLamports: number;
  /** Rent paid once for the fee wallet's token account when this swap creates it. */
  setupRentLamports: number;
  /** Simulated SOL leaving the wallet, excluding the network fee (null when simulation failed). */
  simulatedOutflowLamports: number | null;
  preparedAt: number;
};

export async function prepareMainnetSwap(args: {
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
  user: string;
  solPriceUsd: number | null;
}): Promise<PreparedSwap> {
  const res = await fetch("/api/swap-build", {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ inputMint: args.inputMint, outputMint: args.outputMint, amount: args.amountRaw, slippageBps: args.slippageBps, userPublicKey: args.user }),
  });
  const body = (await res.json().catch(() => null)) as (SwapBuildResponse & { error?: string }) | null;
  if (!res.ok || !body?.transaction) throw new Error(body?.error ?? "Couldn't build the swap right now.");

  const bytes = Buffer.from(body.transaction, "base64");
  const tx = VersionedTransaction.deserialize(bytes);
  const user = new PublicKey(args.user);
  // Never trust the builder blindly: our wallet pays, nobody else signs, and it's the pair we asked for.
  if (!tx.message.staticAccountKeys[0]?.equals(user)) throw new Error("The swap came back with the wrong fee payer. Nothing was signed.");
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("The swap needs an extra signer. Nothing was signed.");
  if (body.quote.inputMint !== args.inputMint || body.quote.outputMint !== args.outputMint || body.quote.inAmount !== args.amountRaw) {
    throw new Error("The swap came back for a different pair or amount. Nothing was signed.");
  }

  const summary = await summarizeTx(mainnetConnection(), bytes, user, "mainnet");
  const networkFeeLamports = summary.simulation.ok ? Math.round(summary.simulation.feeSol * LAMPORTS) : 0;
  const simulatedOutflowLamports = summary.simulation.ok ? Math.max(0, Math.round(-(summary.simulation.solDelta + summary.simulation.feeSol) * LAMPORTS)) : null;
  const feeRaw = platformFeeRaw(body.fee, body.feeBps, body.quote.inAmount, body.quote.platformFeeAmount);
  const cap = swapCapCheck({
    inputMint: body.quote.inputMint,
    outputMint: body.quote.outputMint,
    inAmount: body.quote.inAmount,
    outAmount: body.quote.outAmount,
    feeRaw,
    feeSide: body.fee?.side ?? null,
    swapUsdValue: body.quote.swapUsdValue,
    solPriceUsd: args.solPriceUsd,
    simulatedOutflowLamports,
  });
  return {
    build: body,
    tx,
    summary,
    cap,
    feeRaw,
    networkFeeLamports,
    setupRentLamports: body.createsFeeAccount ? TOKEN_ACCOUNT_RENT : 0,
    simulatedOutflowLamports,
    preparedAt: Date.now(),
  };
}

/** Signs the exact simulated transaction in memory and sends it once; resolves when confirmed. */
export async function sendPreparedSwap(p: PreparedSwap, onSent?: (sig: string) => void): Promise<string> {
  if (!p.summary.simulation.ok) throw new Error("The simulation failed, so this swap wasn't sent.");
  if (!p.cap.ok) throw new Error(p.cap.reason);
  return signAndSendVersioned(
    p.tx,
    p.build.lastValidBlockHeight,
    () => {
      // Cap re-check right before signing (the swipe could come long after the review).
      if (!p.cap.ok) throw new Error(p.cap.reason);
    },
    onSent,
  );
}
