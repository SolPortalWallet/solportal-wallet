// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Claim links ("Send to an @handle"), beta. Pure logic: link format, funding and sweep transactions,
 * and the guard that re-checks a funding transaction right before the sender's wallet signs it.
 *
 * NON-CUSTODIAL, TipLink-style. The sender's browser makes a fresh one-time keypair and funds it.
 * The link carries that keypair's 32-byte seed in the URL FRAGMENT only:
 *
 *   https://app.solportalwallet.com/claim?ref=<optional referral code>#c1<m|d><base58 seed>
 *   Charity links are mainnet-only #c2mk<base58 seed>: k is the only charity flag. The amount
 *   and pool are code constants below, never link data, so a tampered link cannot redirect it.
 *
 * Whoever holds the link can sweep the one-time account into any address; the sender keeps a copy
 * (sealed with the SolPortal vault, see claim-store.ts) so they can take back what's unclaimed.
 * The seed is never sent to a server, logged, or put in analytics (claim-scrub.ts guards the paths
 * that read URLs). RPC calls carry only the one-time PUBLIC key and signed transactions.
 *
 * DEVNET-ONLY FOR NOW. Mainnet is refused in code (making, funding, and claiming a c1m link) unless
 * VITE_CLAIM_LINKS_MAINNET is "true" (claim-flags.ts, off by default). With the flag on, what
 * SolPortal will PLACE in one mainnet link is capped at MAINNET_BETA_CAP_SOL (0.5 SOL) of value,
 * rent and reserve included, and simulated before signing. The cap is a creation rule, not a
 * recovery rule: SOL or USDC someone later tops a bearer account up with still sweeps in full,
 * after the exact validated holdings are shown, so outside money can never trap the original.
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
import { NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS, SYSTEM_ACCOUNT_RENT_LAMPORTS } from "@/lib/vela/rent";
import { DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { partnerFeeShareRaw, pinnedPartnerWallet, resolveClaimPartnerSplit, type ClaimPartnerSplit } from "@/lib/vela/partner-wallets";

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

/** Step-3 new-account fallbacks; the sweep asks RPC for token rent first. */
export const SYSTEM_RENT_LAMPORTS = SYSTEM_ACCOUNT_RENT_LAMPORTS;
export const TOKEN_ACCOUNT_RENT_LAMPORTS = NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS;

/** The sweep's fixed compute budget: enough for create-ATA + transferChecked + close + transfer. */
export const SWEEP_CU_LIMIT = 60_000;
export const SWEEP_CU_PRICE_MICRO_LAMPORTS = 50_000;
/** One signature (5,000) + priority (60,000 CU x 0.05 lamports = 3,000). */
export const SWEEP_FEE_LAMPORTS = 5_000 + Math.ceil((SWEEP_CU_LIMIT * SWEEP_CU_PRICE_MICRO_LAMPORTS) / 1_000_000);
/** Extra SOL the sender puts in every link so the receiver's sweep pays its own fee. */
export const SWEEP_FEE_RESERVE_LAMPORTS = 10_000;

/** Optional sender-added charity amount, prefunded in the link and paid to the pinned pool on close. */
export const CLAIM_CHARITY_LAMPORTS = 300_000;
/** Public Charity Pot 2 pool. Joe holds the key and pays a community-picked verified charity manually. */
export const CLAIM_CHARITY_POOL = "2tWR6gcNyvRrWeAZ6RKnbtbW71WNhL8kj657tZ5QYNfU";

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

export type ClaimSecret = { network: ClaimNetwork; seed: Uint8Array; charity: boolean };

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

/**
 * Fragment payload. Plain links stay c1 for compatibility; charity is c2mk.
 * Base58 via PublicKey: any 32 bytes encode. Charity is mainnet-only.
 */
export function encodeClaimFragment(secret: ClaimSecret, mainnetEnabled: boolean = claimLinksMainnetEnabled()): string {
  assertClaimNetworkAllowed(secret.network, mainnetEnabled);
  if (secret.seed.length !== 32) throw new Error("Claim seed must be 32 bytes.");
  if (secret.charity) {
    if (secret.network !== "mainnet") throw new Error("Charity claim links are mainnet-only.");
    return `c2mk${new PublicKey(secret.seed).toBase58()}`;
  }
  return `c1${NET_LETTER[secret.network]}${new PublicKey(secret.seed).toBase58()}`;
}

/** Parses a fragment payload (with or without the leading "#"). Null for anything malformed. */
export function decodeClaimFragment(fragment: string | null | undefined): ClaimSecret | null {
  if (typeof fragment !== "string") return null;
  const f = fragment.trim().replace(/^#/, "");
  const legacy = /^c1([md])([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(f);
  const charity = /^c2mk([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(f);
  const encodedSeed = legacy?.[2] ?? charity?.[1];
  if (!encodedSeed) return null;
  let seed: Uint8Array;
  try {
    const key = new PublicKey(encodedSeed);
    if (key.toBase58() !== encodedSeed) return null;
    seed = key.toBytes();
  } catch {
    return null;
  }
  if (seed.length !== 32) return null;
  return { network: charity || legacy![1] === "m" ? "mainnet" : "devnet", seed, charity: Boolean(charity) };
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

/*
 * Audit (Dec 11): no X share intent / X DM compose URL is built for a claim link. The link carries
 * the claim seed in its #fragment (a bearer secret), and putting it in an x.com URL would hand it to
 * X (and to anyone who sees the post). The UI offers Copy link only; the user pastes it privately.
 */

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
export function fundingLamports(token: ClaimToken, amountRaw: bigint, charity = false): number {
  const charityLamports = charity ? CLAIM_CHARITY_LAMPORTS : 0;
  if (token === "SOL") return Number(amountRaw) + SWEEP_FEE_RESERVE_LAMPORTS + charityLamports;
  // USDC: rent for the receiver's USDC account (if they don't have one), sweep fee, and charity.
  return TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS + charityLamports;
}

export type LimitCheck = { ok: true } | { ok: false; reason: string };

/**
 * Rules before a link can be made. Every network: the one-time account must be rent-exempt.
 * Mainnet: the link's value must fit the 0.5 SOL beta cap (USDC valued at the live SOL price;
 * no price means no link, since the cap can't be checked).
 */
export function checkClaimAmount(input: { network: ClaimNetwork; token: ClaimToken; amountRaw: bigint | null; solPriceUsd: number | null; rentMinLamports?: number; mainnetEnabled?: boolean; charity?: boolean }): LimitCheck {
  const { network, token, amountRaw } = input;
  const charity = input.charity === true;
  if (input.charity !== undefined && typeof input.charity !== "boolean") return { ok: false, reason: "The charity choice could not be read. Review again." };
  if (charity && network !== "mainnet") return { ok: false, reason: "Charity claim links are mainnet-only." };
  if (!claimNetworkAllowed(network, input.mainnetEnabled ?? claimLinksMainnetEnabled())) return { ok: false, reason: CLAIM_DEVNET_ONLY_MESSAGE };
  if (amountRaw === null || amountRaw <= 0n) return { ok: false, reason: "Enter an amount." };
  const rentMin = input.rentMinLamports ?? SYSTEM_RENT_LAMPORTS;
  if (fundingLamports(token, amountRaw, charity) < rentMin) {
    return { ok: false, reason: `Solana needs at least ${formatRaw(BigInt(Math.max(0, rentMin - SWEEP_FEE_RESERVE_LAMPORTS - (charity ? CLAIM_CHARITY_LAMPORTS : 0))), 9)} SOL in a new account. Send a bit more.` };
  }
  if (network !== "mainnet") return { ok: true };
  if (token === "SOL") {
    return fundingLamports(token, amountRaw, charity) > CLAIM_CAP_LAMPORTS ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
  }
  const price = input.solPriceUsd;
  if (!price || !Number.isFinite(price) || price <= 0) {
    return { ok: false, reason: `Can't get the SOL price right now, so the ${CLAIM_CAP_SOL} SOL beta limit can't be checked. Try again shortly.` };
  }
  // Everything SolPortal places in the link counts: the USDC, the SOL sent into the one-time
  // account (receiver token-account rent allowance + sweep-fee reserve), and the claim USDC
  // token account's own rent. Bigint with conservative rounding: the price is floored to micro-USD
  // (a lower SOL price values the USDC higher) and the lamport equivalent is rounded UP, so float
  // error can only refuse a borderline link, never wave an over-cap one through. Rent here is the
  // same dated constant the funding plan signs with (rent.ts), never a live display figure.
  const priceMicroUsd = BigInt(Math.floor(price * 1_000_000));
  if (priceMicroUsd <= 0n) return { ok: false, reason: OVER_CLAIM_CAP_MESSAGE };
  // amountRaw is micro-USD (USDC has 6 decimals); lamports = ceil(microUsd * 1e9 / microUsdPerSol).
  const usdcLamports = (amountRaw * 1_000_000_000n + priceMicroUsd - 1n) / priceMicroUsd;
  const placed = usdcLamports + BigInt(fundingLamports(token, amountRaw, charity)) + BigInt(TOKEN_ACCOUNT_RENT_LAMPORTS);
  return placed > BigInt(CLAIM_CAP_LAMPORTS) ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
}

/* ---------------- funding (sender signs) ---------------- */

export type Priority = { microLamports: number; units: number };

/** SolPortal fee on a claim link: 0.5% on top, same token. Receiver gets the full amount. */
export const CLAIM_FEE_BPS = 50;

/** Exact fee in raw units, rounded up so it never rounds short. */
export function claimFeeRaw(amountRaw: bigint): bigint {
  if (amountRaw <= 0n) return 0n;
  return (amountRaw * BigInt(CLAIM_FEE_BPS) + 9_999n) / 10_000n;
}

export type FundPlan = {
  network: ClaimNetwork;
  token: ClaimToken;
  from: string;
  /** One-time account (public key only). */
  claimAddress: string;
  amountRaw: bigint;
  /** Snapshot from the sender checkbox. Amount and pool are code constants, never plan data. */
  charity: boolean;
  lamports: number;
  /** 0.5% fee on top, same token. Never taken from the link; total never changes with a split. */
  feeRaw: bigint;
  feeWallet: string;
  /**
   * Referral split snapshot, resolved at Review from the device's first-touch
   * partner ref and the code-pinned wallet map (partner-wallets.ts), or null
   * for no split. The partner leg is half of feeRaw (floor); SolPortal keeps
   * the remainder. Never re-read at sign time: the guard re-derives the
   * pinned wallet from the map and refuses any plan that disagrees.
   */
  partner: ClaimPartnerSplit | null;
};

/**
 * Builds the funding plan shown at Review. `partnerRef` is the sender device's
 * first-touch partner ref code (partner-ref.ts), or null; it only ever selects
 * a code-pinned wallet from partner-wallets.ts — an unknown ref, a self-send
 * or a share that rounds to 0 all mean no split and 100% of the fee to
 * SolPortal. `partnerWallets` exists for tests; production always uses the
 * pinned map.
 */
export function fundPlan(
  input: { network: ClaimNetwork; token: ClaimToken; from: string; claimAddress: string; amountRaw: bigint; partnerRef?: string | null; charity?: boolean },
  mainnetEnabled: boolean = claimLinksMainnetEnabled(),
  partnerWallets?: Readonly<Record<string, string>>,
): FundPlan {
  assertClaimNetworkAllowed(input.network, mainnetEnabled);
  if (input.charity !== undefined && typeof input.charity !== "boolean") throw new Error("The charity choice could not be read. Review again.");
  const charity = input.charity === true;
  if (charity && input.network !== "mainnet") throw new Error("Charity claim links are mainnet-only.");
  if (charity && input.from === CLAIM_CHARITY_POOL) throw new Error("This wallet is the charity pool, so it can't add charity to its own link.");
  if (charity && input.claimAddress === CLAIM_CHARITY_POOL) throw new Error("This claim link can't be the charity pool. Review again.");
  const feeRaw = claimFeeRaw(input.amountRaw);
  const { partnerRef, charity: _charity, ...rest } = input;
  return {
    ...rest,
    charity,
    lamports: fundingLamports(input.token, input.amountRaw, charity),
    feeRaw,
    feeWallet: DEFAULT_FEE_WALLET,
    partner: resolveClaimPartnerSplit({ ref: partnerRef ?? null, from: input.from, feeRaw }, partnerWallets),
  };
}

/** SolPortal's leg of the fee: the whole fee, less the partner's half when split. */
export function solportalFeeRaw(plan: FundPlan): bigint {
  return plan.feeRaw - (plan.partner?.partnerFeeRaw ?? 0n);
}

/**
 * The sender's SOL debit for a funding plan, itemised for review. `linkSolLamports` is the SOL
 * transferred into the one-time account (a SOL link's amount + sweep-fee reserve; a USDC link's
 * receiver-rent allowance + reserve), `claimTokenRentLamports` the claim USDC token account's rent
 * (0 for SOL), and the network/priority fee is named separately: it is part of what the sender
 * pays, never part of the link's value or its cap.
 */
export function fundingReview(
  plan: FundPlan,
  networkFeeLamports: number,
): {
  linkSolLamports: number;
  /** Fixed charity amount included once in linkSolLamports (0 when unchecked). */
  charityLamports: number;
  claimTokenRentLamports: number;
  feeRaw: bigint;
  feeSolLamports: number;
  feeTokenRentLamports: number;
  /** True when half the fee goes to the sender's referral partner. Total fee is unchanged. */
  partnerSplit: boolean;
  partnerFeeRaw: bigint;
  /** Extra USDC token-account rent for the partner leg (0 for SOL or no split), counted in the total. */
  partnerTokenRentLamports: number;
  networkFeeLamports: number;
  totalSenderSolLamports: number;
} {
  if (!Number.isFinite(networkFeeLamports) || networkFeeLamports < 0) throw new Error("The network fee could not be read.");
  const claimTokenRentLamports = plan.token === "USDC" ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0;
  const feeSolLamports = plan.token === "SOL" ? Number(plan.feeRaw) : 0;
  // USDC fee account rent is charged only if that account is new; counted in the total either way,
  // same as the claim token rent above, so the total never understates.
  const feeTokenRentLamports = plan.token === "USDC" ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0;
  // A split USDC fee needs the partner's USDC account too: same rent rule, counted either way,
  // so a split review total is never understated. A SOL split adds no rent.
  const partnerTokenRentLamports = plan.token === "USDC" && plan.partner ? TOKEN_ACCOUNT_RENT_LAMPORTS : 0;
  return {
    linkSolLamports: plan.lamports,
    charityLamports: plan.charity ? CLAIM_CHARITY_LAMPORTS : 0,
    claimTokenRentLamports,
    feeRaw: plan.feeRaw,
    feeSolLamports,
    feeTokenRentLamports,
    partnerSplit: plan.partner !== null,
    partnerFeeRaw: plan.partner?.partnerFeeRaw ?? 0n,
    partnerTokenRentLamports,
    networkFeeLamports,
    totalSenderSolLamports:
      plan.lamports + claimTokenRentLamports + feeSolLamports + feeTokenRentLamports + partnerTokenRentLamports + networkFeeLamports,
  };
}


export type ClaimSimError = { message: string; funds: boolean };

/**
 * Plain simulation errors for claim creation and sweeps. Raw RPC JSON never
 * reaches the screen: known shapes map to what the person can do next, and
 * unknown shapes stay generic. `totalLamports` is the exact sender total
 * already shown in the funding review, so a shortfall names the real number.
 */
export function claimSimError(
  err: unknown,
  logs?: readonly string[] | null,
  opts?: { totalLamports?: number | bigint; action?: "create" | "sweep" },
): ClaimSimError {
  let blob = "";
  try {
    blob = typeof err === "string" ? err : JSON.stringify(err) ?? "";
  } catch {
    blob = "";
  }
  const logText = (logs ?? []).join("\n");
  const text = `${blob}\n${logText}`;
  const action = opts?.action ?? "create";
  if (/insufficient lamports|insufficient funds|ResultWithNegativeLamports|"Custom"\s*:\s*1\b|custom program error: 0x1\b/i.test(text)) {
    if (action === "sweep") return { message: "This link doesn't hold enough SOL to pay its network fee. Nothing was sent.", funds: true };
    const total = opts?.totalLamports;
    const totalText = total !== undefined && total !== null ? ` This link needs ${formatRaw(BigInt(total), 9)} SOL in total.` : "";
    return {
      message: `Not enough SOL in this wallet.${totalText} Add SOL, or go back and use a smaller amount. Nothing was sent.`,
      funds: true,
    };
  }
  if (/InsufficientFundsForRent|insufficient funds for rent|below the rent minimum/i.test(text))
    return { message: "An account would be left below Solana's rent minimum. Add a little SOL, or use a smaller amount. Nothing was sent.", funds: true };
  if (/InsufficientFundsForFee|insufficient funds for fee/i.test(text))
    return { message: "Not enough SOL in this wallet to pay the network fee. Add a little SOL and review again. Nothing was sent.", funds: true };
  if (/AccountNotFound|account not found/i.test(text))
    return { message: "Solana couldn't find an account this link needs. Nothing was sent — go back and review again.", funds: false };
  if (/BlockhashNotFound|blockhash not found|block height exceeded/i.test(text))
    return { message: "This review expired before it could be checked. Nothing was sent — go back and review again.", funds: false };
  return { message: "This link would fail on Solana. Nothing was sent — go back and review again.", funds: false };
}

/** The simulation check itself could not run (network/RPC), so nothing was proved either way. */
export function claimSimUnavailable(): ClaimSimError {
  return { message: "Couldn't check this link on Solana just now. Nothing was sent — try again in a moment.", funds: false };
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
  if (plan.token === "SOL") {
    tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(plan.feeWallet), lamports: Number(solportalFeeRaw(plan)) }));
    if (plan.partner) {
      tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(plan.partner.wallet), lamports: Number(plan.partner.partnerFeeRaw) }));
    }
  } else {
    const mint = new PublicKey(USDC_MINTS[plan.network]);
    const src = getAssociatedTokenAddressSync(mint, from);
    const dst = getAssociatedTokenAddressSync(mint, claim);
    const feeDst = getAssociatedTokenAddressSync(mint, new PublicKey(plan.feeWallet));
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(from, dst, claim, mint),
      createTransferCheckedInstruction(src, mint, dst, from, plan.amountRaw, USDC_DECIMALS),
      createAssociatedTokenAccountIdempotentInstruction(from, feeDst, new PublicKey(plan.feeWallet), mint),
      createTransferCheckedInstruction(src, mint, feeDst, from, solportalFeeRaw(plan), USDC_DECIMALS),
    );
    if (plan.partner) {
      const partnerWallet = new PublicKey(plan.partner.wallet);
      const partnerDst = getAssociatedTokenAddressSync(mint, partnerWallet);
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(from, partnerDst, partnerWallet, mint),
        createTransferCheckedInstruction(src, mint, partnerDst, from, plan.partner.partnerFeeRaw, USDC_DECIMALS),
      );
    }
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
export function checkFundInstructions(
  ixs: TransactionInstruction[],
  plan: FundPlan,
  solPriceUsd: number | null,
  mainnetEnabled: boolean = claimLinksMainnetEnabled(),
  partnerWallets?: Readonly<Record<string, string>>,
): void {
  const fail = (why: string): never => {
    throw new Error(`${why} Nothing was sent.`);
  };
  if (!claimNetworkAllowed(plan.network, mainnetEnabled)) fail(CLAIM_DEVNET_ONLY_MESSAGE);
  if (typeof plan.charity !== "boolean") fail("The charity choice changed since review.");
  const cap = checkClaimAmount({ network: plan.network, token: plan.token, amountRaw: plan.amountRaw, solPriceUsd, mainnetEnabled, charity: plan.charity });
  if (!cap.ok) fail(cap.reason);
  if (plan.charity && (plan.network !== "mainnet" || plan.from === CLAIM_CHARITY_POOL || plan.claimAddress === CLAIM_CHARITY_POOL)) {
    fail("The charity choice changed since review.");
  }
  if (plan.lamports !== fundingLamports(plan.token, plan.amountRaw, plan.charity)) fail("The SOL amount changed since review.");
  assertPriorityWithinCap(readComputeBudget(ixs.map((ix) => ({ programId: ix.programId.toBase58(), data: ix.data }))), SEND_PRIORITY_MAX_LAMPORTS);
  if (plan.feeWallet !== DEFAULT_FEE_WALLET || plan.feeRaw !== claimFeeRaw(plan.amountRaw)) fail("The SolPortal fee changed since review.");
  // Referral split: the guard re-derives it from the code-pinned map and never
  // trusts the plan's copy. A plan naming a partner the map doesn't pin for
  // that ref, a different wallet, a different share, or a self-send all fail.
  // No partner in the plan is always safe (100% SolPortal), so it needs no ref.
  if (plan.partner) {
    const pinned = pinnedPartnerWallet(plan.partner.ref, partnerWallets);
    const expected = resolveClaimPartnerSplit({ ref: plan.partner.ref, from: plan.from, feeRaw: plan.feeRaw }, partnerWallets);
    if (
      !pinned ||
      !expected ||
      plan.partner.wallet !== pinned ||
      expected.wallet !== plan.partner.wallet ||
      expected.ref !== plan.partner.ref ||
      plan.partner.partnerFeeRaw !== partnerFeeShareRaw(plan.feeRaw) ||
      plan.partner.partnerFeeRaw <= 0n ||
      solportalFeeRaw(plan) + plan.partner.partnerFeeRaw !== plan.feeRaw
    ) {
      fail("The referral partner share changed since review.");
    }
  }
  const rest = ixs.filter((ix) => ix.programId.toBase58() !== COMPUTE_BUDGET_ID);
  const want = plan.token === "SOL" ? (plan.partner ? 3 : 2) : plan.partner ? 7 : 5;
  if (rest.length !== want) fail("Unexpected instructions in the claim link transaction.");
  const from = new PublicKey(plan.from);
  const claim = new PublicKey(plan.claimAddress);
  const t = rest[0]!;
  if (!t.programId.equals(SystemProgram.programId) || t.data.length !== 12 || t.data.readUInt32LE(0) !== 2) fail("Expected a SOL transfer to the claim link.");
  if (!t.keys[0]?.pubkey.equals(from) || !t.keys[1]?.pubkey.equals(claim)) fail("The SOL transfer doesn't go to this claim link.");
  if (Number(t.data.readBigUInt64LE(4)) !== plan.lamports) fail("The SOL amount changed since review.");
  if (plan.network === "mainnet" && plan.token === "SOL" && plan.lamports > CLAIM_CAP_LAMPORTS) fail(OVER_CLAIM_CAP_MESSAGE);
  if (plan.token === "SOL") {
    const fee = rest[1]!;
    if (!fee.programId.equals(SystemProgram.programId) || fee.data.length !== 12 || fee.data.readUInt32LE(0) !== 2) fail("Expected the SolPortal fee transfer.");
    if (!fee.keys[0]?.pubkey.equals(from) || !fee.keys[1]?.pubkey.equals(new PublicKey(DEFAULT_FEE_WALLET))) fail("The SolPortal fee doesn't go to SolPortal.");
    if (fee.data.readBigUInt64LE(4) !== solportalFeeRaw(plan)) fail("The SolPortal fee changed since review.");
    if (plan.partner) {
      const partnerLeg = rest[2]!;
      if (!partnerLeg.programId.equals(SystemProgram.programId) || partnerLeg.data.length !== 12 || partnerLeg.data.readUInt32LE(0) !== 2) fail("Expected the referral partner fee transfer.");
      if (!partnerLeg.keys[0]?.pubkey.equals(from) || !partnerLeg.keys[1]?.pubkey.equals(new PublicKey(plan.partner.wallet))) fail("The referral partner share doesn't go to the partner.");
      if (partnerLeg.data.readBigUInt64LE(4) !== plan.partner.partnerFeeRaw) fail("The referral partner share changed since review.");
      if (fee.data.readBigUInt64LE(4) + partnerLeg.data.readBigUInt64LE(4) !== plan.feeRaw) fail("The SolPortal fee changed since review.");
    }
  }
  if (plan.token === "USDC") {
    const mint = new PublicKey(USDC_MINTS[plan.network]);
    const dst = getAssociatedTokenAddressSync(mint, claim);
    const create = rest[1]!;
    if (!create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || create.data.length !== 1 || create.data[0] !== 1 || !create.keys[0]?.pubkey.equals(from) || !create.keys[1]?.pubkey.equals(dst) || !create.keys[2]?.pubkey.equals(claim) || !create.keys[3]?.pubkey.equals(mint)) {
      fail("Unexpected token account in the claim link transaction.");
    }
    const xfer = rest[2]!;
    if (!xfer.programId.equals(TOKEN_PROGRAM_ID) || xfer.data[0] !== 12 || xfer.data.length !== 10) fail("Expected a USDC transfer to the claim link.");
    if (!xfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from)) || !xfer.keys[1]?.pubkey.equals(mint) || !xfer.keys[2]?.pubkey.equals(dst) || !xfer.keys[3]?.pubkey.equals(from)) fail("The USDC transfer doesn't go to this claim link.");
    if (xfer.data.readBigUInt64LE(1) !== plan.amountRaw || xfer.data[9] !== USDC_DECIMALS) fail("The USDC amount changed since review.");
    const feeWallet = new PublicKey(DEFAULT_FEE_WALLET);
    const feeDst = getAssociatedTokenAddressSync(mint, feeWallet);
    const feeCreate = rest[3]!;
    if (!feeCreate.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || feeCreate.data.length !== 1 || feeCreate.data[0] !== 1 || !feeCreate.keys[0]?.pubkey.equals(from) || !feeCreate.keys[1]?.pubkey.equals(feeDst) || !feeCreate.keys[2]?.pubkey.equals(feeWallet) || !feeCreate.keys[3]?.pubkey.equals(mint)) {
      fail("Unexpected fee token account in the claim link transaction.");
    }
    const feeXfer = rest[4]!;
    if (!feeXfer.programId.equals(TOKEN_PROGRAM_ID) || feeXfer.data[0] !== 12 || feeXfer.data.length !== 10) fail("Expected the SolPortal fee transfer.");
    if (!feeXfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from)) || !feeXfer.keys[1]?.pubkey.equals(mint) || !feeXfer.keys[2]?.pubkey.equals(feeDst) || !feeXfer.keys[3]?.pubkey.equals(from)) fail("The SolPortal fee doesn't go to SolPortal.");
    if (feeXfer.data.readBigUInt64LE(1) !== solportalFeeRaw(plan) || feeXfer.data[9] !== USDC_DECIMALS) fail("The SolPortal fee changed since review.");
    if (plan.partner) {
      const partnerWallet = new PublicKey(plan.partner.wallet);
      const partnerDst = getAssociatedTokenAddressSync(mint, partnerWallet);
      const partnerCreate = rest[5]!;
      if (!partnerCreate.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || partnerCreate.data.length !== 1 || partnerCreate.data[0] !== 1 || !partnerCreate.keys[0]?.pubkey.equals(from) || !partnerCreate.keys[1]?.pubkey.equals(partnerDst) || !partnerCreate.keys[2]?.pubkey.equals(partnerWallet) || !partnerCreate.keys[3]?.pubkey.equals(mint)) {
        fail("Unexpected partner token account in the claim link transaction.");
      }
      const partnerXfer = rest[6]!;
      if (!partnerXfer.programId.equals(TOKEN_PROGRAM_ID) || partnerXfer.data[0] !== 12 || partnerXfer.data.length !== 10) fail("Expected the referral partner fee transfer.");
      if (!partnerXfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from)) || !partnerXfer.keys[1]?.pubkey.equals(mint) || !partnerXfer.keys[2]?.pubkey.equals(partnerDst) || !partnerXfer.keys[3]?.pubkey.equals(from)) fail("The referral partner share doesn't go to the partner.");
      if (partnerXfer.data.readBigUInt64LE(1) !== plan.partner.partnerFeeRaw || partnerXfer.data[9] !== USDC_DECIMALS) fail("The referral partner share changed since review.");
      if (feeXfer.data.readBigUInt64LE(1) + partnerXfer.data.readBigUInt64LE(1) !== plan.feeRaw) fail("The SolPortal fee changed since review.");
    }
  }
}

