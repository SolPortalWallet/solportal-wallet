// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim links: chain reads and the sweep, over a Connection-like RPC. Every request carries the
 * one-time PUBLIC key or a signed transaction, never the seed (claim-link.test.ts checks this
 * against a recording fetch).
 */
import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import {
  CLAIM_SPL_ASSETS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  claimMint,
  assertClaimNetworkAllowed,
  buildSweepTx,
  claimSimError,
  claimSimUnavailable,
  checkSweepTx,
  claimKeypair,
  holdingsChanged,
  holdingsEmpty,
  type AtaState,
  type ClaimHoldings,
  type ClaimNetwork,
  type ClaimToken,
  type SweepPlan,
} from "@/lib/vela/claim-link";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@/lib/vela/spl-lite";

type Rpc = Pick<Connection, "getMultipleAccountsInfo" | "getLatestBlockhash" | "simulateTransaction" | "getMinimumBalanceForRentExemption">;

/** A standard SPL token account is exactly 165 bytes; state sits at 108 (1 initialized, 2 frozen). */
const TOKEN_ACCOUNT_SIZE = 165;
const TOKEN_STATE_OFFSET = 108;

type AccountInfoLike = { owner: PublicKey; data: Uint8Array } | null | undefined;

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Validates what actually sits at a pinned asset's associated token account address. Existence
 * is not identity: anyone can dust a PDA with plain lamports, so only the Token program's own
 * exact 165-byte account for this exact mint and this token owner, initialized or frozen,
 * counts as that asset's account. Everything else is `unusable` with a coarse reason and is
 * never touched by a sweep. A copycat mint's account sits at a different address and is
 * never read at all.
 */
export function parseTokenAccount(info: AccountInfoLike, mint: PublicKey, tokenOwner: PublicKey): AtaState {
  if (!info) return { kind: "absent" };
  if (!info.owner.equals(TOKEN_PROGRAM_ID)) return { kind: "unusable", reason: "wrong program" };
  const data = info.data;
  if (!data || data.length !== TOKEN_ACCOUNT_SIZE) return { kind: "unusable", reason: "wrong shape" };
  if (!bytesEqual(data.subarray(0, 32), mint.toBytes())) return { kind: "unusable", reason: "wrong mint" };
  if (!bytesEqual(data.subarray(32, 64), tokenOwner.toBytes())) return { kind: "unusable", reason: "wrong owner" };
  const state = data[TOKEN_STATE_OFFSET];
  if (state !== 1 && state !== 2) return { kind: "unusable", reason: "wrong state" };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const amountRaw = view.getBigUint64(64, true);
  return state === 2 ? { kind: "frozen", amountRaw } : { kind: "valid", amountRaw };
}

/**
 * SOL and every validated pinned-asset holding of the one-time account (one
 * batched RPC call). Assets not claimable on this network (BONK on devnet)
 * are not read and report absent.
 */
export async function readClaimHoldings(rpc: Rpc, network: ClaimNetwork, claimAddress: string, mainnetEnabled?: boolean): Promise<ClaimHoldings> {
  assertClaimNetworkAllowed(network, mainnetEnabled);
  const owner = new PublicKey(claimAddress);
  const assets = CLAIM_SPL_ASSETS.filter((a) => a.mints[network]);
  const addresses = [owner, ...assets.map((a) => getAssociatedTokenAddressSync(new PublicKey(a.mints[network]!), owner))];
  const infos = await rpc.getMultipleAccountsInfo(addresses, "confirmed");
  const byToken = new Map<string, AtaState>();
  assets.forEach((a, i) => {
    byToken.set(a.token, parseTokenAccount(infos[i + 1], new PublicKey(a.mints[network]!), owner));
  });
  const ata = byToken.get("USDC") ?? { kind: "absent" as const };
  const bonkAta = byToken.get("BONK") ?? { kind: "absent" as const };
  return {
    lamports: infos[0]?.lamports ?? 0,
    usdcRaw: ata.kind === "valid" || ata.kind === "frozen" ? ata.amountRaw : 0n,
    usdcAccount: ata.kind === "valid" || ata.kind === "frozen",
    ata,
    bonkRaw: bonkAta.kind === "valid" || bonkAta.kind === "frozen" ? bonkAta.amountRaw : 0n,
    bonkAccount: bonkAta.kind === "valid" || bonkAta.kind === "frozen",
    bonkAta,
  };
}

