// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Code-pinned partner wallets for the claim-link fee split.
 *
 * A partner whose ref code brought the sender to SolPortal (first touch,
 * partner-ref.ts) earns half of the claim link's 0.5% fee, paid in the same
 * funding transaction. The total fee the sender pays never changes.
 *
 * The wallet for a ref is PINNED HERE IN CODE, never taken from the user, the
 * URL, local storage, a server response or an env var: the client builds the
 * funding transaction, so any runtime-supplied address would be a
 * fee-redirect hole the exact funding guard could not catch. Adding a partner
 * is a small reviewed PR that adds one line below (public address only, Joe
 * confirms it is really the partner's). An unknown or unmapped ref fails
 * closed: 100% of the fee stays with SolPortal, exactly as before this split
 * existed. The map ships EMPTY until the first partner wallet is pinned, so
 * the whole split is inert in production today.
 */
import { PublicKey } from "@solana/web3.js";
import { isSolanaAddress } from "@/lib/vela/address";
import { DEFAULT_FEE_WALLET } from "@/lib/vela/fee-wallet";
import { isReservedRefCode, parseRefCode } from "@/lib/vela/xchain";

/** Partner share of the claim fee: half (mirrors PARTNER_SHARE in xchain.ts). */
export const CLAIM_PARTNER_SHARE_NUM = 1n;
export const CLAIM_PARTNER_SHARE_DEN = 2n;

/**
 * ref code (canonical, lowercase) -> partner Solana wallet (public address).
 * EMPTY on purpose: no partner wallet is pinned yet. Do not add an entry from
 * a partner message alone; Joe confirms the address is theirs first.
 */
export const PARTNER_WALLETS: Readonly<Record<string, string>> = Object.freeze({});

/**
 * Every pinned entry must be well-formed, or the map must not ship. Checked in
 * tests (and cheap enough to run anywhere): canonical ref code, not a reserved
 * namespace, a real 32-byte base58 wallet in canonical form, and never the
 * SolPortal fee wallet itself (a "split" to SolPortal would be a lie in the
 * review copy and in partner stats). Returns the list of problems, empty = ok.
 */
export function partnerWalletProblems(map: Readonly<Record<string, string>> = PARTNER_WALLETS): string[] {
  const problems: string[] = [];
  for (const [ref, wallet] of Object.entries(map)) {
    if (parseRefCode(ref) !== ref) problems.push(`ref "${ref}" is not a canonical partner ref code`);
    else if (isReservedRefCode(ref)) problems.push(`ref "${ref}" is a reserved namespace, never a partner ref`);
    if (!isSolanaAddress(wallet) || wallet !== wallet.trim()) {
      problems.push(`wallet for "${ref}" is not a Solana address`);
      continue;
    }
    try {
      if (new PublicKey(wallet).toBase58() !== wallet) problems.push(`wallet for "${ref}" is not in canonical base58 form`);
    } catch {
      problems.push(`wallet for "${ref}" is not a Solana address`);
    }
    if (wallet === DEFAULT_FEE_WALLET) problems.push(`wallet for "${ref}" is the SolPortal fee wallet`);
  }
  return problems;
}

/** The pinned wallet for a ref code, or null. The ONLY source of a partner address. */
export function pinnedPartnerWallet(ref: string | null | undefined, map: Readonly<Record<string, string>> = PARTNER_WALLETS): string | null {
  const code = parseRefCode(ref);
  if (!code || isReservedRefCode(code)) return null;
  const wallet = map[code];
  if (!wallet || !isSolanaAddress(wallet) || wallet === DEFAULT_FEE_WALLET) return null;
  try {
    return new PublicKey(wallet).toBase58() === wallet ? wallet : null;
  } catch {
    return null;
  }
}

/**
 * The partner's half of a claim fee, in raw units, rounded DOWN. SolPortal
 * keeps the remainder, so the two legs always sum to the exact total fee the
 * sender reviewed. A partner share of 0 (fee of 0 or 1 raw unit) means no
 * partner leg at all.
 */
export function partnerFeeShareRaw(feeRaw: bigint): bigint {
  if (feeRaw <= 0n) return 0n;
  return (feeRaw * CLAIM_PARTNER_SHARE_NUM) / CLAIM_PARTNER_SHARE_DEN;
}

export type ClaimPartnerSplit = {
  /** Canonical partner ref code that earned the split. */
  ref: string;
  /** Code-pinned partner wallet. Never user- or server-supplied. */
  wallet: string;
  /** Partner leg of the fee, raw units. Always > 0 when a split exists. */
  partnerFeeRaw: bigint;
};

/**
 * Resolves the split for one claim funding plan, or null for no split.
 * No split when: no/unknown/reserved ref, the ref has no pinned wallet, the
 * partner share rounds to 0, or anti-self — the sender IS the partner wallet
 * or the SolPortal fee wallet (nobody earns a referral cut on their own fee).
 */
export function resolveClaimPartnerSplit(
  input: { ref: string | null | undefined; from: string; feeRaw: bigint },
  map: Readonly<Record<string, string>> = PARTNER_WALLETS,
): ClaimPartnerSplit | null {
  const code = parseRefCode(input.ref);
  if (!code) return null;
  const wallet = pinnedPartnerWallet(code, map);
  if (!wallet) return null;
  if (input.from === wallet || input.from === DEFAULT_FEE_WALLET) return null;
  const partnerFeeRaw = partnerFeeShareRaw(input.feeRaw);
  if (partnerFeeRaw <= 0n) return null;
  return { ref: code, wallet, partnerFeeRaw };
}