/* ---------------- sweep (claim or take back; the one-time key signs) ---------------- */

/**
 * What a USDC associated token account address actually holds (claim-client.ts validates program
 * owner, exact 165-byte shape, mint, token owner, and state before naming one valid or frozen).
 * `unusable` is anything else sitting at the address: a plain dusted account, the wrong program,
 * shape, mint, owner, or state. It is never transferred from or closed.
 */
export type AtaState =
  | { kind: "absent" }
  | { kind: "valid"; amountRaw: bigint }
  | { kind: "frozen"; amountRaw: bigint }
  | { kind: "unusable"; reason: string };

export type ClaimHoldings = {
  /** SOL in the one-time account. */
  lamports: number;
  /** USDC raw amount in a valid or frozen token account (0n when absent or unusable). */
  usdcRaw: bigint;
  /** A correctly identified USDC token account exists (valid or frozen only, never plain dust). */
  usdcAccount: boolean;
  /** The validated state of the one-time account's USDC token account. */
  ata: AtaState;
};

export function holdingsEmpty(h: ClaimHoldings): boolean {
  return h.lamports === 0 && h.ata.kind !== "valid" && h.ata.kind !== "frozen";
}

/**
 * Something is there, but no more SOL than the sweep's own network fee and no valid USDC or
 * recoverable token-account rent: "too little to pay its network fee", never ready 0 SOL and
 * never falsely empty.
 */