/** The validated state of the receiver's token account for one pinned asset. */
export async function receiverTokenAta(rpc: Rpc, network: ClaimNetwork, to: string, token: ClaimToken): Promise<AtaState> {
  const mintAddress = claimMint(token, network);
  if (!mintAddress) return { kind: "absent" };
  const owner = new PublicKey(to);
  const mint = new PublicKey(mintAddress);
  const ataAddress = getAssociatedTokenAddressSync(mint, owner, true);
  const [info] = await rpc.getMultipleAccountsInfo([ataAddress], "confirmed");
  return parseTokenAccount(info, mint, owner);
}

/** The validated state of the receiver's USDC token account. */
export async function receiverUsdcAta(rpc: Rpc, network: ClaimNetwork, to: string): Promise<AtaState> {
  return receiverTokenAta(rpc, network, to, "USDC");
}

export async function receiverHasUsdcAccount(rpc: Rpc, network: ClaimNetwork, to: string): Promise<boolean> {
  const ata = await receiverUsdcAta(rpc, network, to);
  return ata.kind === "valid" || ata.kind === "frozen";
}

/**
 * Checks a destination before a sweep is built for it: canonical address, not the claim account
 * itself, and not a valid SPL token account (sending a wallet's money to a token account strands
 * the SOL). An off-curve address is reported, not blocked: legitimate smart wallets are off-curve,
 * so the UI warns and the person decides.
 */
export async function checkPastedDestination(rpc: Rpc, to: string, claimAddress: string): Promise<{ offCurve: boolean }> {
  let dest: PublicKey;
  try {
    dest = new PublicKey(to);
  } catch {
    throw new Error("Enter a valid Solana address.");
  }
  if (dest.toBase58() !== to) throw new Error("Enter a valid Solana address.");
  if (dest.toBase58() === claimAddress) throw new Error("Pick a different address to receive this.");
  const [info] = await rpc.getMultipleAccountsInfo([dest], "confirmed");
  if (info && (info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID))) {
    const standard = info.owner.equals(TOKEN_PROGRAM_ID) ? info.data.length === TOKEN_ACCOUNT_SIZE : info.data.length >= TOKEN_ACCOUNT_SIZE;
    const state = info.data[TOKEN_STATE_OFFSET];
    if (standard && (state === 1 || state === 2)) {
      throw new Error("That is a token account, not a wallet address. Paste the wallet address instead. Nothing was sent.");
    }
  }
  return { offCurve: !PublicKey.isOnCurve(dest.toBuffer()) };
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
 * When `expected` is what the receiver was shown, fresh validated holdings must still match it
 * exactly, or nothing is signed and the screen must be refreshed for a new tap. The destination
 * token-account refusal runs here too, so no caller can skip it.
 */
export async function prepareSweep(rpc: Rpc, network: ClaimNetwork, seed: Uint8Array, to: string, mainnetEnabled?: boolean, expected?: ClaimHoldings): Promise<PreparedSweep> {
  // Devnet-only unless VITE_CLAIM_LINKS_MAINNET: refuse before any RPC call.
  assertClaimNetworkAllowed(network, mainnetEnabled);
  const kp = claimKeypair(seed);
  const claimAddress = kp.publicKey.toBase58();
  await checkPastedDestination(rpc, to, claimAddress);
  const [holdings, receiverAta, receiverBonkAta, rent] = await Promise.all([
    readClaimHoldings(rpc, network, claimAddress, mainnetEnabled),
    receiverTokenAta(rpc, network, to, "USDC"),
    receiverTokenAta(rpc, network, to, "BONK"),
    rpc.getMinimumBalanceForRentExemption(165).catch(() => TOKEN_ACCOUNT_RENT_LAMPORTS),
  ]);
  if (expected && holdingsChanged(expected, holdings)) {
    throw new Error("This link changed since you saw it. Check the new amount and try again. Nothing was sent.");
  }
  if (holdingsEmpty(holdings)) throw new Error("This link is empty. It was already claimed or taken back.");
  const plan: SweepPlan = { network, claimAddress, to, holdings, receiverAta, receiverBonkAta, tokenRentLamports: rent };
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash("confirmed");
  const tx = buildSweepTx(plan, blockhash, lastValidBlockHeight, mainnetEnabled);
  checkSweepTx(tx, plan, mainnetEnabled);
  let sim: PreparedSweep["sim"];
  try {
    const res = await rpc.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { sigVerify: false, commitment: "confirmed" });
    sim = res.value.err ? { ok: false, error: claimSimError(res.value.err, res.value.logs, { action: "sweep" }).message } : { ok: true };
  } catch {
    sim = { ok: false, error: claimSimUnavailable().message };
  }
  tx.sign(kp);
  return { plan, raw: tx.serialize(), lastValidBlockHeight, sim };
}
