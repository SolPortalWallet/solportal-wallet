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
 * VITE_CLAIM_LINKS_MAINNET is "true" (claim-flags.ts, off by default). With the flag on, what
 * SolPortal will PLACE in one mainnet link is capped at MAINNET_BETA_CAP_SOL (0.5 SOL) of value,
 * rent and reserve included, and simulated before signing. The cap is a creation rule, not a
 * recovery rule: SOL, USDC, BONK or PUMP someone later tops a bearer account up with still sweeps in
 * full, after the exact validated holdings are shown, so outside money can never trap the original.
 *
 * SPL assets are one registry descriptor table (CLAIM_SPL_ASSETS): USDC first (grandfathered —
 * its mint carries a live freeze authority and existing frozen handling), BONK second (Phase 1,
 * mainnet only, exact pinned mint, no live freeze authority tolerated at seal time), PUMP third
 * (mainnet only, exact pinned Token-2022 mint; its extensions are re-read at seal time and any
 * transfer fee, set transfer hook, permanent delegate, non-transferable, confidential, pausable
 * or default-frozen state refuses, so the receiver still gets the full amount). SOL stays
 * the native special case. The bearer fragment is seed-only and unchanged, so old SOL/USDC/BONK
 * links are byte-identical; the receiver/take-back discovers each pinned asset's token account
 * on-chain and sweeps every valid holding. Copycat mints are never read.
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
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@/lib/vela/spl-lite";
import { MAINNET_BETA_CAP_SOL } from "../../../extension/src/shared/networks.ts";
import { claimLinksMainnetEnabled, referralLinksEnabled } from "@/lib/vela/claim-flags";
import { assertPriorityWithinCap, readComputeBudget, SEND_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";
import { NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS, SYSTEM_ACCOUNT_RENT_LAMPORTS, step3RentFallbackLamports } from "@/lib/vela/rent";
import { DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { partnerFeeShareRaw, pinnedPartnerWallet, resolveClaimPartnerSplit, type ClaimPartnerSplit } from "@/lib/vela/partner-wallets";
import { freshSendPrice, type PriceQuote } from "@/lib/vela/send-contract";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export type ClaimNetwork = "mainnet" | "devnet";
export type ClaimToken = "SOL" | "USDC" | "BONK" | "PUMP";
/** Selector order on the Solana tab: SOL, then USDC, then BONK, then PUMP after BONK. */
export const CLAIM_TOKENS: readonly ClaimToken[] = ["SOL", "USDC", "BONK", "PUMP"];

export const CLAIM_ORIGIN = "https://app.solportalwallet.com";
const LAMPORTS = 1_000_000_000;

/** USDC mints (Circle). Devnet: Circle's devnet USDC. */
export const USDC_MINTS: Record<ClaimNetwork, string> = {
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
};
export const USDC_DECIMALS = 6;

/** BONK exact pinned mint (registry identity, never symbol). Mainnet only. */
export const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
export const BONK_DECIMALS = 5;
/** Half the SPL send unit ceiling (3,000,000 BONK in spl-send.ts): 1,500,000 BONK in raw units. */
export const BONK_CLAIM_UNIT_CEILING_RAW = 150_000_000_000n;
/** Real hash-pinned BONK logo (send-picker.ts pin; sha256 74c813c7…de68). Never redrawn. */
export const BONK_LOGO_PATH = `/tokens/market/${BONK_MINT}.svg`;

/** PUMP exact pinned mint (spl-send registry identity, never symbol). Mainnet only, Token-2022. */
export const PUMP_MINT = "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn";
export const PUMP_DECIMALS = 6;
/** Half the SPL send unit ceiling (15,000 PUMP in spl-send.ts): 7,500 PUMP in raw units. */
export const PUMP_CLAIM_UNIT_CEILING_RAW = 7_500_000_000n;
/** Real hash-pinned PUMP logo (send-picker.ts pin; sha256 a4789c39…a16c3f4). Never redrawn. */
export const PUMP_LOGO_PATH = `/tokens/market/${PUMP_MINT}.svg`;
/**
 * A PUMP associated token account is 175 bytes (165 base + account-type byte +
 * ImmutableOwner + TransferHookAccount; simulated create verified 2027-01-02),
 * so its rent exceeds the classic 165-byte figure. The sender escrows a larger
 * 512-byte step-rent allowance in the link; the sweep deducts the live rent for
 * the real 175-byte account and the leftover sweeps to the receiver as SOL.
 */
export const PUMP_ATA_SIZE_BYTES = 175;
export const PUMP_RENT_ALLOWANCE_LAMPORTS = step3RentFallbackLamports(512);

/**
 * One claimable SPL asset. `claimable` is per network (a null mint means the
 * asset is never sealed, read or swept on that network). `freezePolicy`:
 * USDC is grandfathered (live freeze authority on its mint, existing frozen
 * handling); a new asset refuses at seal time if a freeze authority is live,
 * because a frozen receiver account would strand the receiver's full amount.
 */
export type ClaimSplAsset = {
  token: "USDC" | "BONK" | "PUMP";
  mints: Record<ClaimNetwork, string | null>;
  decimals: number;
  programId: string;
  /** Hard amount ceiling in raw units, or null when only the value cap binds. */
  unitCeilingRaw: bigint | null;
  freezePolicy: "grandfathered" | "refuse-live";
  /** Envelope stamp overlay logo, or null to leave the baked art untouched. */
  logoPath: string | null;
  /** Associated token account size in bytes (165 classic; Token-2022 can exceed it). */
  ataSizeBytes: number;
  /**
   * SOL the sender escrows per token account of this asset (receiver rent in
   * the link; claim/fee/partner rents counted at the same allowance in the cap
   * and review, so totals never understate). Classic assets escrow the exact
   * 165-byte rent; PUMP escrows the larger 512-byte allowance above.
   */
  rentAllowanceLamports: number;
};

export const CLAIM_SPL_ASSETS: readonly ClaimSplAsset[] = [
  {
    token: "USDC",
    mints: { mainnet: USDC_MINTS.mainnet, devnet: USDC_MINTS.devnet },
    decimals: USDC_DECIMALS,
    programId: TOKEN_PROGRAM_ID.toBase58(),
    unitCeilingRaw: null,
    freezePolicy: "grandfathered",
    logoPath: null,
    ataSizeBytes: 165,
    rentAllowanceLamports: NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS,
  },
  {
    token: "BONK",
    mints: { mainnet: BONK_MINT, devnet: null },
    decimals: BONK_DECIMALS,
    programId: TOKEN_PROGRAM_ID.toBase58(),
    unitCeilingRaw: BONK_CLAIM_UNIT_CEILING_RAW,
    freezePolicy: "refuse-live",
    logoPath: BONK_LOGO_PATH,
    ataSizeBytes: 165,
    rentAllowanceLamports: NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS,
  },
  {
    token: "PUMP",
    mints: { mainnet: PUMP_MINT, devnet: null },
    decimals: PUMP_DECIMALS,
    programId: TOKEN_2022_PROGRAM_ID.toBase58(),
    unitCeilingRaw: PUMP_CLAIM_UNIT_CEILING_RAW,
    freezePolicy: "refuse-live",
    logoPath: PUMP_LOGO_PATH,
    ataSizeBytes: PUMP_ATA_SIZE_BYTES,
    rentAllowanceLamports: PUMP_RENT_ALLOWANCE_LAMPORTS,
  },
];

/** The pinned descriptor for an SPL claim token, or null for SOL/unknown. */
export function claimSplAsset(token: ClaimToken): ClaimSplAsset | null {
  return CLAIM_SPL_ASSETS.find((a) => a.token === token) ?? null;
}

/** Exact pinned mint for a token on a network, or null (SOL, or not claimable there). */
export function claimMint(token: ClaimToken, network: ClaimNetwork): string | null {
  return claimSplAsset(token)?.mints[network] ?? null;
}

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
  return token === "SOL" ? 9 : (claimSplAsset(token)?.decimals ?? USDC_DECIMALS);
}

/** SOL that goes into the one-time account (beyond the tokens themselves). */
export function fundingLamports(token: ClaimToken, amountRaw: bigint): number {
  if (token === "SOL") return Number(amountRaw) + SWEEP_FEE_RESERVE_LAMPORTS;
  // SPL: rent allowance for the receiver's token account (if they don't have
  // one) plus the sweep-fee reserve, so the receiver needs no SOL of their own.
  return (claimSplAsset(token)?.rentAllowanceLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS) + SWEEP_FEE_RESERVE_LAMPORTS;
}

export type LimitCheck = { ok: true } | { ok: false; reason: string };

/**
 * Parses an /api/send-price response body into the two-source quote pair
 * freshSendPrice judges (SOL per whole coin, per source). Anything malformed
 * is a null quote, which freshSendPrice refuses — never a guessed price.
 */
export function claimCoinQuotes(body: unknown): [PriceQuote | null, PriceQuote | null] {
  const quotes = (body as { quotes?: unknown } | null)?.quotes;
  if (!Array.isArray(quotes)) return [null, null];
  const parsed = quotes.slice(0, 2).map((q): PriceQuote | null => {
    const r = q as { tokenUsd?: unknown; solUsd?: unknown; atMs?: unknown } | null;
    if (!r || typeof r.tokenUsd !== "number" || typeof r.solUsd !== "number" || typeof r.atMs !== "number") return null;
    if (!Number.isFinite(r.tokenUsd) || !Number.isFinite(r.solUsd) || r.tokenUsd <= 0 || r.solUsd <= 0) return null;
    return { solPerUnit: r.tokenUsd / r.solUsd, atMs: r.atMs };
  });
  return [parsed[0] ?? null, parsed[1] ?? null];
}

/**
 * Rules before a link can be made. Every network: the one-time account must be rent-exempt.
 * Mainnet: the link's value must fit the 0.5 SOL beta cap (USDC valued at the live SOL price;
 * BONK/PUMP dual-capped — the unit ceiling AND 0.5 SOL of total debit including the
 * 0.5% fee, every token-account rent allowance and the sweep reserve, lower wins, valued at a
 * fresh two-source price; stale, divergent or missing price means no link).
 */
export function checkClaimAmount(input: {
  network: ClaimNetwork;
  token: ClaimToken;
  amountRaw: bigint | null;
  solPriceUsd: number | null;
  rentMinLamports?: number;
  mainnetEnabled?: boolean;
  /** BONK/PUMP two-source quotes (SOL per whole coin) from /api/send-price. */
  coinQuotes?: [PriceQuote | null, PriceQuote | null];
  nowMs?: number;
  /** A referral split adds the partner token-account rent to the total debit. */
  partnerSplit?: boolean;
}): LimitCheck {
  const { network, token, amountRaw } = input;
  if (!claimNetworkAllowed(network, input.mainnetEnabled ?? claimLinksMainnetEnabled())) return { ok: false, reason: CLAIM_DEVNET_ONLY_MESSAGE };
  if (amountRaw === null || amountRaw <= 0n) return { ok: false, reason: "Enter an amount." };
  const asset = claimSplAsset(token);
  if (asset && !asset.mints[network]) return { ok: false, reason: `${token} claim links are mainnet only.` };
  if (asset?.unitCeilingRaw !== null && asset?.unitCeilingRaw !== undefined && amountRaw > asset.unitCeilingRaw) {
    return { ok: false, reason: `Beta limit for claim links: up to ${formatRaw(asset.unitCeilingRaw, asset.decimals)} ${token} per link.` };
  }
  const rentMin = input.rentMinLamports ?? SYSTEM_RENT_LAMPORTS;
  if (fundingLamports(token, amountRaw) < rentMin) {
    return { ok: false, reason: `Solana needs at least ${formatRaw(BigInt(rentMin - SWEEP_FEE_RESERVE_LAMPORTS), 9)} SOL in a new account. Send a bit more.` };
  }
  if (network !== "mainnet") return { ok: true };
  if (token === "SOL") {
    return fundingLamports(token, amountRaw) > CLAIM_CAP_LAMPORTS ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
  }
  if (asset?.unitCeilingRaw !== null && asset?.unitCeilingRaw !== undefined) {
    const quotes = input.coinQuotes ?? [null, null];
    const price = freshSendPrice(quotes[0], quotes[1], input.nowMs ?? Date.now());
    if (!price.ok) {
      return { ok: false, reason: `Can't get a fresh ${token} price right now, so the ${CLAIM_CAP_SOL} SOL beta limit can't be checked. Try again shortly.` };
    }
    // Total debit, bigint only: amount + 0.5% fee valued at the higher of the
    // two fresh quotes (freshSendPrice already picked it), plus every SOL
    // rent/reserve the sender places — receiver rent allowance + sweep
    // reserve inside fundingLamports, the claim token account's rent, the
    // fee token account's rent, and the partner's when split. The price is
    // scaled to nano-lamports per whole coin and rounded UP, and the value
    // division rounds UP, so float error can only refuse a borderline link.
    const debitRaw = amountRaw + claimFeeRaw(amountRaw);
    const nanoLamportsPerCoin = BigInt(Math.ceil(price.value * 1_000_000_000_000_000));
    if (nanoLamportsPerCoin <= 0n) return { ok: false, reason: OVER_CLAIM_CAP_MESSAGE };
    const scale = 10n ** BigInt(asset.decimals) * 1_000_000n;
    const valueLamports = (debitRaw * nanoLamportsPerCoin + scale - 1n) / scale;
    const rents = BigInt(fundingLamports(token, amountRaw)) + 2n * BigInt(asset.rentAllowanceLamports) +
      (input.partnerSplit ? BigInt(asset.rentAllowanceLamports) : 0n);
    return valueLamports + rents > BigInt(CLAIM_CAP_LAMPORTS) ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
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
  const placed = usdcLamports + BigInt(fundingLamports(token, amountRaw)) + BigInt(TOKEN_ACCOUNT_RENT_LAMPORTS);
  return placed > BigInt(CLAIM_CAP_LAMPORTS) ? { ok: false, reason: OVER_CLAIM_CAP_MESSAGE } : { ok: true };
}

/**
 * Seal-time mint-state recheck for an SPL claim asset, from raw account bytes.
 * The pinned mint must still be exactly what the descriptor says: owned by
 * the pinned program, pinned decimals, initialized. Classic SPL assets must
 * keep the exact 82-byte shape — any extension-bearing account is a different
 * shape and refuses. A Token-2022 asset (PUMP) has its extensions parsed and
 * refuses anything that could keep the receiver from getting the full amount
 * or strand it: a nonzero transfer fee, a set transfer hook, a permanent
 * delegate, non-transferable, confidential, pausable, default-frozen, scaled
 * or interest-bearing state, and any unknown/malformed/duplicate extension.
 * A live freeze authority refuses for refuse-live assets (BONK/PUMP); USDC is
 * grandfathered. Wrong program/decimals/shape always refuses. Never defaults.
 */
export function checkClaimMintState(
  token: ClaimToken,
  network: ClaimNetwork,
  ownerProgram: string,
  data: Uint8Array,
): { ok: true } | { ok: false; reason: string } {
  const asset = claimSplAsset(token);
  if (!asset || !asset.mints[network]) return { ok: false, reason: `${token} claim links aren't available on this network. Nothing was sent.` };
  const paused = `This coin's mint doesn't match the pinned registry, so ${token} claim links are paused for it. Nothing was sent.`;
  if (ownerProgram !== asset.programId) return { ok: false, reason: paused };
  if (data.length < 82) return { ok: false, reason: paused };
  if (data[44] !== asset.decimals) return { ok: false, reason: paused };
  if (data[45] !== 1) return { ok: false, reason: paused };
  // Freeze authority COption tag at offset 46 (mint layout, both programs). A
  // live freeze authority could freeze the receiver's account and strand the
  // full amount, so new assets refuse; USDC keeps its existing handling.
  if (asset.freezePolicy === "refuse-live" && data[46] !== 0) {
    return { ok: false, reason: `This coin can be frozen by its issuer, so ${token} claim links are paused for it. Nothing was sent.` };
  }
  if (asset.programId === TOKEN_PROGRAM_ID.toBase58()) {
    if (data.length !== 82) return { ok: false, reason: paused };
    return { ok: true };
  }
  // Token-2022: extensions live after the 165-byte padded base + account-type
  // byte (1 = mint). A bare 82-byte account under Token-2022 has none.
  if (data.length === 82) return { ok: true };
  if (data.length <= 165 || data[165] !== 1) return { ok: false, reason: paused };
  const seen = new Set<number>();
  let at = 166;
  while (at < data.length) {
    if (at + 4 > data.length) {
      if (data.subarray(at).every((b) => b === 0)) break;
      return { ok: false, reason: paused };
    }
    const type = data[at]! | (data[at + 1]! << 8);
    const len = data[at + 2]! | (data[at + 3]! << 8);
    if (type === 0) {
      if (!data.subarray(at).every((b) => b === 0)) return { ok: false, reason: paused };
      break;
    }
    if (seen.has(type) || at + 4 + len > data.length) return { ok: false, reason: paused };
    seen.add(type);
    const value = data.subarray(at + 4, at + 4 + len);
    switch (type) {
      case 1: { // TransferFeeConfig: any nonzero fee keeps part of the amount
        if (len !== 108) return { ok: false, reason: paused };
        const feeAt = (off: number) => {
          const view = new DataView(value.buffer, value.byteOffset + off, 18);
          return view.getBigUint64(8, true) !== 0n || view.getUint16(16, true) !== 0;
        };
        if (feeAt(72) || feeAt(90)) {
          return { ok: false, reason: `This coin takes a fee out of every transfer, so the receiver wouldn't get the full amount. ${token} claim links are paused for it. Nothing was sent.` };
        }
        break;
      }
      case 3: case 18: case 19: case 20: case 21: case 22: case 23:
        break; // mint-close / metadata / group: no transfer control
      case 6: // DefaultAccountState: frozen-by-default strands the receiver
        if (len < 1 || value[0]! > 2) return { ok: false, reason: paused };
        if (value[0] === 2) {
          return { ok: false, reason: `New accounts for this coin start frozen, so ${token} claim links are paused for it. Nothing was sent.` };
        }
        break;
      case 14: // TransferHook: refuse only when a hook program is set
        if (len !== 64) return { ok: false, reason: paused };
        if (!value.subarray(32, 64).every((b) => b === 0)) {
          return { ok: false, reason: `This coin runs a transfer-hook program on every transfer, so ${token} claim links are paused for it. Nothing was sent.` };
        }
        break;
      case 12:
        return { ok: false, reason: `This coin has a permanent delegate that can move holder balances, so ${token} claim links are paused for it. Nothing was sent.` };
      case 9:
        return { ok: false, reason: `This coin is non-transferable, so ${token} claim links are paused for it. Nothing was sent.` };
      case 4: case 16: case 24:
        return { ok: false, reason: `This coin uses confidential balances SolPortal can't value exactly, so ${token} claim links are paused for it. Nothing was sent.` };
      case 26:
        return { ok: false, reason: `This coin can be paused by its issuer, so ${token} claim links are paused for it. Nothing was sent.` };
      case 25:
        return { ok: false, reason: `This coin rescales displayed amounts, so ${token} claim links are paused for it. Nothing was sent.` };
      case 10:
        return { ok: false, reason: `This coin is interest-bearing, so ${token} claim links are paused for it. Nothing was sent.` };
      default:
        return { ok: false, reason: paused };
    }
    at += 4 + len;
  }
  return { ok: true };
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
  input: { network: ClaimNetwork; token: ClaimToken; from: string; claimAddress: string; amountRaw: bigint; partnerRef?: string | null },
  mainnetEnabled: boolean = claimLinksMainnetEnabled(),
  partnerWallets?: Readonly<Record<string, string>>,
): FundPlan {
  assertClaimNetworkAllowed(input.network, mainnetEnabled);
  const asset = claimSplAsset(input.token);
  if (asset && !asset.mints[input.network]) throw new Error(`${input.token} claim links are mainnet only.`);
  const feeRaw = claimFeeRaw(input.amountRaw);
  const { partnerRef, ...rest } = input;
  return {
    ...rest,
    lamports: fundingLamports(input.token, input.amountRaw),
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
  claimTokenRentLamports: number;
  feeRaw: bigint;
  feeSolLamports: number;
  feeTokenRentLamports: number;
  /** True when half the fee goes to the sender's referral partner. Total fee is unchanged. */
  partnerSplit: boolean;
  partnerFeeRaw: bigint;
  /** Extra token-account rent for the partner leg (0 for SOL or no split), counted in the total. */
  partnerTokenRentLamports: number;
  networkFeeLamports: number;
  totalSenderSolLamports: number;
} {
  if (!Number.isFinite(networkFeeLamports) || networkFeeLamports < 0) throw new Error("The network fee could not be read.");
  const rentAllowance = claimSplAsset(plan.token)?.rentAllowanceLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS;
  const claimTokenRentLamports = plan.token !== "SOL" ? rentAllowance : 0;
  const feeSolLamports = plan.token === "SOL" ? Number(plan.feeRaw) : 0;
  // SPL fee account rent is charged only if that account is new; counted in the total either way,
  // same as the claim token rent above, so the total never understates.
  const feeTokenRentLamports = plan.token !== "SOL" ? rentAllowance : 0;
  // A split SPL fee needs the partner's token account too: same rent rule, counted either way,
  // so a split review total is never understated. A SOL split adds no rent.
  const partnerTokenRentLamports = plan.token !== "SOL" && plan.partner ? rentAllowance : 0;
  return {
    linkSolLamports: plan.lamports,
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

/** The sender's funding transaction: SOL to the one-time account, plus (SPL) its token account and the tokens. */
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
    const asset = claimSplAsset(plan.token);
    const mintAddress = asset?.mints[plan.network];
    if (!asset || !mintAddress) throw new Error(`${plan.token} claim links are mainnet only.`);
    const mint = new PublicKey(mintAddress);
    const programId = new PublicKey(asset.programId);
    const src = getAssociatedTokenAddressSync(mint, from, false, programId);
    const dst = getAssociatedTokenAddressSync(mint, claim, false, programId);
    const feeDst = getAssociatedTokenAddressSync(mint, new PublicKey(plan.feeWallet), false, programId);
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(from, dst, claim, mint, programId),
      createTransferCheckedInstruction(src, mint, dst, from, plan.amountRaw, asset.decimals, [], programId),
      createAssociatedTokenAccountIdempotentInstruction(from, feeDst, new PublicKey(plan.feeWallet), mint, programId),
      createTransferCheckedInstruction(src, mint, feeDst, from, solportalFeeRaw(plan), asset.decimals, [], programId),
    );
    if (plan.partner) {
      const partnerWallet = new PublicKey(plan.partner.wallet);
      const partnerDst = getAssociatedTokenAddressSync(mint, partnerWallet, false, programId);
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(from, partnerDst, partnerWallet, mint, programId),
        createTransferCheckedInstruction(src, mint, partnerDst, from, plan.partner.partnerFeeRaw, asset.decimals, [], programId),
      );
    }
  }
  return tx;
}

const COMPUTE_BUDGET_ID = ComputeBudgetProgram.programId.toBase58();

/**
 * Re-checks the exact instructions about to be signed for a funding transaction (mainnet guard):
 * compute budget within the send priority cap, exactly the expected SOL transfer to the one-time
 * account, and for an SPL asset exactly one idempotent token-account create + one checked transfer of
 * the expected amount into the one-time account's token account for the exact pinned mint.
 * Plus the beta caps (BONK/PUMP: unit ceiling and fresh two-source value cap). Throws to abort.
 */
export function checkFundInstructions(
  ixs: TransactionInstruction[],
  plan: FundPlan,
  solPriceUsd: number | null,
  mainnetEnabled: boolean = claimLinksMainnetEnabled(),
  partnerWallets?: Readonly<Record<string, string>>,
  coin?: { quotes: [PriceQuote | null, PriceQuote | null]; nowMs?: number },
): void {
  const fail: (why: string) => never = (why) => {
    throw new Error(`${why} Nothing was sent.`);
  };
  if (!claimNetworkAllowed(plan.network, mainnetEnabled)) fail(CLAIM_DEVNET_ONLY_MESSAGE);
  const cap = checkClaimAmount({ network: plan.network, token: plan.token, amountRaw: plan.amountRaw, solPriceUsd, mainnetEnabled, coinQuotes: coin?.quotes, nowMs: coin?.nowMs, partnerSplit: plan.partner !== null });
  if (!cap.ok) fail(cap.reason);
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
  if (plan.token !== "SOL") {
    const asset = claimSplAsset(plan.token);
    const mintAddress = asset?.mints[plan.network];
    if (!asset || !mintAddress) fail(`${plan.token} claim links are mainnet only.`);
    const mint = new PublicKey(mintAddress);
    const programId = new PublicKey(asset.programId);
    const dst = getAssociatedTokenAddressSync(mint, claim, false, programId);
    const create = rest[1]!;
    if (!create.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || create.data.length !== 1 || create.data[0] !== 1 || !create.keys[0]?.pubkey.equals(from) || !create.keys[1]?.pubkey.equals(dst) || !create.keys[2]?.pubkey.equals(claim) || !create.keys[3]?.pubkey.equals(mint) || !create.keys[5]?.pubkey.equals(programId)) {
      fail("Unexpected token account in the claim link transaction.");
    }
    const xfer = rest[2]!;
    if (!xfer.programId.equals(programId) || xfer.data[0] !== 12 || xfer.data.length !== 10) fail(`Expected a ${plan.token} transfer to the claim link.`);
    if (!xfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from, false, programId)) || !xfer.keys[1]?.pubkey.equals(mint) || !xfer.keys[2]?.pubkey.equals(dst) || !xfer.keys[3]?.pubkey.equals(from)) fail(`The ${plan.token} transfer doesn't go to this claim link.`);
    if (xfer.data.readBigUInt64LE(1) !== plan.amountRaw || xfer.data[9] !== asset.decimals) fail(`The ${plan.token} amount changed since review.`);
    const feeWallet = new PublicKey(DEFAULT_FEE_WALLET);
    const feeDst = getAssociatedTokenAddressSync(mint, feeWallet, false, programId);
    const feeCreate = rest[3]!;
    if (!feeCreate.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || feeCreate.data.length !== 1 || feeCreate.data[0] !== 1 || !feeCreate.keys[0]?.pubkey.equals(from) || !feeCreate.keys[1]?.pubkey.equals(feeDst) || !feeCreate.keys[2]?.pubkey.equals(feeWallet) || !feeCreate.keys[3]?.pubkey.equals(mint) || !feeCreate.keys[5]?.pubkey.equals(programId)) {
      fail("Unexpected fee token account in the claim link transaction.");
    }
    const feeXfer = rest[4]!;
    if (!feeXfer.programId.equals(programId) || feeXfer.data[0] !== 12 || feeXfer.data.length !== 10) fail("Expected the SolPortal fee transfer.");
    if (!feeXfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from, false, programId)) || !feeXfer.keys[1]?.pubkey.equals(mint) || !feeXfer.keys[2]?.pubkey.equals(feeDst) || !feeXfer.keys[3]?.pubkey.equals(from)) fail("The SolPortal fee doesn't go to SolPortal.");
    if (feeXfer.data.readBigUInt64LE(1) !== solportalFeeRaw(plan) || feeXfer.data[9] !== asset.decimals) fail("The SolPortal fee changed since review.");
    if (plan.partner) {
      const partnerWallet = new PublicKey(plan.partner.wallet);
      const partnerDst = getAssociatedTokenAddressSync(mint, partnerWallet, false, programId);
      const partnerCreate = rest[5]!;
      if (!partnerCreate.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || partnerCreate.data.length !== 1 || partnerCreate.data[0] !== 1 || !partnerCreate.keys[0]?.pubkey.equals(from) || !partnerCreate.keys[1]?.pubkey.equals(partnerDst) || !partnerCreate.keys[2]?.pubkey.equals(partnerWallet) || !partnerCreate.keys[3]?.pubkey.equals(mint) || !partnerCreate.keys[5]?.pubkey.equals(programId)) {
        fail("Unexpected partner token account in the claim link transaction.");
      }
      const partnerXfer = rest[6]!;
      if (!partnerXfer.programId.equals(programId) || partnerXfer.data[0] !== 12 || partnerXfer.data.length !== 10) fail("Expected the referral partner fee transfer.");
      if (!partnerXfer.keys[0]?.pubkey.equals(getAssociatedTokenAddressSync(mint, from, false, programId)) || !partnerXfer.keys[1]?.pubkey.equals(mint) || !partnerXfer.keys[2]?.pubkey.equals(partnerDst) || !partnerXfer.keys[3]?.pubkey.equals(from)) fail("The referral partner share doesn't go to the partner.");
      if (partnerXfer.data.readBigUInt64LE(1) !== plan.partner.partnerFeeRaw || partnerXfer.data[9] !== asset.decimals) fail("The referral partner share changed since review.");
      if (feeXfer.data.readBigUInt64LE(1) + partnerXfer.data.readBigUInt64LE(1) !== plan.feeRaw) fail("The SolPortal fee changed since review.");
    }
  }
}

