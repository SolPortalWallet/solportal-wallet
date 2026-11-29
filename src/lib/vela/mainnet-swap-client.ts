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
import {
  pickFeeMint,
  platformFeeRaw,
  swapCapCheck,
  SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS,
  TOKEN_ACCOUNT_RENT,
  WSOL_MINT,
  type SwapBuildResponse,
  type SwapCapResult,
} from "@/lib/vela/mainnet-swap";
import { findAssociatedTokenAddress, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { PublicKey } from "@solana/web3.js";

export type PreparedSwap = {
  build: SwapBuildResponse;
  tx: VersionedTransaction;
  summary: TxSummary;
  cap: SwapCapResult;
  feeRaw: bigint;
  networkFeeLamports: number;
  /** True when the network fee is an estimate (the simulation failed, so its exact fee is unknown). */
  networkFeeEstimated: boolean;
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
  let networkFeeLamports = summary.simulation.ok ? Math.round(summary.simulation.feeSol * LAMPORTS) : 0;
  let networkFeeEstimated = false;
  if (!summary.simulation.ok) {
    // Still show what the fee would be: the cluster's fee for this exact message, else our upper bound.
    networkFeeEstimated = true;
    try {
      const r = await mainnetConnection().getFeeForMessage(tx.message, "confirmed");
      networkFeeLamports = typeof r.value === "number" && r.value > 0 ? r.value : SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS;
    } catch {
      networkFeeLamports = SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS;
    }
  }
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
    networkFeeEstimated,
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

export type SwapAccountState = {
  /** Rent for SolPortal's fee account if this pair's fee account doesn't exist yet. */
  feeAccountSetupLamports: number;
  /** Rent for the user's output token account if it doesn't exist yet. */
  outputAtaRentLamports: number;
  /** Rent Jupiter holds briefly for the wSOL wrap account (SOL on either side, no wSOL account yet). */
  wsolTempRentLamports: number;
};

/**
 * Which token accounts this swap would have to open, read before quoting (read-only RPC, no key).
 * Matches swap-build: fee account = fee wallet's classic-SPL ATA of the treasury mint; Jupiter uses
 * the user's ATA of the output mint and wraps / unwraps SOL through the user's wSOL ATA.
 */
export async function swapAccountState(
  user: string,
  inputMint: string,
  outputMint: string,
): Promise<SwapAccountState> {
  const c = mainnetConnection();
  const fee = pickFeeMint(inputMint, outputMint);
  const solSide = inputMint === WSOL_MINT || outputMint === WSOL_MINT;
  const outIsSol = outputMint === WSOL_MINT;
  let outProgram = TOKEN_PROGRAM_ID;
  if (!outIsSol) {
    const mintInfo = await c.getAccountInfo(new PublicKey(outputMint), "confirmed");
    if (mintInfo) outProgram = mintInfo.owner.toBase58();
  }
  const feeAta = fee
    ? findAssociatedTokenAddress(feeWalletAddress(), fee.mint, TOKEN_PROGRAM_ID)
    : null;
  const outAta = outIsSol ? null : findAssociatedTokenAddress(user, outputMint, outProgram);
  const wsolAta = solSide ? findAssociatedTokenAddress(user, WSOL_MINT, TOKEN_PROGRAM_ID) : null;
  const keys = [feeAta, outAta, wsolAta];
  const present = keys.filter((k): k is string => Boolean(k));
  const infos = present.length
    ? await c.getMultipleAccountsInfo(
        present.map((k) => new PublicKey(k)),
        "confirmed",
      )
    : [];
  const exists = (k: string | null) => (k ? Boolean(infos[present.indexOf(k)]) : true);
  return {
    feeAccountSetupLamports: exists(feeAta) ? 0 : TOKEN_ACCOUNT_RENT,
    outputAtaRentLamports: exists(outAta) ? 0 : TOKEN_ACCOUNT_RENT,
    wsolTempRentLamports: exists(wsolAta) ? 0 : TOKEN_ACCOUNT_RENT,
  };
}
