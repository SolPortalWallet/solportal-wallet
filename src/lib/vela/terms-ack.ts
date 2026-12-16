// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The one current-Terms acknowledgement on this device, kept tiny on purpose.
 *
 * Internal mainnet doors (mainnet.ts) and outside-wallet doors (/burn, X-ray owner
 * actions) read and write this same record, so nobody is prompted twice for the same
 * Terms. This module imports nothing but the Terms version: public read-only pages can
 * gate a wallet connect without statically loading mainnet.ts or any keystore code
 * (scripts/key-bundle.test.mjs pins that import graph).
 */
import { TERMS_VERSION } from "../../../extension/src/shared/networks.ts";

/** Set once the user agrees to the Terms (clickwrap): {"terms": version, "at": ISO time}. Safe to lose. */
export const MAINNET_TERMS_KEY = "solportal.mainnet.terms.v1";

/** True only for the exact current Terms version. Old, missing, corrupt or wrong-type acks are false. */
export function hasCurrentTermsAck(): boolean {
  try {
    const raw = localStorage.getItem(MAINNET_TERMS_KEY);
    return !!raw && (JSON.parse(raw) as { terms?: string }).terms === TERMS_VERSION;
  } catch {
    return false;
  }
}

/**
 * Save the current ack and read it back. False when storage refused or the write did not
 * stick, so a gate can stay closed instead of waving a wallet through on a failed save.
 */
export function saveCurrentTermsAck(): boolean {
  try {
    localStorage.setItem(MAINNET_TERMS_KEY, JSON.stringify({ terms: TERMS_VERSION, at: new Date().toISOString() }));
  } catch {
    return false;
  }
  return hasCurrentTermsAck();
}

export const EXTERNAL_TERMS_REFUSAL =
  "Accept the current Terms of Service first. Nothing was connected or signed.";

/** Outside-wallet choke point: connect and every signature refuse without the exact current ack. */
export function assertExternalTerms(): void {
  if (!hasCurrentTermsAck()) throw new Error(EXTERNAL_TERMS_REFUSAL);
}