/* ---------------- sweep (claim or take back; the one-time key signs) ---------------- */

/**
 * What a pinned asset's associated token account address actually holds
 * (claim-client.ts validates program owner, account shape and extensions,
 * mint, token owner, and state before naming one valid or frozen). `unusable` is anything
 * else sitting at the address: a plain dusted account, the wrong program,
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
  /** BONK raw amount in a valid or frozen token account (0n when absent or unusable; mainnet only). */
  bonkRaw: bigint;
  /** A correctly identified BONK token account exists (valid or frozen only, never plain dust). */
  bonkAccount: boolean;
  /** The validated state of the one-time account's BONK token account. */
  bonkAta: AtaState;
  /** PUMP raw amount in a valid or frozen token account (0n when absent or unusable; mainnet only). */
  pumpRaw: bigint;
  /** A correctly identified PUMP token account exists (valid or frozen only, never plain dust). */
  pumpAccount: boolean;
  /** The validated state of the one-time account's PUMP token account. */
  pumpAta: AtaState;
};

/** Per-asset view of holdings, in descriptor order (USDC, BONK, then PUMP). */
function holdingsAssets(h: ClaimHoldings): Array<{ asset: ClaimSplAsset; raw: bigint; account: boolean; ata: AtaState }> {
  return CLAIM_SPL_ASSETS.map((asset) =>
    asset.token === "USDC"
      ? { asset, raw: h.usdcRaw, account: h.usdcAccount, ata: h.ata }
      : asset.token === "BONK"
        ? { asset, raw: h.bonkRaw, account: h.bonkAccount, ata: h.bonkAta }
        : { asset, raw: h.pumpRaw, account: h.pumpAccount, ata: h.pumpAta },
  );
}

