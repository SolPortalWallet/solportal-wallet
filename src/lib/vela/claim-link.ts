// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim links ("Send to an @handle"), beta. Pure logic: link format, funding and sweep transactions,
 * and the guard that re-checks a funding transaction right before the sender's wallet signs it.
 *
 * NON-CUSTODIAL, TipLink-style. The sender's browser makes a fresh one-time keypair and funds it.
 * The link carries that keypair's 32-byte seed in the URL FRAGMENT only:
 *
 *   https://app.solportalwallet.com/claim?ref=<optional referral code>#c1<m|d><base58 seed>
 *
 * Whoever holds the link can sweep the one-time account into any address; the sender keeps a copy
 * (sealed with the SolPortal vault, see claim-store.ts) so they can take back what's unclaimed.
 * The seed is never sent to a server, logged, or put in analytics (claim-scrub.ts guards the paths
 * that read URLs). RPC calls carry only the one-time PUBLIC key and signed transactions.
 *
 * DEVNET-ONLY FOR NOW. Mainnet is refused in code (making, funding, and claiming a c1m link) unless
 * VITE_CLAIM_LINKS_MAINNET is "true" (claim-flags.ts, off by default). With the flag on, mainnet is
 * capped at MAINNET_BETA_CAP_SOL (0.5 SOL) of value per link and simulated before signing.
 */
import { Buffer } from "buffer";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@/lib/vela/spl-lite";
import { MAINNET_BETA_CAP_SOL } from "../../../extension/src/shared/networks.ts";
import { claimLinksMainnetEnabled, referralLinksEnabled } from "@/lib/vela/claim-flags";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export type ClaimNetwork = "mainnet" | "devnet";
export type ClaimToken = "SOL" | "USDC";

export const CLAIM_ORIGIN = "https://app.solportalwallet.com";
const LAMPORTS = 1_000_000_000;

/** USDC mints (Circle). Devnet: Circle's devnet USDC. */
export const USDC_MINTS: Record<ClaimNetwork, string> = {
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
};
export const USDC_DECIMALS = 6;

/** Mainnet beta: the most one claim link may hold, in SOL of value (the general 0.5 SOL beta limit). */
export const CLAIM_CAP_SOL = MAINNET_BETA_CAP_SOL;
export const CLAIM_CAP_LAMPORTS = Math.round(CLAIM_CAP_SOL * LAMPORTS);
export const OVER_CLAIM_CAP_MESSAGE = `Over the beta limit for claim links (${CLAIM_CAP_SOL} SOL of value per link).`;

/** Rent-exempt minimum for a 0-byte system account, and for a 165-byte token account (fallbacks; the page asks the RPC). */
export const SYSTEM_RENT_LAMPORTS = 890_880;
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280;

/** The sweep's fixed compute budget: enough for create-ATA + transferChecked + close + transfer. */
export const SWEEP_CU_LIMIT = 60_000;
export const SWEEP_CU_PRICE_MICRO_LAMPORTS = 50_000;
/** One signature (5,000) + priority (60,000 CU x 0.05 lamports = 3,000). */
export const SWEEP_FEE_LAMPORTS = 5_000 + Math.ceil((SWEEP_CU_LIMIT * SWEEP_CU_PRICE_MICRO_LAMPORTS) / 1_000_000);
/** Extra SOL the sender puts in every link so the receiver's sweep pays its own fee. */
export const SWEEP_FEE_RESERVE_LAMPORTS = 10_000;

/* ---------------- network gate ---------------- */

export const CLAIM_DEVNET_ONLY_MESSAGE = "Claim links are devnet-only for now.";

/** True when claim links may use `network`. Mainnet needs VITE_CLAIM_LINKS_MAINNET=true. */
export function claimNetworkAllowed(network: ClaimNetwork, mainnetEnabled: boolean = claimLinksMainnetEnabled()): boolean {
  return network === "devnet" || (network === "mainnet" && mainnetEnabled);
}