export function claimDust(h: ClaimHoldings, _charity = false): boolean {
  if (holdingsEmpty(h) || h.ata.kind === "valid" || h.ata.kind === "frozen") return false;
  // Charity or not, at/below the fee nothing can close; above it recovery-first can.
  return h.lamports <= SWEEP_FEE_LAMPORTS;
}

/** True when two holdings reads disagree on lamports, USDC, or token-account state. */
export function holdingsChanged(a: ClaimHoldings, b: ClaimHoldings): boolean {
  if (a.lamports !== b.lamports || a.usdcRaw !== b.usdcRaw || a.usdcAccount !== b.usdcAccount || a.ata.kind !== b.ata.kind) return true;
  if ((a.ata.kind === "valid" || a.ata.kind === "frozen") && (b.ata.kind === "valid" || b.ata.kind === "frozen")) return a.ata.amountRaw !== b.ata.amountRaw;
  if (a.ata.kind === "unusable" && b.ata.kind === "unusable") return a.ata.reason !== b.ata.reason;
  return false;
}

export type SweepPlan = {
  network: ClaimNetwork;
  claimAddress: string;
  to: string;
  /** From the decoded c2 fragment (receiver) or stored fragment (take-back). */
  charity?: boolean;
  /** Fresh balances for final rent-exempt allocation (charity only; absent = assume funded). */
  poolLamports?: number;
  destLamports?: number;
  holdings: ClaimHoldings;
  /** The validated state of the receiver's USDC token account. */
  receiverAta: AtaState;
  tokenRentLamports?: number;
};