export function holdingsEmpty(h: ClaimHoldings): boolean {
  return h.lamports === 0 && holdingsAssets(h).every((a) => a.ata.kind !== "valid" && a.ata.kind !== "frozen");
}

/**
 * Something is there, but no more SOL than the sweep's own network fee and no valid token
 * holding or recoverable token-account rent: "too little to pay its network fee", never
 * ready 0 SOL and never falsely empty.
 */
export function claimDust(h: ClaimHoldings): boolean {
  return !holdingsEmpty(h) && h.lamports <= SWEEP_FEE_LAMPORTS &&
    holdingsAssets(h).every((a) => a.ata.kind !== "valid" && a.ata.kind !== "frozen");
}

function ataChanged(a: AtaState, b: AtaState): boolean {
  if (a.kind !== b.kind) return true;
  if ((a.kind === "valid" || a.kind === "frozen") && (b.kind === "valid" || b.kind === "frozen")) return a.amountRaw !== b.amountRaw;
  if (a.kind === "unusable" && b.kind === "unusable") return a.reason !== b.reason;
  return false;
}

/** True when two holdings reads disagree on lamports or any pinned asset's state. */
export function holdingsChanged(a: ClaimHoldings, b: ClaimHoldings): boolean {
  if (a.lamports !== b.lamports || a.usdcRaw !== b.usdcRaw || a.usdcAccount !== b.usdcAccount) return true;
  if (a.bonkRaw !== b.bonkRaw || a.bonkAccount !== b.bonkAccount) return true;
  if (a.pumpRaw !== b.pumpRaw || a.pumpAccount !== b.pumpAccount) return true;
  return ataChanged(a.ata, b.ata) || ataChanged(a.bonkAta, b.bonkAta) || ataChanged(a.pumpAta, b.pumpAta);
}