/** Throws the plain "devnet-only" message for a network claim links may not use. */
export function assertClaimNetworkAllowed(network: ClaimNetwork, mainnetEnabled: boolean = claimLinksMainnetEnabled()): void {
  if (!claimNetworkAllowed(network, mainnetEnabled)) throw new Error(CLAIM_DEVNET_ONLY_MESSAGE);
}

/* ---------------- link format ---------------- */

const NET_LETTER: Record<ClaimNetwork, string> = { mainnet: "m", devnet: "d" };

export type ClaimSecret = { network: ClaimNetwork; seed: Uint8Array };

/** New random 32-byte seed (Web Crypto). */
export function newClaimSeed(): Uint8Array {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  return seed;
}

export function claimKeypair(seed: Uint8Array): Keypair {
  if (seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  return Keypair.fromSeed(seed);
}

/** Fragment payload, "c1" + network letter + base58(seed). Base58 via PublicKey: any 32 bytes encode. */
export function encodeClaimFragment(secret: ClaimSecret, mainnetEnabled: boolean = claimLinksMainnetEnabled()): string {
  assertClaimNetworkAllowed(secret.network, mainnetEnabled);
  if (secret.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  return `c1${NET_LETTER[secret.network]}${new PublicKey(secret.seed).toBase58()}`;
}

/** Parses a fragment payload (with or without the leading "#"). Null for anything malformed. */
export function decodeClaimFragment(fragment: string | null | undefined): ClaimSecret | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const m = /^c1([md])([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(f);
  if (!m) return null;
  let seed: Uint8Array;
  try {
    const key = new PublicKey(m[2]!);
    if (key.toBase58() !== m[2]) return null;
    seed = key.toBytes();
  } catch {
    return null;
  }
  if (seed.length !== 32) return null;
  return { network: m[1] === "m" ? "mainnet" : "devnet", seed };
}

/**
 * Full link. The referral code (public, optional) goes in the query; the secret ONLY in the fragment.
 * No ref at all unless referral links are on (VITE_REFERRAL_LINKS).
 */
export function buildClaimUrl(fragment: string, ref?: string | null, origin = CLAIM_ORIGIN, referralsEnabled: boolean = referralLinksEnabled()): string {
  const q = referralsEnabled && ref && /^sp-[a-z2-7]{10}$/.test(ref) ? `?ref=${ref}` : "";
  return `${origin}/claim${q}#${fragment}`;
}

/** "@handle" cleaned to X's rules, or null. */
export function cleanHandle(input: string | null | undefined): string | null {
  const v = (input ?? "").trim().replace(/^@/, "");
  return /^[A-Za-z0-9_]{1,15}$/.test(v) ? `@${v}` : null;
}

/** X share intent with neutral text. The link is the only thing that carries the secret. */
export function shareOnXUrl(link: string, handle?: string | null): string {
  const h = cleanHandle(handle);
  const text = `${h ? `${h} ` : ""}I sent you crypto with a SolPortal claim link. Open it to claim.`;
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`;
}

export const X_DM_TEXT = "I sent you crypto with SolPortal. Open this link to claim it:";

/** X DM compose with neutral text and the link. Opened in a new tab only; nothing is sent to a server. */
export function sendInXDmUrl(link: string): string {
  return `https://x.com/messages/compose?text=${encodeURIComponent(`${X_DM_TEXT} ${link}`)}`;
}

/* ---------------- amounts and limits ---------------- */

/** "12.5" -> 12_500_000 raw units for `decimals`; null for anything that isn't a plain positive decimal. */
export function parseAmountRaw(input: string, decimals: number): bigint | null {
  const s = input.trim();
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > decimals) return null;
  const raw = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return raw > 0n ? raw : null;
}

export function formatRaw(raw: bigint, decimals: number): string {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

export function tokenDecimals(token: ClaimToken): number {
  return token === "SOL" ? 9 : USDC_DECIMALS;
}

/** SOL that goes into the one-time account (beyond the tokens themselves). */
export function fundingLamports(token: ClaimToken, amountRaw: bigint): number {
  if (token === "SOL") return Number(amountRaw) + SWEEP_FEE_RESERVE_LAMPORTS;
  // USDC: rent for the receiver's USDC account (if they don't have one) plus the sweep fee.
  return TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS;
}

export type LimitCheck = { ok: true } | { ok: false; reason: string };

/**
 * Rules before a link can be made. Every network: the one-time account must be rent-exempt.
 * Mainnet: the link's value must fit the 0.5 SOL beta cap (USDC valued at the live SOL price;
 * no price means no link, since the cap can't be checked).
 */
export function checkClaimAmount(input: { network: ClaimNetwork; token: ClaimToken; amountRaw: bigint | null; solPriceUsd: number | null; rentMinLamports?: number; mainnetEnabled?: boolean }): LimitCheck {
  const { network, token, amountRaw } = input;
  if (!claimNetworkAllowed(network, input.mainnetEnabled ?? claimLinksMainnetEnabled())) return { ok: false, reason: CLAIM_DEVNET_ONLY_MESSAGE };
  if (amountRaw === null || amountRaw <= 0n) return { ok: false, reason: "Enter an amount." };
  const rentMin = input.rentMinLamports ?? SYSTEM_RENT_LAMPORTS;
  if (fundingLamports(token, amountRaw) < rentMin) {
    return { ok: false, reason: `Solana needs at least ${formatRaw(BigInt(rentMin - SWEEP_FEE_RESERVE_LAMPORTS), 9)} SOL in a new account. Send a bit more.` };
  }
  if (network !== "mainnet") return { ok: true };
  if (token === "SOL") {
    return fundingLamports(token, amountRaw) > CLAIM_CAP_LAMPORTS ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
  }
  const price = input.solPriceUsd;
  if (!price || !Number.isFinite(price) || price <= 0) {
    return { ok: false, reason: `Can't get the SOL price right now, so the ${CLAIM_CAP_SOL} SOL beta limit can't be checked. Try again shortly.` };
  }
  const usd = Number(amountRaw) / 10 ** USDC_DECIMALS;
  return usd / price > CLAIM_CAP_SOL ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
}

/* ---------------- funding (sender signs) ---------------- */

export type Priority = { microLamports: number; units: number };

export type FundPlan = {
  network: ClaimNetwork;
  token: ClaimToken;
  from: string;
  /** One-time account (public key only). */
  claimAddress: string;
  amountRaw: bigint;
  lamports: number;
};

export function fundPlan(input: { network: ClaimNetwork; token: ClaimToken; from: string; claimAddress: string; amountRaw: bigint }, mainnetEnabled: boolean = claimLinksMainnetEnabled()): FundPlan {
  assertClaimNetworkAllowed(input.network, mainnetEnabled);
  return { ...input, lamports: fundingLamports(input.token, input.amountRaw) };
}

/** The sender's funding transaction: SOL to the one-time account, plus (USDC) its token account and the tokens. */
export function buildFundTx(plan: FundPlan, priority: Priority | null, blockhash: string, lastValidBlockHeight: number, mainnetEnabled: boolean = claimLinksMainnetEnabled()): Transaction {
  assertClaimNetworkAllowed(plan.network, mainnetEnabled);
  const from = new PublicKey(plan.from);
  const claim = new PublicKey(plan.claimAddress);
  const tx = new Transaction({ feePayer: from, blockhash, lastValidBlockHeight });
  if (priority) {
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: priority.units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority.microLamports }));
  }
  tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: claim, lamports: plan.lamports }));
  if (plan.token === "USDC") {
    const mint = new PublicKey(USDC_MINTS[plan.network]);
    const src = getAssociatedTokenAddressSync(mint, from);
    const dst = getAssociatedTokenAddressSync(mint, claim);
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(from, dst, claim, mint),
      createTransferCheckedInstruction(src, mint, dst, from, plan.amountRaw, USDC_DECIMALS),
    );
  }
  return tx;
}