/** USDC actually moves only out of a valid account holding some. */
function usdcMoving(p: SweepPlan): boolean {
  return p.holdings.ata.kind === "valid" && p.holdings.usdcRaw > 0n;
}

function sweepAvailableLamports(p: SweepPlan): number {
  const rent = usdcMoving(p) && p.receiverAta.kind === "absent" ? (p.tokenRentLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS) : 0;
  return p.holdings.lamports - SWEEP_FEE_LAMPORTS - rent;
}

/**
 * Exact charity leg. Normal prefunded links pay 300,000. Recovery-first short holdings:
 * after the sweep fee and any receiver token-account rent, charity gets what is left up to
 * 300,000 and the destination gets the rest, so a drained link never traps its USDC/SOL.
 */
export function sweepCharityLamports(p: SweepPlan): number {
  if (!p.charity) return 0;
  const available = Math.max(0, sweepAvailableLamports(p));
  let charity = Math.min(CLAIM_CHARITY_LAMPORTS, available);
  // Final rent-exempt rule: charity is capped at exactly 300,000, never topped up from
  // the receiver. If a drained pool cannot land that leg rent-exempt, charity is 0 and
  // the destination recovers everything rather than trapping the claim.
  if (p.poolLamports !== undefined && charity > 0 && p.poolLamports + charity < SYSTEM_RENT_LAMPORTS) charity = 0;
  // A brand-new destination likewise needs the minimum total. Shrink charity first
  // so the receiver leg can land; validate refuses when nothing can land there.
  if (p.destLamports !== undefined) {
    const closeRent = p.holdings.ata.kind === "valid" ? (p.tokenRentLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS) : 0;
    const destNeed = Math.max(0, SYSTEM_RENT_LAMPORTS - p.destLamports - closeRent);
    const dest = available - charity;
    if (dest < destNeed) charity = Math.max(0, charity - (destNeed - dest));
    if (p.poolLamports !== undefined && charity > 0 && p.poolLamports + charity < SYSTEM_RENT_LAMPORTS) charity = 0;
  }
  return charity;
}

