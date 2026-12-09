// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Feature flags for claim links and wallet referral links. Both OFF by default.
 *
 *  - VITE_CLAIM_LINKS_MAINNET=true  lets claim links use mainnet. Off: claim links are devnet-only;
 *    making a mainnet link and claiming a mainnet link (c1m…) are both refused in code.
 *  - VITE_REFERRAL_LINKS=true       shows "Invite friends" and stores ?ref=sp-… codes. Off: no
 *    referral UI, no sp- code is stored, and claim links carry no ref.
 *
 * Kept tiny and dependency-free so routes and pages can check them without loading anything else.
 */
function readEnv(name: string): string | undefined {
  const candidates: Array<string | undefined> = [];
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    candidates.push(env?.[name]);
  } catch {
    // import.meta.env is optional in unit tests.
  }
  if (typeof process !== "undefined") candidates.push(process.env[name]);
  for (const value of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/** Claim links on mainnet. OFF unless VITE_CLAIM_LINKS_MAINNET is "true". */
export function claimLinksMainnetEnabled(): boolean {
  return readEnv("VITE_CLAIM_LINKS_MAINNET")?.toLowerCase() === "true";
}

/** Wallet referral links (Invite friends, ?ref=sp-… capture). OFF unless VITE_REFERRAL_LINKS is "true". */
export function referralLinksEnabled(): boolean {
  return readEnv("VITE_REFERRAL_LINKS")?.toLowerCase() === "true";
}