export type SweepPlan = {
  network: ClaimNetwork;
  claimAddress: string;
  to: string;
  holdings: ClaimHoldings;
  /** The validated state of the receiver's USDC token account. */
  receiverAta: AtaState;
  /** The validated state of the receiver's BONK token account. */
  receiverBonkAta: AtaState;
  /** The validated state of the receiver's PUMP token account. */
  receiverPumpAta: AtaState;
  /** Live rent for a classic 165-byte token account (claim-client reads it). */
  tokenRentLamports?: number;
  /** Live rent per asset by token, for accounts larger than 165 bytes (PUMP). */
  rentByToken?: Partial<Record<ClaimToken, number>>;
};

type SweepAsset = {
  asset: ClaimSplAsset;
  mint: PublicKey;
  raw: bigint;
  ata: AtaState;
  receiverAta: AtaState;
  /** Tokens actually move only out of a valid account holding some. */
  moving: boolean;
  close: boolean;
};

/** Pinned assets claimable on this network, with this plan's validated states. */
function sweepAssets(p: SweepPlan): SweepAsset[] {
  const byToken = new Map(holdingsAssets(p.holdings).map((a) => [a.asset.token, a]));
  const out: SweepAsset[] = [];
  for (const asset of CLAIM_SPL_ASSETS) {
    const mintAddress = asset.mints[p.network];
    if (!mintAddress) continue;
    const held = byToken.get(asset.token)!;
    out.push({
      asset,
      mint: new PublicKey(mintAddress),
      raw: held.raw,
      ata: held.ata,
      receiverAta: asset.token === "USDC" ? p.receiverAta : asset.token === "BONK" ? p.receiverBonkAta : p.receiverPumpAta,
      moving: held.ata.kind === "valid" && held.raw > 0n,
      close: held.ata.kind === "valid",
    });
  }
  return out;
}