/**
 * SOL that moves to the destination in the final transfer (the one-time account ends at exactly 0).
 * Receiver token-account rent comes out only when USDC is actually moving into an absent account:
 * a zero-USDC claim account is simply closed, with no receiver rent deducted.
 */
export function sweepSolLamports(p: SweepPlan): number {
  return Math.max(0, sweepAvailableLamports(p) - sweepCharityLamports(p));
}

export const CLAIM_FROZEN_MESSAGE = "This link's USDC account is frozen, so its USDC can't move. Nothing was sent.";
export const CLAIM_DUST_MESSAGE = "This link holds too little to pay its network fee.";

/**
 * Validates a sweep plan against itself: addresses, holdings/ATA consistency, rent and fee math.
 * Shared by the builder and the exact guard so the two can never disagree about what a plan means.
 * No value cap here, deliberately: the 0.5 SOL cap governs what SolPortal places in a link, and
 * an outside topup must not trap the original funds (see the header).
 */
function validateSweepPlan(p: SweepPlan): { claim: PublicKey; to: PublicKey; sol: number; charity: number; closeAta: boolean } {
  let claim: PublicKey;
  let to: PublicKey;
  try {
    claim = new PublicKey(p.claimAddress);
    to = new PublicKey(p.to);
  } catch {
    throw new Error("Enter a valid Solana address.");
  }
  if (claim.toBase58() !== p.claimAddress || to.toBase58() !== p.to) throw new Error("Enter a valid Solana address.");
  if (claim.equals(to)) throw new Error("Pick a different address to receive this.");
  if (p.charity !== undefined && typeof p.charity !== "boolean") throw new Error("This link's charity choice could not be read. Nothing was sent.");
  if (p.charity && p.network !== "mainnet") throw new Error("Charity claim links are mainnet-only. Nothing was sent.");
  if (p.charity && (p.to === CLAIM_CHARITY_POOL || p.claimAddress === CLAIM_CHARITY_POOL)) {
    throw new Error("Pick a wallet address, not the charity pool, to receive this. Nothing was sent.");
  }
  const h = p.holdings;
  if (!Number.isSafeInteger(h.lamports) || h.lamports < 0 || typeof h.usdcRaw !== "bigint" || h.usdcRaw < 0n) throw new Error("This link's holdings could not be read. Nothing was sent.");
  if (h.usdcAccount !== (h.ata.kind === "valid" || h.ata.kind === "frozen")) throw new Error("This link's holdings could not be read. Nothing was sent.");
  if ((h.ata.kind === "valid" || h.ata.kind === "frozen") && h.ata.amountRaw !== h.usdcRaw) throw new Error("This link's holdings could not be read. Nothing was sent.");
  if ((h.ata.kind === "absent" || h.ata.kind === "unusable") && h.usdcRaw !== 0n) throw new Error("This link's holdings could not be read. Nothing was sent.");
  if (p.tokenRentLamports !== undefined && (!Number.isSafeInteger(p.tokenRentLamports) || p.tokenRentLamports <= 0)) throw new Error("Token account rent could not be read. Nothing was sent.");
  for (const bal of [p.poolLamports, p.destLamports]) {
    if (bal !== undefined && (!Number.isSafeInteger(bal) || bal < 0)) throw new Error("A balance could not be read. Nothing was sent.");
  }
  // A correctly identified frozen USDC account refuses plainly rather than sweeping the SOL and
  // stranding the USDC. A frozen account holding no USDC strands nothing, so the SOL still moves
  // and that account is left untouched.
  if (h.ata.kind === "frozen" && h.usdcRaw > 0n) throw new Error(CLAIM_FROZEN_MESSAGE);
  if (usdcMoving(p) && (p.receiverAta.kind === "unusable" || p.receiverAta.kind === "frozen")) {
    throw new Error("That address's USDC account can't receive USDC. Pick another address. Nothing was sent.");
  }
  const closeAta = h.ata.kind === "valid";
  if (sweepAvailableLamports(p) < 0) {
    throw new Error(usdcMoving(p) && p.receiverAta.kind === "absent"
      ? "This link was drained below its network fee plus token-account rent. Add a little SOL to the link, then claim again. Nothing was sent."
      : "This link doesn't hold enough SOL to pay its own network fee.");
  }
  const charity = sweepCharityLamports(p);
  const sol = sweepSolLamports(p);
  if (p.charity && p.destLamports !== undefined && sol > 0 && p.destLamports + sol + (closeAta ? (p.tokenRentLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS) : 0) < SYSTEM_RENT_LAMPORTS) {
    throw new Error("That address is brand new and this link can't leave it rent-exempt. Pick a wallet that already holds SOL. Nothing was sent.");
  }
  if (sol === 0 && charity === 0 && !usdcMoving(p) && !closeAta) throw new Error(CLAIM_DUST_MESSAGE);
  return { claim, to, sol, charity, closeAta };
}

