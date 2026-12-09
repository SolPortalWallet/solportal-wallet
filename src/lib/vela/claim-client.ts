// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim links: chain reads and the sweep, over a Connection-like RPC. Every request carries the
 * one-time PUBLIC key or a signed transaction, never the seed (claim-link.test.ts checks this
 * against a recording fetch).
 */
import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import {
  USDC_MINTS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  assertClaimNetworkAllowed,
  buildSweepTx,
  checkSweepTx,
  claimKeypair,
  type ClaimHoldings,
  type ClaimNetwork,
  type SweepPlan,
} from "@/lib/vela/claim-link";
import { getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";

type Rpc = Pick<Connection, "getMultipleAccountsInfo" | "getLatestBlockhash" | "simulateTransaction" | "getMinimumBalanceForRentExemption">;

/** Token account amount (u64 at offset 64 of a 165-byte SPL token account). */
function tokenAmount(data: Uint8Array | Buffer | null | undefined): bigint {
  if (!data || data.length < 72) return 0n;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(64, true);
}

/** SOL and USDC held by the one-time account (one batched RPC call). */
export async function readClaimHoldings(rpc: Rpc, network: ClaimNetwork, claimAddress: string, mainnetEnabled?: boolean): Promise<ClaimHoldings> {
  assertClaimNetworkAllowed(network, mainnetEnabled);
  const owner = new PublicKey(claimAddress);
  const ata = getAssociatedTokenAddressSync(new PublicKey(USDC_MINTS[network]), owner);
  const [sys, tok] = await rpc.getMultipleAccountsInfo([owner, ata], "confirmed");
  return { lamports: sys?.lamports ?? 0, usdcRaw: tokenAmount(tok?.data), usdcAccount: Boolean(tok) };
}

export async function receiverHasUsdcAccount(rpc: Rpc, network: ClaimNetwork, to: string): Promise<boolean> {
  const ata = getAssociatedTokenAddressSync(new PublicKey(USDC_MINTS[network]), new PublicKey(to), true);
  const [info] = await rpc.getMultipleAccountsInfo([ata], "confirmed");
  return Boolean(info);
}

export type PreparedSweep = {
  plan: SweepPlan;
  raw: Uint8Array;
  lastValidBlockHeight: number;
  sim: { ok: true } | { ok: false; error: string };
};

/**
 * Builds, simulates and signs the sweep with the one-time key. Signing happens here, in memory; the
 * caller lands `raw` (mainnet: mainnet.landSigned; devnet: sendRawTransaction) only when sim.ok.
 */
export async function prepareSweep(rpc: Rpc, network: ClaimNetwork, seed: Uint8Array, to: string, mainnetEnabled?: boolean): Promise<PreparedSweep> {
  // Devnet-only unless VITE_CLAIM_LINKS_MAINNET: refuse before any RPC call.
  assertClaimNetworkAllowed(network, mainnetEnabled);
  const kp = claimKeypair(seed);
  const claimAddress = kp.publicKey.toBase58();
  const [holdings, receiverUsdc, rent] = await Promise.all([
    readClaimHoldings(rpc, network, claimAddress, mainnetEnabled),
    receiverHasUsdcAccount(rpc, network, to),
    rpc.getMinimumBalanceForRentExemption(165).catch(() => TOKEN_ACCOUNT_RENT_LAMPORTS),
  ]);
  if (holdings.lamports === 0 && !holdings.usdcAccount) throw new Error("This link is empty. It was already claimed or taken back.");
  const plan: SweepPlan = { network, claimAddress, to, holdings, receiverUsdcAccount: receiverUsdc, tokenRentLamports: rent };
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed");
  const tx = buildSweepTx(plan, blockhash, lastValidBlockHeight, mainnetEnabled);
  checkSweepTx(tx, plan, mainnetEnabled);
  let sim: PreparedSweep["sim"];
  try {
    const res = await rpc.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" });
    sim = res.value.err ? { ok: false, error: `Simulation failed: ${JSON.stringify(res.value.err).slice(0, 140)}` } : { ok: true };
  } catch (error) {
    sim = { ok: false, error: `Couldn't simulate: ${error instanceof Error ? error.message.slice(0, 140) : "network error"}` };
  }
  tx.sign(kp);
  return { plan, raw: tx.serialize(), lastValidBlockHeight, sim };
}
