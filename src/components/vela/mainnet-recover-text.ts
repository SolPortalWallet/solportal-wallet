// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { shortAddr } from "@/lib/vela/format";

/** Where "Forgot password?" was tapped: the unlock screen, or the password field on Add mainnet wallet. */
export type RecoverContext = "unlock" | "add";

/** Add mainnet wallet, wrong SolPortal password: points at the "Forgot password?" link right under the field. */
export const WRONG_PASSWORD_ADD_TEXT = "Wrong SolPortal password. Forgot it? Tap Forgot password.";

/**
 * Forgot password, step 1: says plainly that the phrase/key must be the CURRENT (active) wallet's,
 * with its nickname and short address. From Add mainnet wallet it also says it is not the wallet
 * being imported, since that phrase/key was just typed one screen earlier.
 */
export function recoverStep1Text(name: string, address: string, context: RecoverContext = "unlock"): string {
  const who = `${name} (${shortAddr(address)})`;
  const base = `Enter the recovery phrase or private key of your current wallet, ${who}, the one SolPortal has open now.`;
  const notNew = context === "add" ? " Not the wallet you're adding." : "";
  return `${base}${notNew} It's checked on this device only and never sent anywhere.`;
}