/**
 * Moves everything from the one-time account to `to`, paid by the one-time account itself:
 * USDC (create the receiver's account only when it is absent and USDC is moving, transfer all,
 * close a valid claim account with its rent to the receiver), then all remaining SOL so the
 * one-time account closes at 0. An unusable account at the claim ATA address is never touched
 * and never blocks the SOL.
 */
export function buildSweepTx(p: SweepPlan, blockhash: string, lastValidBlockHeight: number, mainnetEnabled: boolean = claimLinksMainnetEnabled()): Transaction {
  assertClaimNetworkAllowed(p.network, mainnetEnabled);
  const { claim, to, sol, charity, closeAta } = validateSweepPlan(p);
  const tx = new Transaction({ feePayer: claim, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: SWEEP_CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SWEEP_CU_PRICE_MICRO_LAMPORTS }),
  );
  if (closeAta) {
    const mint = new PublicKey(USDC_MINTS[p.network]);
    const ours = getAssociatedTokenAddressSync(mint, claim);
    if (usdcMoving(p)) {
      const theirs = getAssociatedTokenAddressSync(mint, to, true);
      if (p.receiverAta.kind === "absent") tx.add(createAssociatedTokenAccountIdempotentInstruction(claim, theirs, to, mint));
      tx.add(createTransferCheckedInstruction(ours, mint, theirs, claim, p.holdings.usdcRaw, USDC_DECIMALS));
    }
    tx.add(createCloseAccountInstruction(ours, to, claim));
  }
  if (charity > 0) tx.add(SystemProgram.transfer({ fromPubkey: claim, toPubkey: new PublicKey(CLAIM_CHARITY_POOL), lamports: charity }));
  if (sol > 0) tx.add(SystemProgram.transfer({ fromPubkey: claim, toPubkey: to, lamports: sol }));
  return tx;
}