const COMPUTE_BUDGET_ID = ComputeBudgetProgram.programId.toBase58();

/**
 * Re-checks the exact instructions about to be signed for a funding transaction (mainnet guard):
 * compute budget within the send priority cap, exactly the expected SOL transfer to the one-time
 * account, and for USDC exactly one idempotent token-account create + one checked transfer of the
 * expected amount into the one-time account's USDC account. Plus the 0.5 SOL beta cap. Throws to abort.
 */
export function checkFundInstructions(ixs: TransactionInstruction[], plan: FundPlan, solPriceUsd: number | null, mainnetEnabled: boolean = claimLinksMainnetEnabled()): void {
  const fail = (why: string): never => {
    throw new Error(`${why} Nothing was sent.`);
  };
  if (!claimNetworkAllowed(plan.network, mainnetEnabled)) fail(CLAIM_DEVNET_ONLY_MESSAGE);
  const cap = checkClaimAmount({ network: plan.network, token: plan.token, amountRaw: plan.amountRaw, solPriceUsd, mainnetEnabled });
  if (!cap.ok) fail(cap.reason);
  assertPriorityWithinCap(readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data }))), SEND_PRIORITY_MAX_LAMPORTS);
  const rest = ixs.filter((ix) => ix.programId.toBase58() !== COMPUTE_BUDGET_ID);
  const want = plan.token === "SOL" ? 1 : 3;
  if (rest.length !== want) fail("Unexpected instructions in the claim link transaction.");
  const from = new PublicKey(plan.from);
  const claim = new PublicKey(plan.claimAddress);
  const t = rest[0]!;
  if (!t.programId.equals(SystemProgram.programId) || t.data.length !== 12 || t.data.readUInt32LE(0) !== 2) fail("Expected a SOL transfer to the claim link.");
  if (!t.keys[0]?.pubkey.equals(from) || !t.keys[1]?.pubkey.equals(claim)) fail("The SOL transfer doesn't go to this claim link.");
  if (Number(t.data.readBigUInt64LE(4)) !== plan.lamports) fail("The SOL amount changed since review.");
  if (plan.network === "mainnet" && plan.token === "SOL" && plan.lamports > CLAIM_CAP_LAMPORTS) fail(OVER_CLAIM_CAP_MESSAGE);
  if (plan.token === "USDC") {
    const mint = new PublicKey(USDC_MINTS[plan.network]);
    const dst = getAssociatedTokenAddressSync(mint, claim);
    const create = rest[1]!;
    if (!create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || create.data[0] !== 1 || !create.keys[1]?.pubkey.equals(dst) || !create.keys[2]?.pubkey.equals(claim) || !create.keys[3]?.pubkey.equals(mint)) {
      fail("Unexpected token account in the claim link transaction.");
    }
    const xfer = rest[2]!;
    if (!xfer.programId.equals(TOKEN_PROGRAM_ID) || xfer.data[0] !== 12 || xfer.data.length !== 10) fail("Expected a USDC transfer to the claim link.");
    if (!xfer.keys[1]?.pubkey.equals(mint) || !xfer.keys[2]?.pubkey.equals(dst) || !xfer.keys[3]?.pubkey.equals(from)) fail("The USDC transfer doesn't go to this claim link.");
    if (xfer.data.readBigUInt64LE(1) !== plan.amountRaw) fail("The USDC amount changed since review.");
  }
}