/**
 * Sweep compute budget. One moving/closing asset keeps the exact historical
 * 60,000 CU (old SOL/USDC sweeps byte-identical); a link topped up with both
 * pinned assets gets room for the second create+transfer+close, and its fee
 * math follows the larger budget.
 */
export function sweepCuLimit(p: SweepPlan): number {
  const active = sweepAssets(p).filter((a) => a.close).length;
  return active > 2 ? 140_000 : active > 1 ? 100_000 : SWEEP_CU_LIMIT;
}

export function sweepFeeLamports(p: SweepPlan): number {
  return 5_000 + Math.ceil((sweepCuLimit(p) * SWEEP_CU_PRICE_MICRO_LAMPORTS) / 1_000_000);
}

/**
 * SOL that moves to the receiver in the final transfer (the one-time account ends at exactly 0).
 * Receiver token-account rent comes out only when tokens are actually moving into an absent
 * account: a zero-balance claim account is simply closed, with no receiver rent deducted.
 */
export function sweepSolLamports(p: SweepPlan): number {
  // Each moving asset deducts the exact rent its receiver account will cost:
  // live rent when the client read it, else the step-rent figure for the
  // descriptor's account size. Any escrowed allowance above that (PUMP)
  // stays in the SOL remainder and sweeps to the receiver.
  const rent = sweepAssets(p)
    .filter((a) => a.moving && a.receiverAta.kind === "absent")
    .reduce(
      (sum, a) =>
        sum +
        (p.rentByToken?.[a.asset.token] ??
          (a.asset.ataSizeBytes === 165
            ? (p.tokenRentLamports ?? TOKEN_ACCOUNT_RENT_LAMPORTS)
            : step3RentFallbackLamports(a.asset.ataSizeBytes))),
      0,
    );
  return p.holdings.lamports - sweepFeeLamports(p) - rent;
}