/**
 * Exact guard on a sweep about to be signed. Independently decodes the whole transaction, not
 * just its destinations: fee payer, exact compute-budget limit and price, the exact optional
 * idempotent token-account create, checked USDC transfer, close, and SOL transfer, in the exact
 * sequence and count the validated plan calls for. No extras, duplicates, foreign programs,
 * changed accounts, flags, amounts, or decimals. Deliberately no value cap: validated holdings
 * above the creation cap (an outside topup) sweep in full, because trapping them would trap the
 * original funds too, and anyone holding the bearer key could bypass a UI cap anyway.
 */
export function checkSweepTx(tx: Transaction, p: SweepPlan, mainnetEnabled: boolean = claimLinksMainnetEnabled()): void {
  if (!claimNetworkAllowed(p.network, mainnetEnabled)) throw new Error(`${CLAIM_DEVNET_ONLY_MESSAGE} Nothing was sent.`);
  const fail = (why: string): never => {
    throw new Error(`${why} Nothing was sent.`);
  };
  const { claim, to, sol, charity, closeAta } = validateSweepPlan(p);
  if (!tx.feePayer?.equals(claim)) fail("Unexpected fee payer in the sweep.");
  const ixs = tx.instructions;
  const mint = new PublicKey(USDC_MINTS[p.network]);
  const ours = getAssociatedTokenAddressSync(mint, claim);
  const theirs = getAssociatedTokenAddressSync(mint, to, true);
  const want: Array<"limit" | "price" | "create" | "usdc" | "close" | "charity" | "sol"> = ["limit", "price"];
  if (usdcMoving(p) && p.receiverAta.kind === "absent") want.push("create");
  if (usdcMoving(p)) want.push("usdc");
  if (closeAta) want.push("close");
  if (charity > 0) want.push("charity");
  if (sol > 0) want.push("sol");
  if (ixs.length !== want.length) fail("Unexpected instructions in the sweep.");
  const keys = (ix: TransactionInstruction, expected: Array<[PublicKey, boolean, boolean]>) => {
    if (ix.keys.length !== expected.length) fail("Unexpected destination or account in the sweep.");
    expected.forEach(([pubkey, isSigner, isWritable], i) => {
      const k = ix.keys[i]!;
      if (!k.pubkey.equals(pubkey) || k.isSigner !== isSigner || k.isWritable !== isWritable) fail("Unexpected destination or account in the sweep.");
    });
  };
  want.forEach((kind, i) => {
    const ix = ixs[i]!;
    if (kind === "limit") {
      if (ix.programId.toBase58() !== COMPUTE_BUDGET_ID || ix.data.length !== 5 || ix.data[0] !== 2 || ix.data.readUInt32LE(1) !== SWEEP_CU_LIMIT) fail("Unexpected compute budget in the sweep.");
      keys(ix, []);
    } else if (kind === "price") {
      if (ix.programId.toBase58() !== COMPUTE_BUDGET_ID || ix.data.length !== 9 || ix.data[0] !== 3 || ix.data.readBigUInt64LE(1) !== BigInt(SWEEP_CU_PRICE_MICRO_LAMPORTS)) fail("Unexpected compute budget in the sweep.");
      keys(ix, []);
    } else if (kind === "create") {
      if (!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || ix.data.length !== 1 || ix.data[0] !== 1) fail("Unexpected token account create in the sweep.");
      keys(ix, [
        [claim, true, true],
        [theirs, false, true],
        [to, false, false],
        [mint, false, false],
        [SystemProgram.programId, false, false],
        [TOKEN_PROGRAM_ID, false, false],
      ]);
    } else if (kind === "usdc") {
      if (!ix.programId.equals(TOKEN_PROGRAM_ID) || ix.data.length !== 10 || ix.data[0] !== 12) fail("Expected a checked USDC transfer in the sweep.");
      if (ix.data.readBigUInt64LE(1) !== p.holdings.usdcRaw || ix.data[9] !== USDC_DECIMALS) fail("The USDC amount changed since review.");
      keys(ix, [
        [ours, false, true],
        [mint, false, false],
        [theirs, false, true],
        [claim, true, false],
      ]);
    } else if (kind === "close") {
      if (!ix.programId.equals(TOKEN_PROGRAM_ID) || ix.data.length !== 1 || ix.data[0] !== 9) fail("Expected a token account close in the sweep.");
      keys(ix, [
        [ours, false, true],
        [to, false, true],
        [claim, true, false],
      ]);
    } else if (kind === "charity") {
      if (!ix.programId.equals(SystemProgram.programId) || ix.data.length !== 12 || ix.data.readUInt32LE(0) !== 2) fail("Expected the charity transfer in the sweep.");
      if (ix.data.readBigUInt64LE(4) !== BigInt(charity)) fail("The charity amount changed since review.");
      keys(ix, [
        [claim, true, true],
        [new PublicKey(CLAIM_CHARITY_POOL), false, true],
      ]);
    } else {
      if (!ix.programId.equals(SystemProgram.programId) || ix.data.length !== 12 || ix.data.readUInt32LE(0) !== 2) fail("Expected a SOL transfer in the sweep.");
      if (ix.data.readBigUInt64LE(4) !== BigInt(sol)) fail("The SOL amount changed since review.");
      keys(ix, [
        [claim, true, true],
        [to, false, true],
      ]);
    }
  });
}

