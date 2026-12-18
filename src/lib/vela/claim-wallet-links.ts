// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Wallet-app browse links for the claim sender when no wallet is injected
 * (e.g. X's in-app browser). Each link opens the fixed claim-links page
 * inside that wallet's own browser, where injection exists.
 * The target is a constant with no query or fragment — a claim secret or
 * referral can never ride along. Terms/18+ gate still runs in-page.
 */
export const CLAIM_LINKS_URL = "https://app.solportalwallet.com/claim-links";
const ORIGIN = "https://app.solportalwallet.com";

export interface WalletBrowseLink { name: string; href: string }

export function walletBrowseLinks(): WalletBrowseLink[] {
  const target = encodeURIComponent(CLAIM_LINKS_URL);
  const ref = encodeURIComponent(ORIGIN);
  return [
    { name: "Phantom", href: `https://phantom.com/ul/browse/${target}?ref=${ref}` },
    { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${target}?ref=${ref}` },
    { name: "Backpack", href: `https://backpack.app/ul/v1/browse/${target}?ref=${ref}` },
  ];
}