/* ---------------- sweep (claim or take back; the one-time key signs) ---------------- */

export type ClaimHoldings = {
  /** SOL in the one-time account. */
  lamports: number;
  /** USDC raw amount in its token account (0n when none). */
  usdcRaw: bigint;
  /** The one-time account's USDC token account exists (it gets closed, rent to the receiver). */
  usdcAccount: boolean;
};

export function holdingsEmpty(h: ClaimHoldings): boolean {
  return h.lamports === 0 && !h.usdcAccount;
}

export type SweepPlan = {
  network: ClaimNetwork;
  claimAddress: string;
  to: string;
  holdings: ClaimHoldings;
  /** The receiver already has a USDC token account (no rent needed for it). */
  receiverUsdcAccount: boolean;
  tokenRentLamports?: number;
};

/** SOL that moves to the receiver in the final transfer (the one-time account ends at exactly 0). */
export function sweepSolLamports(p: SweepPlan): number {
  const rent = p.holdings.usdcAccount && !p.receiverUsdcAccount ? (p.tokenRentLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS) : 0;
  return p.holdings.lamports - SWEEP_FEE_LAMPORTS - rent;
}

/**
 * Moves everything from the one-time account to `to`, paid by the one-time account itself:
 * USDC (create the receiver's account if needed, transfer all, close ours with its rent to the
 * receiver), then all remaining SOL so the one-time account closes at 0.
 */