export type ClaimStatus = "unclaimed" | "empty";

export function claimStatus(h: ClaimHoldings): ClaimStatus {
  return holdingsEmpty(h) ? "empty" : "unclaimed";
}

/**
 * What the receiver gets, for display: a headline amount plus an exact detail line. Null when
 * the link is empty or dust (nothing can actually be received; claimDust tells those apart).
 *
 * A SolPortal SOL link carries a known 2,000-lamport remainder (the 10,000 reserve less the
 * 8,000 sweep fee), so the headline may drop it ONLY when what is left is a clean typed amount
 * (a multiple of 100,000 lamports, i.e. at most four SOL decimals). An arbitrary topup almost
 * never lands there, and the detail always states the exact lamports either way, so the headline
 * can be friendly without ever being the record. USDC detail names the exact USDC and the SOL in
 * the link before the network fee and any receiver token-account rent, because the exact SOL the
 * receiver ends with is not known until their token account is read; it does not guess.
 */
export function claimSummary(h: ClaimHoldings, charity = false): { token: ClaimToken; amount: string; detail: string } | null {
  if (holdingsEmpty(h) || claimDust(h, charity)) return null;
  if (h.usdcRaw > 0n && (h.ata.kind === "valid" || h.ata.kind === "frozen")) {
    const usdc = formatRaw(h.usdcRaw, USDC_DECIMALS);
    const frozen = h.ata.kind === "frozen" ? " This USDC account is frozen, so its USDC can't move." : "";
    const shortUsdc = h.ata.kind === "valid" && h.lamports < SWEEP_FEE_LAMPORTS + TOKEN_ACCOUNT_RENT_LAMPORTS;
    const charityLine = charity && h.ata.kind !== "frozen"
      ? shortUsdc
        ? " This link was drained below its network fee plus token-account rent, so it needs a little SOL added before it can claim; then up to 0.0003 SOL goes to the charity pool and you get the full USDC."
        : h.lamports >= SWEEP_FEE_LAMPORTS + TOKEN_ACCOUNT_RENT_LAMPORTS + CLAIM_CHARITY_LAMPORTS
          ? " 0.0003 SOL goes to the charity pool when this closes through SolPortal; you still get the full USDC."
          : " Up to 0.0003 SOL goes to the charity pool when this closes through SolPortal — if the link was drained, the pool gets what is left after the network fee and any token-account rent, and you get the rest plus the full USDC."
      : shortUsdc
        ? " This link was drained below its network fee plus token-account rent, so it needs a little SOL added before it can claim."
        : "";
    return {
      token: "USDC",
      amount: usdc,
      detail: `Exactly ${usdc} USDC, plus ${formatRaw(BigInt(h.lamports), 9)} SOL in the link before the network fee and any token-account rent.${charityLine}${frozen}`,
    };
  }
  const available = Math.max(0, h.lamports - SWEEP_FEE_LAMPORTS);
  const charityLamports = charity ? Math.min(CLAIM_CHARITY_LAMPORTS, available) : 0;
  const receive = available - charityLamports;
  const remainder = SWEEP_FEE_RESERVE_LAMPORTS - SWEEP_FEE_LAMPORTS;
  const clean = receive > remainder && (receive - remainder) % 100_000 === 0 ? receive - remainder : receive;
  const rent = h.ata.kind === "valid" ? ", plus the closed token account's rent" : "";
  const unusable = h.ata.kind === "unusable" ? " A token account at this link could not be verified and will not move." : "";
  const charityLine = charity
    ? ` Up to ${formatRaw(BigInt(charityLamports), 9)} SOL goes to the charity pool when this closes through SolPortal.`
    : "";
  return {
    token: "SOL",
    amount: formatRaw(BigInt(clean), 9),
    detail: `Exactly ${formatRaw(BigInt(receive), 9)} SOL (${receive.toLocaleString("en-US")} lamports) after the network fee${rent}.${charityLine}${unusable}`,
  };
}