export const CLAIM_FROZEN_MESSAGE = "This link's USDC account is frozen, so its USDC can't move. Nothing was sent.";
export const claimFrozenMessage = (token: ClaimToken): string =>
  `This link's ${token} account is frozen, so its ${token} can't move. Nothing was sent.`;
export const CLAIM_DUST_MESSAGE = "This link holds too little to pay its network fee.";

/**
 * Validates a sweep plan against itself: addresses, holdings/ATA consistency, rent and fee math.
 * Shared by the builder and the exact guard so the two can never disagree about what a plan means.
 * No value cap here, deliberately: the 0.5 SOL cap governs what SolPortal places in a link, and
 * an outside topup must not trap the original funds (see the header).
 */
function validateSweepPlan(p: SweepPlan): { claim: PublicKey; to: PublicKey; sol: number; assets: SweepAsset[] } {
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
  const h = p.holdings;
  if (!Number.isSafeInteger(h.lamports) || h.lamports < 0) throw new Error("This link's holdings could not be read. Nothing was sent.");
  for (const a of holdingsAssets(h)) {
    if (typeof a.raw !== "bigint" || a.raw < 0n) throw new Error("This link's holdings could not be read. Nothing was sent.");
    if (a.account !== (a.ata.kind === "valid" || a.ata.kind === "frozen")) throw new Error("This link's holdings could not be read. Nothing was sent.");
    if ((a.ata.kind === "valid" || a.ata.kind === "frozen") && a.ata.amountRaw !== a.raw) throw new Error("This link's holdings could not be read. Nothing was sent.");
    if ((a.ata.kind === "absent" || a.ata.kind === "unusable") && a.raw !== 0n) throw new Error("This link's holdings could not be read. Nothing was sent.");
    // A BONK/PUMP holding on devnet is not a shape this code ever reads or sweeps.
    if (!a.asset.mints[p.network] && (a.raw !== 0n || a.account || a.ata.kind !== "absent")) {
      throw new Error("This link's holdings could not be read. Nothing was sent.");
    }
  }
  if (p.tokenRentLamports !== undefined && (!Number.isSafeInteger(p.tokenRentLamports) || p.tokenRentLamports <= 0)) throw new Error("Token account rent could not be read. Nothing was sent.");
  for (const rent of Object.values(p.rentByToken ?? {})) {
    if (rent !== undefined && (!Number.isSafeInteger(rent) || rent <= 0)) throw new Error("Token account rent could not be read. Nothing was sent.");
  }
  const assets = sweepAssets(p);
  for (const a of assets) {
    // A correctly identified frozen token account refuses plainly rather than sweeping the SOL
    // and stranding the tokens. A frozen account holding none strands nothing, so the SOL
    // still moves and that account is left untouched.
    if (a.ata.kind === "frozen" && a.raw > 0n) throw new Error(claimFrozenMessage(a.asset.token));
    if (a.moving && (a.receiverAta.kind === "unusable" || a.receiverAta.kind === "frozen")) {
      throw new Error(`That address's ${a.asset.token} account can't receive ${a.asset.token}. Pick another address. Nothing was sent.`);
    }
  }
  const sol = sweepSolLamports(p);
  if (sol < 0) throw new Error("This link doesn't hold enough SOL to pay its own network fee.");
  if (sol === 0 && !assets.some((a) => a.moving || a.close)) throw new Error(CLAIM_DUST_MESSAGE);
  return { claim, to, sol, assets };
}

