// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Web GRAM envelope door into the existing Telegram Claim GRAM flow.
 * The startapp value is a fixed public intent only: no amount, address,
 * referral, or bearer secret ever rides it. Inside Telegram the intent
 * is read only from the signed, server-verified start_param.
 */
export const GRAM_CLAIM_DEEP_LINK = "https://t.me/SolPortalWalletbot?startapp=claim_gram";

export function gramClaimIntentFromSignedStartParam(value: unknown): boolean {
  return value === "claim_gram";
}

/** One envelope handler for every coin-detail call site: Practice can
 * never open the mainnet Telegram door, by construction. */
export function openGramClaimEnvelope(input: {
  practice: boolean;
  toast: (message: string) => void;
  open?: (url: string) => void;
}): void {
  if (input.practice) {
    input.toast("Practice — GRAM claim links open in Telegram on mainnet. Nothing sent.");
    return;
  }
  (input.open ?? ((url: string) => window.open(url, "_blank", "noopener,noreferrer")))(GRAM_CLAIM_DEEP_LINK);
}
