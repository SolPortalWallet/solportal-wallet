// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana rent figures for estimates and fallbacks only. Prefer an account's actual lamports, or
 * getMinimumBalanceForRentExemption for a new account, whenever either is available.
 *
 * SIMD-0437 step 3 went live on mainnet on 2026-12-09 (epoch 1110): 2,575 lamports per byte.
 * Minimum = (128 bytes overhead + data size) * rate, so a new standard 165-byte token account
 * is 754,475 lamports and a 0-byte system account is 329,600. Older accounts keep whatever
 * lamports they already hold, and larger (for example Token-2022) accounts can hold more.
 * Later SIMD-0437 steps can lower the new-account figures again.
 * Source: https://solana.com/upgrades/reduced-rent
 */
export const STEP_3_LAMPORTS_PER_BYTE = 2_575;
export const NEW_STANDARD_TOKEN_ACCOUNT_RENT_LAMPORTS = 754_475;
export const SYSTEM_ACCOUNT_RENT_LAMPORTS = 329_600;

/** Dated fallback only when live RPC rent is unavailable. */
export function step3RentFallbackLamports(dataSize: number): number {
  return (128 + dataSize) * STEP_3_LAMPORTS_PER_BYTE;
}
