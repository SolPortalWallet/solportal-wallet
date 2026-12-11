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

/** Forgot password opened but there's no active wallet to check against (recoveryInfo() is null). */
export const RECOVER_UNAVAILABLE_TEXT = "There's no wallet open on this device to reset the password with. Go back and try again.";

/**
 * Add mainnet wallet, after a password reset: the reset message plus what to do next, naming the
 * button actually on screen ("Save wallet" on import, "Create wallet" on a new phrase). When the
 * pending import is already on this device (Save is disabled with the duplicate warning), only the
 * reset message is shown so it doesn't contradict that warning.
 */
export function recoverDoneText(
  note: string,
  {
    passwordMode,
    buttonLabel,
    duplicate = false,
  }: { passwordMode: "new" | "existing" | "none"; buttonLabel: string; duplicate?: boolean },
): string {
  if (duplicate) return note;
  const next = passwordMode === "existing" ? "Enter your new SolPortal password to add this wallet." : `Tap ${buttonLabel} to add this wallet.`;
  return `${note} ${next}`;
}
