// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure validation for coin data that arrives from upstream feeds (Jupiter, GeckoTerminal,
 * DexScreener) and for the mint account a Swap is checked against before any amount math.
 * A symbol never identifies a coin here: the exact mint does, and decimals are either proven
 * or the row/swap is refused — never defaulted.
 */
import { isSolanaAddress } from "@/lib/vela/address";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";

/** Decimals SolPortal will do amount math with. Real Solana mints sit well inside this. */
export const MAX_COIN_DECIMALS = 18;

/**
 * The exact mint string when it is a 32-byte base58 public key, else null. No trimming or
 * rewriting: a padded or malformed string is a bad row, not a mint to repair.
 */
export function validSolanaMint(value: unknown): string | null {
  return typeof value === "string" && value === value.trim() && isSolanaAddress(value) ? value : null;
}

/** Integer decimals in range, from a JSON number or a canonical integer string, else null. */
export function validCoinDecimals(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_COIN_DECIMALS ? n : null;
}

/**
 * Jupiter's `audit.isSus` signal. Only an absent, null or explicit-false value passes; a
 * stringly or otherwise malformed flag counts as suspicious rather than clean.
 */
export function jupiterAuditIsSus(row: Record<string, unknown>): boolean {
  const audit = row.audit;
  if (audit === undefined || audit === null) return false;
  if (typeof audit !== "object" || Array.isArray(audit)) return true;
  const isSus = (audit as Record<string, unknown>).isSus;
  return !(isSus === undefined || isSus === null || isSus === false);
}

export type RawMintAccount = { owner: string; data: Uint8Array; executable?: boolean };

/**
 * Decimals from a raw mint account, or null when the account is not provably a mint.
 * Layout (SPL Token and Token-2022 share the base mint): decimals at byte 44, initialized
 * flag at byte 45, base length 82. A Token-2022 mint with extensions is padded past the
 * 165-byte token-account size and carries account type 1 (mint) at byte 165. A token
 * account, a program, or another program's data can therefore never pose as a mint.
 */
export function mintAccountDecimals(account: RawMintAccount | null | undefined): number | null {
  if (!account || account.executable) return null;
  const { owner, data } = account;
  if (owner === TOKEN_PROGRAM_ID) {
    if (data.length !== 82) return null;
  } else if (owner === TOKEN_2022_PROGRAM_ID) {
    if (data.length !== 82 && !(data.length > 165 && data[165] === 1)) return null;
  } else {
    return null;
  }
  if (data[45] !== 1) return null; // not initialized
  return validCoinDecimals(data[44]);
}

export type MintDecimalsCheck = { ok: true; decimals: number } | { ok: false; reason: string };

/** One side of a swap against its mint account: unknown or mismatched decimals refuse. */
export function checkMintDecimals(
  side: { mint: string; symbol: string; decimals: number },
  account: RawMintAccount | null | undefined,
): MintDecimalsCheck {
  if (!validSolanaMint(side.mint)) return { ok: false, reason: `${side.symbol} doesn't have a valid Solana mint. Nothing was swapped.` };
  const expected = validCoinDecimals(side.decimals);
  if (expected === null) return { ok: false, reason: `${side.symbol}'s decimals couldn't be proven. Nothing was swapped.` };
  const onChain = mintAccountDecimals(account);
  if (onChain === null) return { ok: false, reason: `${side.symbol}'s mint account couldn't be read on Solana, so its decimals are unproven. Nothing was swapped.` };
  if (onChain !== expected)
    return { ok: false, reason: `${side.symbol} is listed with ${expected} decimals, but its mint on Solana says ${onChain}. Nothing was swapped.` };
  return { ok: true, decimals: onChain };
}

/**
 * Decimals a coin sheet may use: the feed's valid value, or the pinned table's for the
 * exact same mint. Unknown, malformed or pinned-mismatched decimals give null — the sheet
 * (and any Swap from it) is refused instead of guessing 6.
 */
export function provenCoinDecimals(
  coin: { mint: string; decimals: number | null },
  known: { mint: string; decimals: number } | null | undefined,
): number | null {
  if (!validSolanaMint(coin.mint)) return null;
  const pinned = known && known.mint === coin.mint ? validCoinDecimals(known.decimals) : null;
  if (coin.decimals === null) return pinned;
  const provided = validCoinDecimals(coin.decimals);
  if (provided === null || (pinned !== null && provided !== pinned)) return null;
  return provided;
}