export function buildSweepTx(p: SweepPlan, blockhash: string, lastValidBlockHeight: number, mainnetEnabled: boolean = claimLinksMainnetEnabled()): Transaction {
  assertClaimNetworkAllowed(p.network, mainnetEnabled);
  const claim = new PublicKey(p.claimAddress);
  const to = new PublicKey(p.to);
  if (claim.equals(to)) throw new Error("Pick a different address to receive this.");
  const sol = sweepSolLamports(p);
  if (sol < 0) throw new Error("This link doesn't hold enough SOL to pay its own network fee.");
  const tx = new Transaction({ feePayer: claim, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: SWEEP_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SWEEP_CU_PRICE_MICRO_LAMPORTS }),
  );
  if (p.holdings.usdcAccount) {
    const mint = new PublicKey(USDC_MINTS[p.network]);
    const ours = getAssociatedTokenAddressSync(mint, claim);
    if (p.holdings.usdcRaw > 0n) {
      const theirs = getAssociatedTokenAddressSync(mint, to, true);
      tx.add(createAssociatedTokenAccountIdempotentInstruction(claim, theirs, to, mint));
      tx.add(createTransferCheckedInstruction(ours, mint, theirs, claim, p.holdings.usdcRaw, USDC_DECIMALS));
    }
    tx.add(createCloseAccountInstruction(ours, to, claim));
  }
  if (sol > 0) tx.add(SystemProgram.transfer({ fromPubkey: claim, toPubkey: to, lamports: sol }));
  return tx;
}

/**
 * Mainnet guard on a sweep about to be signed: the SOL moving out stays under the beta cap
 * (a link made in SolPortal always does) and every destination is the chosen receiver.
 */
export function checkSweepTx(tx: Transaction, p: SweepPlan, mainnetEnabled: boolean = claimLinksMainnetEnabled()): void {
  if (!claimNetworkAllowed(p.network, mainnetEnabled)) throw new Error(`${CLAIM_DEVNET_ONLY_MESSAGE} Nothing was sent.`);
  const to = new PublicKey(p.to);
  for (const ix of tx.instructions) {
    if (ix.programId.equals(SystemProgram.programId)) {
      if (!ix.keys[1]?.pubkey.equals(to)) throw new Error("Unexpected destination. Nothing was sent.");
      if (p.network === "mainnet" && Number(ix.data.readBigUInt64LE(4)) > CLAIM_CAP_LAMPORTS) throw new Error(`${OVER_CLAIM_CAP_MESSAGE} Nothing was sent.`);
    }
    if (ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9 && !ix.keys[1]?.pubkey.equals(to)) throw new Error("Unexpected destination. Nothing was sent.");
  }
}

export type ClaimStatus = "unclaimed" | "empty";

export function claimStatus(h: ClaimHoldings): ClaimStatus {
  return holdingsEmpty(h) ? "empty" : "unclaimed";
}

/** What the receiver gets, for display. */
export function claimSummary(h: ClaimHoldings): { token: ClaimToken; amount: string } | null {
  if (holdingsEmpty(h)) return null;
  if (h.usdcRaw > 0n) return { token: "USDC", amount: formatRaw(h.usdcRaw, USDC_DECIMALS) };
  const sol = Math.max(0, h.lamports - SWEEP_FEE_LAMPORTS);
  return { token: "SOL", amount: formatRaw(BigInt(sol), 9) };
}