/**
 * Moves everything from the one-time account to `to`, paid by the one-time account itself:
 * each pinned asset in descriptor order (create the receiver's account only when it is absent
 * and tokens are moving, transfer all, close a valid claim account with its rent to the
 * receiver), then all remaining SOL so the one-time account closes at 0. An unusable account
 * at a claim ATA address is never touched and never blocks the SOL. Copycat mints are never
 * read, so they never move.
 */
export function buildSweepTx(p: SweepPlan, blockhash: string, lastValidBlockHeight: number, mainnetEnabled: boolean = claimLinksMainnetEnabled()): Transaction {
  assertClaimNetworkAllowed(p.network, mainnetEnabled);
  const { claim, to, sol, assets } = validateSweepPlan(p);
  const tx = new Transaction({ feePayer: claim, blockhash, lastValidBlockHeight }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: sweepCuLimit(p) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SWEEP_CU_PRICE_MICRO_LAMPORTS }),
  );
  for (const a of assets) {
    if (!a.close) continue;
    const programId = new PublicKey(a.asset.programId);
    const ours = getAssociatedTokenAddressSync(a.mint, claim, false, programId);
    if (a.moving) {
      const theirs = getAssociatedTokenAddressSync(a.mint, to, true, programId);
      if (a.receiverAta.kind === "absent") tx.add(createAssociatedTokenAccountIdempotentInstruction(claim, theirs, to, a.mint, programId));
      tx.add(createTransferCheckedInstruction(ours, a.mint, theirs, claim, a.raw, a.asset.decimals, [], programId));
    }
    tx.add(createCloseAccountInstruction(ours, to, claim, [], programId));
  }
  if (sol > 0) tx.add(SystemProgram.transfer({ fromPubkey: claim, toPubkey: to, lamports: sol }));
  return tx;
}

/**
 * Exact guard on a sweep about to be signed. Independently decodes the whole transaction, not
 * just its destinations: fee payer, exact compute-budget limit and price, the exact optional
 * idempotent token-account creates, checked transfers, closes, and SOL transfer, in the exact
 * sequence and count the validated plan calls for. No extras, duplicates, foreign programs,
 * changed accounts, flags, amounts, or decimals. Deliberately no value cap: validated holdings
 * above the creation cap (an outside topup) sweep in full, because trapping them would trap the
 * original funds too, and anyone holding the bearer key could bypass a UI cap anyway.
 */
export function checkSweepTx(tx: Transaction, p: SweepPlan, mainnetEnabled: boolean = claimLinksMainnetEnabled()): void {
  if (!claimNetworkAllowed(p.network, mainnetEnabled)) throw new Error(`${CLAIM_DEVNET_ONLY_MESSAGE} Nothing was sent.`);
  const fail: (why: string) => never = (why) => {
    throw new Error(`${why} Nothing was sent.`);
  };
  const { claim, to, sol, assets } = validateSweepPlan(p);
  if (!tx.feePayer?.equals(claim)) fail("Unexpected fee payer in the sweep.");
  const ixs = tx.instructions;
  type Want = { kind: "limit" | "price" | "create" | "transfer" | "close" | "sol"; asset?: SweepAsset };
  const want: Want[] = [{ kind: "limit" }, { kind: "price" }];
  for (const a of assets) {
    if (a.moving && a.receiverAta.kind === "absent") want.push({ kind: "create", asset: a });
    if (a.moving) want.push({ kind: "transfer", asset: a });
    if (a.close) want.push({ kind: "close", asset: a });
  }
  if (sol > 0) want.push({ kind: "sol" });
  if (ixs.length !== want.length) fail("Unexpected instructions in the sweep.");
  const keys = (ix: TransactionInstruction, expected: Array<[PublicKey, boolean, boolean]>) => {
    if (ix.keys.length !== expected.length) fail("Unexpected destination or account in the sweep.");
    expected.forEach(([pubkey, isSigner, isWritable], i) => {
      const k = ix.keys[i]!;
      if (!k.pubkey.equals(pubkey) || k.isSigner !== isSigner || k.isWritable !== isWritable) fail("Unexpected destination or account in the sweep.");
    });
  };
  want.forEach((w, i) => {
    const ix = ixs[i]!;
    const a = w.asset;
    if (w.kind === "limit") {
      if (ix.programId.toBase58() !== COMPUTE_BUDGET_ID || ix.data.length !== 5 || ix.data[0] !== 2 || ix.data.readUInt32LE(1) !== sweepCuLimit(p)) fail("Unexpected compute budget in the sweep.");
      keys(ix, []);
    } else if (w.kind === "price") {
      if (ix.programId.toBase58() !== COMPUTE_BUDGET_ID || ix.data.length !== 9 || ix.data[0] !== 3 || ix.data.readBigUInt64LE(1) !== BigInt(SWEEP_CU_PRICE_MICRO_LAMPORTS)) fail("Unexpected compute budget in the sweep.");
      keys(ix, []);
    } else if (w.kind === "create" && a) {
      const theirs = getAssociatedTokenAddressSync(a.mint, to, true, new PublicKey(a.asset.programId));
      if (!ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) || ix.data.length !== 1 || ix.data[0] !== 1) fail("Unexpected token account create in the sweep.");
      keys(ix, [
        [claim, true, true],
        [theirs, false, true],
        [to, false, false],
        [a.mint, false, false],
        [SystemProgram.programId, false, false],
        [new PublicKey(a.asset.programId), false, false],
      ]);
    } else if (w.kind === "transfer" && a) {
      const programId = new PublicKey(a.asset.programId);
      const ours = getAssociatedTokenAddressSync(a.mint, claim, false, programId);
      const theirs = getAssociatedTokenAddressSync(a.mint, to, true, programId);
      if (!ix.programId.equals(programId) || ix.data.length !== 10 || ix.data[0] !== 12) fail(`Expected a checked ${a.asset.token} transfer in the sweep.`);
      if (ix.data.readBigUInt64LE(1) !== a.raw || ix.data[9] !== a.asset.decimals) fail(`The ${a.asset.token} amount changed since review.`);
      keys(ix, [
        [ours, false, true],
        [a.mint, false, false],
        [theirs, false, true],
        [claim, true, false],
      ]);
    } else if (w.kind === "close" && a) {
      const programId = new PublicKey(a.asset.programId);
      const ours = getAssociatedTokenAddressSync(a.mint, claim, false, programId);
      if (!ix.programId.equals(programId) || ix.data.length !== 1 || ix.data[0] !== 9) fail("Expected a token account close in the sweep.");
      keys(ix, [
        [ours, false, true],
        [to, false, true],
        [claim, true, false],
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
 * can be friendly without ever being the record. Token detail names each exact pinned holding
 * and the SOL in the link before the network fee and any receiver token-account rent, because
 * the exact SOL the receiver ends with is not known until their token accounts are read; it
 * does not guess.
 */
export function claimSummary(h: ClaimHoldings): { token: ClaimToken; amount: string; detail: string } | null {
  if (holdingsEmpty(h) || claimDust(h)) return null;
  const held = holdingsAssets(h).filter((a) => a.raw > 0n && (a.ata.kind === "valid" || a.ata.kind === "frozen"));
  if (held.length) {
    const parts = held.map((a) => `${formatRaw(a.raw, a.asset.decimals)} ${a.asset.token}`);
    const frozen = held
      .filter((a) => a.ata.kind === "frozen")
      .map((a) => ` This ${a.asset.token} account is frozen, so its ${a.asset.token} can't move.`)
      .join("");
    const first = held[0]!;
    return {
      token: first.asset.token,
      amount: held.length === 1 ? formatRaw(first.raw, first.asset.decimals) : parts.join(" + "),
      detail: `Exactly ${parts.join(", plus ")}, plus ${formatRaw(BigInt(h.lamports), 9)} SOL in the link before the network fee and any token-account rent.${frozen}`,
    };
  }
  const receive = Math.max(0, h.lamports - SWEEP_FEE_LAMPORTS);
  const remainder = SWEEP_FEE_RESERVE_LAMPORTS - SWEEP_FEE_LAMPORTS;
  const clean = receive > remainder && (receive - remainder) % 100_000 === 0 ? receive - remainder : receive;
  const rent = holdingsAssets(h).some((a) => a.ata.kind === "valid") ? ", plus the closed token account's rent" : "";
  const unusable = holdingsAssets(h).some((a) => a.ata.kind === "unusable") ? " A token account at this link could not be verified and will not move." : "";
  return {
    token: "SOL",
    amount: formatRaw(BigInt(clean), 9),
    detail: `Exactly ${formatRaw(BigInt(receive), 9)} SOL (${receive.toLocaleString("en-US")} lamports) after the network fee${rent}.${unusable}`,
  };
}
